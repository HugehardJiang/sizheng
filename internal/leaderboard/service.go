package leaderboard

import (
	"context"
	"database/sql"
	"errors"
	"math"
	"sort"
	"strings"
	"sync"
	"time"

	"sizheng/internal/auth"
	"sizheng/internal/cache"
	"sizheng/internal/store"
	syncsvc "sizheng/internal/sync"
)

const (
	MinAccuracyQuestions = 50
	cacheTTL             = 15 * time.Second
	maxScanRows          = 10000
	defaultLimit         = 50
	maxLimit             = 100
)

// EntryDTO represents a single opted-in user row on the leaderboard.
type EntryDTO struct {
	Rank               int     `json:"rank"`
	UserID             int64   `json:"userId"`
	Username           string  `json:"username"`
	DisplayName        string  `json:"displayName"`
	AttemptedQuestions int     `json:"attemptedQuestions"`
	MasteredCount      int     `json:"masteredCount"`
	TotalAttempts      int     `json:"totalAttempts"`
	AccuracyPct        float64 `json:"accuracyPct"`
	MockExamCount      int     `json:"mockExamCount"`
	BestExamScore      float64 `json:"bestExamScore"`
	LastStudyAt        int64   `json:"lastStudyAt"`
	IsMe               bool    `json:"isMe,omitempty"`
}

// MyRankDTO represents the authenticated opted-in viewer's own standing.
type MyRankDTO struct {
	EntryDTO
	Qualified     bool    `json:"qualified"`
	PercentilePct float64 `json:"percentilePct"`
	JoinedAt      int64   `json:"joinedAt"`
}

// BoardResponse is the API response for GET /api/v1/leaderboard.
// When OptedIn is false, Entries and Me are strictly omitted so non-opted users
// cannot see anyone else's study metrics.
type BoardResponse struct {
	OK                   bool       `json:"ok"`
	Authenticated        bool       `json:"authenticated"`
	OptedIn              bool       `json:"optedIn"`
	Course               string     `json:"course"`
	Sort                 string     `json:"sort"`
	MinAccuracyQuestions int        `json:"minAccuracyQuestions"`
	ParticipantCount     int        `json:"participantCount"`
	QualifiedCount       int        `json:"qualifiedCount"`
	UpdatedAt            int64      `json:"updatedAt"`
	Entries              []EntryDTO `json:"entries,omitempty"`
	Me                   *MyRankDTO `json:"me,omitempty"`
}

type rawUserRow struct {
	userID             int64
	username           string
	displayName        string
	joinedAt           int64
	attemptedQuestions int
	totalAttempts      int
	correctCount       int
	wrongCount         int
	masteredCount      int
	mockExamCount      int
	bestExamScore      float64
	lastStudyAt        int64
}

type cachedBoard struct {
	builtAt        time.Time
	updatedAtMs    int64
	allUsers       []rawUserRow
	qualified      []EntryDTO
	qualifiedByUID map[int64]EntryDTO
	rawByUID       map[int64]rawUserRow
}

// Service manages opt-in reciprocal leaderboard membership and ranked queries.
type Service struct {
	store     *store.Store
	distCache *cache.Cache

	mu    sync.RWMutex
	cache map[string]*cachedBoard
}

// NewService constructs a leaderboard Service backed by Store.
func NewService(st *store.Store) *Service {
	return &Service{
		store: st,
		cache: make(map[string]*cachedBoard),
	}
}

// SetCache attaches an optional distributed Redis/Memory Cache for multi-node Pub/Sub invalidation.
func (s *Service) SetCache(c *cache.Cache) {
	s.distCache = c
}

// InvalidateLocalCache clears cached ranked snapshots on the current process.
func (s *Service) InvalidateLocalCache() {
	s.mu.Lock()
	clear(s.cache)
	s.mu.Unlock()
}

// InvalidateCache clears local cache and broadcasts invalidation to peer nodes via Redis Pub/Sub.
func (s *Service) InvalidateCache(ctx context.Context) {
	s.InvalidateLocalCache()
	if s.distCache != nil {
		_ = s.distCache.PublishEvent(ctx, "leaderboard:invalidate")
	}
}

func normalizeCourse(raw string) string {
	switch strings.TrimSpace(strings.ToLower(raw)) {
	case "mayuan", "xigai":
		return strings.TrimSpace(strings.ToLower(raw))
	default:
		return "all"
	}
}

func normalizeSort(raw string) string {
	switch strings.TrimSpace(strings.ToLower(raw)) {
	case "attempted", "mastered", "accuracy", "exams":
		return strings.TrimSpace(strings.ToLower(raw))
	default:
		return "attempted"
	}
}

func calcAccuracyPct(correct, wrong int) float64 {
	total := correct + wrong
	if total <= 0 {
		return 0
	}
	return math.Round(float64(correct)*1000.0/float64(total)) / 10.0
}

func round1(v float64) float64 {
	return math.Round(v*10) / 10
}

func (s *Service) countParticipants(ctx context.Context) int {
	var cnt int
	_ = s.store.ReadDB.QueryRowContext(ctx, `
		SELECT COUNT(*)
		FROM user_leaderboard_optin o
		INNER JOIN users u ON u.id = o.user_id
		WHERE o.opted_in = 1 AND u.banned = 0
	`).Scan(&cnt)
	return cnt
}

// GetBoard returns the leaderboard strictly enforcing reciprocal visibility:
// anonymous, banned, or non-opted-in viewers NEVER receive Entries or Me.
func (s *Service) GetBoard(ctx context.Context, viewer *auth.UserDTO, courseRaw, sortRaw string, limit int) (*BoardResponse, error) {
	course := normalizeCourse(courseRaw)
	sortBy := normalizeSort(sortRaw)
	if limit <= 0 {
		limit = defaultLimit
	}
	if limit > maxLimit {
		limit = maxLimit
	}

	participantCount := s.countParticipants(ctx)
	nowMs := time.Now().UnixMilli()

	if viewer == nil {
		return &BoardResponse{
			OK:                   true,
			Authenticated:        false,
			OptedIn:              false,
			Course:               course,
			Sort:                 sortBy,
			MinAccuracyQuestions: MinAccuracyQuestions,
			ParticipantCount:     participantCount,
			UpdatedAt:            nowMs,
		}, nil
	}

	var optedInt int
	var joinedAt int64
	err := s.store.ReadDB.QueryRowContext(ctx, `
		SELECT opted_in, joined_at_ms FROM user_leaderboard_optin WHERE user_id = ?
	`, viewer.ID).Scan(&optedInt, &joinedAt)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	if viewer.Banned || optedInt != 1 {
		return &BoardResponse{
			OK:                   true,
			Authenticated:        true,
			OptedIn:              false,
			Course:               course,
			Sort:                 sortBy,
			MinAccuracyQuestions: MinAccuracyQuestions,
			ParticipantCount:     participantCount,
			UpdatedAt:            nowMs,
		}, nil
	}

	board, err := s.loadRankedBoard(ctx, course, sortBy)
	if err != nil {
		return nil, err
	}

	totalQualified := len(board.qualified)
	sliceLen := totalQualified
	if sliceLen > limit {
		sliceLen = limit
	}

	// Clone before setting viewer-specific IsMe flag so shared cached rows are never mutated.
	entries := make([]EntryDTO, sliceLen)
	for i := 0; i < sliceLen; i++ {
		e := board.qualified[i]
		e.IsMe = e.UserID == viewer.ID
		entries[i] = e
	}

	var me *MyRankDTO
	if qe, ok := board.qualifiedByUID[viewer.ID]; ok {
		qe.IsMe = true
		pct := 100.0
		if totalQualified > 1 {
			pct = round1(float64(totalQualified-qe.Rank) * 100.0 / float64(totalQualified))
		}
		me = &MyRankDTO{
			EntryDTO:      qe,
			Qualified:     true,
			PercentilePct: pct,
			JoinedAt:      joinedAt,
		}
	} else if raw, ok := board.rawByUID[viewer.ID]; ok {
		me = &MyRankDTO{
			EntryDTO: EntryDTO{
				Rank:               0,
				UserID:             raw.userID,
				Username:           raw.username,
				DisplayName:        raw.displayName,
				AttemptedQuestions: raw.attemptedQuestions,
				MasteredCount:      raw.masteredCount,
				TotalAttempts:      raw.totalAttempts,
				AccuracyPct:        calcAccuracyPct(raw.correctCount, raw.wrongCount),
				MockExamCount:      raw.mockExamCount,
				BestExamScore:      round1(raw.bestExamScore),
				LastStudyAt:        raw.lastStudyAt,
				IsMe:               true,
			},
			Qualified:     false,
			PercentilePct: 0,
			JoinedAt:      raw.joinedAt,
		}
	}

	return &BoardResponse{
		OK:                   true,
		Authenticated:        true,
		OptedIn:              true,
		Course:               course,
		Sort:                 sortBy,
		MinAccuracyQuestions: MinAccuracyQuestions,
		ParticipantCount:     len(board.allUsers),
		QualifiedCount:       totalQualified,
		UpdatedAt:            board.updatedAtMs,
		Entries:              entries,
		Me:                   me,
	}, nil
}

func (s *Service) loadRankedBoard(ctx context.Context, course, sortBy string) (*cachedBoard, error) {
	key := course + "::" + sortBy
	s.mu.RLock()
	cached := s.cache[key]
	s.mu.RUnlock()
	if cached != nil && time.Since(cached.builtAt) < cacheTTL {
		return cached, nil
	}

	var rows *sql.Rows
	var err error
	if course == "all" {
		rows, err = s.store.ReadDB.QueryContext(ctx, `
			SELECT u.id, u.username, u.display_name, o.joined_at_ms,
			       COALESCE(SUM(s.attempted_questions), 0) AS attempted_questions,
			       COALESCE(SUM(s.total_attempts), 0) AS total_attempts,
			       COALESCE(SUM(s.correct_count), 0) AS correct_count,
			       COALESCE(SUM(s.wrong_count), 0) AS wrong_count,
			       COALESCE(SUM(s.mastered_count), 0) AS mastered_count,
			       COALESCE(SUM(s.mock_exam_count), 0) AS mock_exam_count,
			       COALESCE(MAX(s.best_exam_score), 0) AS best_exam_score,
			       COALESCE(MAX(s.last_study_at_ms), 0) AS last_study_at_ms
			FROM user_leaderboard_optin o
			INNER JOIN users u ON u.id = o.user_id
			LEFT JOIN user_leaderboard_stats s ON s.user_id = u.id
			WHERE o.opted_in = 1 AND u.banned = 0
			GROUP BY u.id, u.username, u.display_name, o.joined_at_ms
			LIMIT ?
		`, maxScanRows)
	} else {
		rows, err = s.store.ReadDB.QueryContext(ctx, `
			SELECT u.id, u.username, u.display_name, o.joined_at_ms,
			       COALESCE(s.attempted_questions, 0),
			       COALESCE(s.total_attempts, 0),
			       COALESCE(s.correct_count, 0),
			       COALESCE(s.wrong_count, 0),
			       COALESCE(s.mastered_count, 0),
			       COALESCE(s.mock_exam_count, 0),
			       COALESCE(s.best_exam_score, 0),
			       COALESCE(s.last_study_at_ms, 0)
			FROM user_leaderboard_optin o
			INNER JOIN users u ON u.id = o.user_id
			LEFT JOIN user_leaderboard_stats s ON s.user_id = u.id AND s.course_id = ?
			WHERE o.opted_in = 1 AND u.banned = 0
			LIMIT ?
		`, course, maxScanRows)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	allUsers := make([]rawUserRow, 0)
	rawByUID := make(map[int64]rawUserRow)
	for rows.Next() {
		var r rawUserRow
		if err := rows.Scan(
			&r.userID, &r.username, &r.displayName, &r.joinedAt,
			&r.attemptedQuestions, &r.totalAttempts, &r.correctCount, &r.wrongCount,
			&r.masteredCount, &r.mockExamCount, &r.bestExamScore, &r.lastStudyAt,
		); err != nil {
			return nil, err
		}
		if r.displayName == "" {
			r.displayName = r.username
		}
		allUsers = append(allUsers, r)
		rawByUID[r.userID] = r
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	qualified := make([]EntryDTO, 0, len(allUsers))
	for _, r := range allUsers {
		ok := false
		switch sortBy {
		case "attempted":
			ok = r.attemptedQuestions > 0
		case "mastered":
			ok = r.masteredCount > 0
		case "accuracy":
			ok = r.attemptedQuestions >= MinAccuracyQuestions
		case "exams":
			ok = r.mockExamCount >= 1
		}
		if !ok {
			continue
		}
		qualified = append(qualified, EntryDTO{
			UserID:             r.userID,
			Username:           r.username,
			DisplayName:        r.displayName,
			AttemptedQuestions: r.attemptedQuestions,
			MasteredCount:      r.masteredCount,
			TotalAttempts:      r.totalAttempts,
			AccuracyPct:        calcAccuracyPct(r.correctCount, r.wrongCount),
			MockExamCount:      r.mockExamCount,
			BestExamScore:      round1(r.bestExamScore),
			LastStudyAt:        r.lastStudyAt,
		})
	}

	sort.Slice(qualified, func(i, j int) bool {
		a, b := qualified[i], qualified[j]
		switch sortBy {
		case "mastered":
			if a.MasteredCount != b.MasteredCount {
				return a.MasteredCount > b.MasteredCount
			}
			if a.AttemptedQuestions != b.AttemptedQuestions {
				return a.AttemptedQuestions > b.AttemptedQuestions
			}
			if a.AccuracyPct != b.AccuracyPct {
				return a.AccuracyPct > b.AccuracyPct
			}
		case "accuracy":
			if a.AccuracyPct != b.AccuracyPct {
				return a.AccuracyPct > b.AccuracyPct
			}
			if a.AttemptedQuestions != b.AttemptedQuestions {
				return a.AttemptedQuestions > b.AttemptedQuestions
			}
			if a.MasteredCount != b.MasteredCount {
				return a.MasteredCount > b.MasteredCount
			}
		case "exams":
			if a.BestExamScore != b.BestExamScore {
				return a.BestExamScore > b.BestExamScore
			}
			if a.MockExamCount != b.MockExamCount {
				return a.MockExamCount > b.MockExamCount
			}
			if a.AttemptedQuestions != b.AttemptedQuestions {
				return a.AttemptedQuestions > b.AttemptedQuestions
			}
		default: // attempted
			if a.AttemptedQuestions != b.AttemptedQuestions {
				return a.AttemptedQuestions > b.AttemptedQuestions
			}
			if a.MasteredCount != b.MasteredCount {
				return a.MasteredCount > b.MasteredCount
			}
			if a.AccuracyPct != b.AccuracyPct {
				return a.AccuracyPct > b.AccuracyPct
			}
		}
		ja := rawByUID[a.UserID].joinedAt
		jb := rawByUID[b.UserID].joinedAt
		if ja != jb {
			return ja < jb
		}
		return a.UserID < b.UserID
	})

	qualifiedByUID := make(map[int64]EntryDTO, len(qualified))
	for i := range qualified {
		qualified[i].Rank = i + 1
		qualifiedByUID[qualified[i].UserID] = qualified[i]
	}

	built := &cachedBoard{
		builtAt:        time.Now(),
		updatedAtMs:    time.Now().UnixMilli(),
		allUsers:       allUsers,
		qualified:      qualified,
		qualifiedByUID: qualifiedByUID,
		rawByUID:       rawByUID,
	}

	s.mu.Lock()
	s.cache[key] = built
	s.mu.Unlock()
	return built, nil
}

// RefreshUserStats backfills user_leaderboard_stats for userID from Zstd snapshots,
// legacy user_question_records (fallback), and user_exam_records.
func (s *Service) RefreshUserStats(ctx context.Context, userID int64) error {
	type courseAgg struct {
		sum       syncsvc.CourseStudySummary
		examCount int
		bestScore float64
	}
	byCourse := make(map[string]*courseAgg)
	snapshotCourses := make(map[string]bool)
	ensure := func(cid string) *courseAgg {
		cid = strings.TrimSpace(strings.ToLower(cid))
		if cid == "" {
			return nil
		}
		a := byCourse[cid]
		if a == nil {
			a = &courseAgg{}
			byCourse[cid] = a
		}
		return a
	}

	// 1. Zstd snapshots (primary)
	sRows, err := s.store.ReadDB.QueryContext(ctx, `
		SELECT course_id, records_zstd FROM user_course_snapshots WHERE user_id = ?
	`, userID)
	if err != nil {
		return err
	}
	for sRows.Next() {
		var cid string
		var blob []byte
		if err := sRows.Scan(&cid, &blob); err != nil {
			_ = sRows.Close()
			return err
		}
		recs, decErr := syncsvc.DecodeCourseSnapshot(cid, blob)
		if decErr != nil {
			continue
		}
		snapshotCourses[strings.ToLower(cid)] = true
		if agg := ensure(cid); agg != nil {
			agg.sum = syncsvc.SummarizeCourseRecords(recs)
		}
	}
	_ = sRows.Close()

	// 2. Legacy v1.0.0 user_question_records fallback for courses without snapshots
	lRows, err := s.store.ReadDB.QueryContext(ctx, `
		SELECT course_id,
		       SUM(CASE WHEN attempts > 0 THEN 1 ELSE 0 END),
		       COALESCE(SUM(attempts), 0),
		       COALESCE(SUM(correct_count), 0),
		       COALESCE(SUM(wrong_count), 0),
		       SUM(CASE WHEN consecutive_correct >= 2 AND in_wrong_book = 0 THEN 1 ELSE 0 END),
		       COALESCE(MAX(last_attempt_at_ms), 0)
		FROM user_question_records
		WHERE user_id = ?
		GROUP BY course_id
	`, userID)
	if err == nil {
		for lRows.Next() {
			var cid string
			var sum syncsvc.CourseStudySummary
			if err := lRows.Scan(&cid, &sum.AttemptedQuestions, &sum.TotalAttempts, &sum.CorrectCount, &sum.WrongCount, &sum.MasteredCount, &sum.LastStudyAt); err == nil {
				if !snapshotCourses[strings.ToLower(cid)] {
					if agg := ensure(cid); agg != nil {
						agg.sum = sum
					}
				}
			}
		}
		_ = lRows.Close()
	}

	// 3. Mock exam summaries (normalized to 0..100 and >= MinLeaderboardExamQuestions)
	eRows, err := s.store.ReadDB.QueryContext(ctx, `
		SELECT course_id, score, payload_json
		FROM user_exam_records
		WHERE user_id = ?
	`, userID)
	if err != nil {
		return err
	}
	for eRows.Next() {
		var cid string
		var rawScore float64
		var payload string
		if err := eRows.Scan(&cid, &rawScore, &payload); err == nil {
			pct, ok := syncsvc.NormalizeExamLeaderboardScore(rawScore, []byte(payload))
			if !ok {
				continue
			}
			if agg := ensure(cid); agg != nil {
				agg.examCount++
				if pct > agg.bestScore {
					agg.bestScore = pct
				}
			}
		}
	}
	_ = eRows.Close()

	// Ensure any course row already present in user_leaderboard_stats gets exam counters zeroed if pruned.
	if stRows, err := s.store.ReadDB.QueryContext(ctx, `SELECT course_id FROM user_leaderboard_stats WHERE user_id = ?`, userID); err == nil {
		for stRows.Next() {
			var cid string
			if stRows.Scan(&cid) == nil {
				ensure(cid)
			}
		}
		_ = stRows.Close()
	}

	if len(byCourse) == 0 {
		return nil
	}

	nowMs := time.Now().UnixMilli()
	isMySQL := s.store.IsMySQL()
	return s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		q := `
			INSERT INTO user_leaderboard_stats (
				user_id, course_id, attempted_questions, total_attempts, correct_count, wrong_count,
				mastered_count, mock_exam_count, best_exam_score, last_study_at_ms, updated_at_ms
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(user_id, course_id) DO UPDATE SET
				attempted_questions = excluded.attempted_questions,
				total_attempts = excluded.total_attempts,
				correct_count = excluded.correct_count,
				wrong_count = excluded.wrong_count,
				mastered_count = excluded.mastered_count,
				mock_exam_count = excluded.mock_exam_count,
				best_exam_score = excluded.best_exam_score,
				last_study_at_ms = excluded.last_study_at_ms,
				updated_at_ms = excluded.updated_at_ms
		`
		if isMySQL {
			q = `
				INSERT INTO user_leaderboard_stats (
					user_id, course_id, attempted_questions, total_attempts, correct_count, wrong_count,
					mastered_count, mock_exam_count, best_exam_score, last_study_at_ms, updated_at_ms
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON DUPLICATE KEY UPDATE
					attempted_questions = VALUES(attempted_questions),
					total_attempts = VALUES(total_attempts),
					correct_count = VALUES(correct_count),
					wrong_count = VALUES(wrong_count),
					mastered_count = VALUES(mastered_count),
					mock_exam_count = VALUES(mock_exam_count),
					best_exam_score = VALUES(best_exam_score),
					last_study_at_ms = VALUES(last_study_at_ms),
					updated_at_ms = VALUES(updated_at_ms)
			`
		}
		for cid, agg := range byCourse {
			if _, err := tx.ExecContext(ctx, q,
				userID, cid,
				agg.sum.AttemptedQuestions, agg.sum.TotalAttempts, agg.sum.CorrectCount, agg.sum.WrongCount,
				agg.sum.MasteredCount, agg.examCount, agg.bestScore, agg.sum.LastStudyAt, nowMs,
			); err != nil {
				return err
			}
		}
		return nil
	})
}

// SetOptIn joins or leaves the reciprocal leaderboard and invalidates caches across all nodes.
func (s *Service) SetOptIn(ctx context.Context, userID int64, optedIn bool) (int, error) {
	if optedIn {
		if err := s.RefreshUserStats(ctx, userID); err != nil {
			return 0, err
		}
	}

	nowMs := time.Now().UnixMilli()
	optedVal := 0
	joinedVal := int64(0)
	if optedIn {
		optedVal = 1
		joinedVal = nowMs
	}
	isMySQL := s.store.IsMySQL()

	err := s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		if isMySQL {
			_, err := tx.ExecContext(ctx, `
				INSERT INTO user_leaderboard_optin (user_id, opted_in, joined_at_ms, updated_at_ms)
				VALUES (?, ?, ?, ?)
				ON DUPLICATE KEY UPDATE
					opted_in = VALUES(opted_in),
					joined_at_ms = CASE WHEN VALUES(opted_in) = 1 AND joined_at_ms = 0 THEN VALUES(joined_at_ms) ELSE joined_at_ms END,
					updated_at_ms = VALUES(updated_at_ms)
			`, userID, optedVal, joinedVal, nowMs)
			return err
		}
		_, err := tx.ExecContext(ctx, `
			INSERT INTO user_leaderboard_optin (user_id, opted_in, joined_at_ms, updated_at_ms)
			VALUES (?, ?, ?, ?)
			ON CONFLICT(user_id) DO UPDATE SET
				opted_in = excluded.opted_in,
				joined_at_ms = CASE WHEN excluded.opted_in = 1 AND user_leaderboard_optin.joined_at_ms = 0 THEN excluded.joined_at_ms ELSE user_leaderboard_optin.joined_at_ms END,
				updated_at_ms = excluded.updated_at_ms
		`, userID, optedVal, joinedVal, nowMs)
		return err
	})
	if err != nil {
		return 0, err
	}

	s.InvalidateCache(ctx)
	return s.countParticipants(ctx), nil
}
