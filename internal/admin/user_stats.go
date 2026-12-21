package admin

import (
	"context"
	"database/sql"
	"errors"
	"math"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"sizheng/internal/httpx"
	syncsvc "sizheng/internal/sync"
)

// UserVaultUnlockDTO describes a hidden vault activation associated with a user account.
// Never exposes raw passcodes or DEKs.
type UserVaultUnlockDTO struct {
	CourseID      string `json:"courseId"`
	PasscodeID    *int64 `json:"passcodeId,omitempty"`
	CodePreview   string `json:"codePreview,omitempty"`
	PasscodeLabel string `json:"passcodeLabel,omitempty"`
	PasscodeScope string `json:"passcodeScope,omitempty"`
	UnlockedAt    int64  `json:"unlockedAt"`
}

// AdminUserListItemDTO extends the basic user record with vault activation and study/activity summaries.
type AdminUserListItemDTO struct {
	ID                   int64                `json:"id"`
	Username             string               `json:"username"`
	DisplayName          string               `json:"displayName"`
	Email                string               `json:"email,omitempty"`
	Role                 string               `json:"role"`
	Banned               bool                 `json:"banned"`
	TrustLevel           int                  `json:"trustLevel"`
	SyncSeq              int64                `json:"syncSeq"`
	CreatedAt            int64                `json:"createdAt"`
	VaultUnlocks         []UserVaultUnlockDTO `json:"vaultUnlocks"`
	CloudQuestionRecords int                  `json:"cloudQuestionRecords"`
	MockExamCount        int                  `json:"mockExamCount"`
	LastSeenAt           *int64               `json:"lastSeenAt,omitempty"`
	ActiveSessions       int                  `json:"activeSessions"`
}

// AdminUsersSummaryDTO gives global counts for user management filter tabs.
type AdminUsersSummaryDTO struct {
	TotalUsers         int `json:"totalUsers"`
	VaultUnlockedUsers int `json:"vaultUnlockedUsers"`
	BannedUsers        int `json:"bannedUsers"`
}

// UserSessionDTO represents a summarized login session (never exposing token_hash).
type UserSessionDTO struct {
	IPPrefix   string `json:"ipPrefix"`
	UserAgent  string `json:"userAgent"`
	CreatedAt  int64  `json:"createdAt"`
	LastSeenAt int64  `json:"lastSeenAt"`
	ExpiresAt  int64  `json:"expiresAt"`
	Active     bool   `json:"active"`
}

// UserCourseStudyDTO aggregates per-course learning metrics for a single user.
type UserCourseStudyDTO struct {
	CourseID           string   `json:"courseId"`
	RecordCount        int      `json:"recordCount"`
	AttemptedQuestions int      `json:"attemptedQuestions"`
	TotalAttempts      int      `json:"totalAttempts"`
	CorrectCount       int      `json:"correctCount"`
	WrongCount         int      `json:"wrongCount"`
	AccuracyPct        float64  `json:"accuracyPct"`
	MasteredCount      int      `json:"masteredCount"`
	WrongBookCount     int      `json:"wrongBookCount"`
	BookmarkedCount    int      `json:"bookmarkedCount"`
	MockExamCount      int      `json:"mockExamCount"`
	AvgExamScore       *float64 `json:"avgExamScore,omitempty"`
	BestExamScore      *float64 `json:"bestExamScore,omitempty"`
	CustomNoteCount    int      `json:"customNoteCount"`
	LastStudyAt        *int64   `json:"lastStudyAt,omitempty"`
	SnapshotUpdatedAt  *int64   `json:"snapshotUpdatedAt,omitempty"`
}

// UserRecentExamDTO summarizes a recent mock exam attempt.
type UserRecentExamDTO struct {
	ExamID    string  `json:"examId"`
	CourseID  string  `json:"courseId"`
	Score     float64 `json:"score"`
	CreatedAt int64   `json:"createdAt"`
}

// AdminUserProfileDTO holds account metadata (never exposing password_hash).
type AdminUserProfileDTO struct {
	ID          int64  `json:"id"`
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	Email       string `json:"email,omitempty"`
	Role        string `json:"role"`
	Banned      bool   `json:"banned"`
	TrustLevel  int    `json:"trustLevel"`
	SyncSeq     int64  `json:"syncSeq"`
	CreatedAt   int64  `json:"createdAt"`
	UpdatedAt   int64  `json:"updatedAt"`
}

// AdminUserActivityDTO summarizes session activity for a single user.
type AdminUserActivityDTO struct {
	ActiveSessions int              `json:"activeSessions"`
	TotalSessions  int              `json:"totalSessions"`
	LastSeenAt     *int64           `json:"lastSeenAt,omitempty"`
	LastLoginAt    *int64           `json:"lastLoginAt,omitempty"`
	RecentSessions []UserSessionDTO `json:"recentSessions"`
}

// AdminUserStudyDTO summarizes learning progress across all courses for a single user.
type AdminUserStudyDTO struct {
	TotalCloudRecords  int                  `json:"totalCloudRecords"`
	AttemptedQuestions int                  `json:"attemptedQuestions"`
	TotalAttempts      int                  `json:"totalAttempts"`
	CorrectCount       int                  `json:"correctCount"`
	WrongCount         int                  `json:"wrongCount"`
	AccuracyPct        float64              `json:"accuracyPct"`
	MasteredCount      int                  `json:"masteredCount"`
	WrongBookCount     int                  `json:"wrongBookCount"`
	BookmarkedCount    int                  `json:"bookmarkedCount"`
	MockExamCount      int                  `json:"mockExamCount"`
	CustomNoteCount    int                  `json:"customNoteCount"`
	LastStudyAt        *int64               `json:"lastStudyAt,omitempty"`
	Courses            []UserCourseStudyDTO `json:"courses"`
	RecentExams        []UserRecentExamDTO  `json:"recentExams"`
}

// AdminUserCommunityDTO summarizes community contributions and anti-abuse standing.
type AdminUserCommunityDTO struct {
	PledgeAcceptedAt     *int64 `json:"pledgeAcceptedAt,omitempty"`
	AbuseStrikes         int    `json:"abuseStrikes"`
	CooldownUntil        *int64 `json:"cooldownUntil,omitempty"`
	CommentsApproved     int    `json:"commentsApproved"`
	CommentsPending      int    `json:"commentsPending"`
	CommentsRejected     int    `json:"commentsRejected"`
	CommentLikesReceived int    `json:"commentLikesReceived"`
	ErrataSubmitted      int    `json:"errataSubmitted"`
	ErrataOpen           int    `json:"errataOpen"`
	ErrataPatched        int    `json:"errataPatched"`
	ErrataRejected       int    `json:"errataRejected"`
	ErrataVotesCast      int    `json:"errataVotesCast"`
	CommentReportsFiled  int    `json:"commentReportsFiled"`
}

// AdminUserDetailDTO is the full payload for GET /api/v1/admin/users/{id}/stats.
type AdminUserDetailDTO struct {
	User         AdminUserProfileDTO   `json:"user"`
	Activity     AdminUserActivityDTO  `json:"activity"`
	VaultUnlocks []UserVaultUnlockDTO  `json:"vaultUnlocks"`
	Study        AdminUserStudyDTO     `json:"study"`
	Community    AdminUserCommunityDTO `json:"community"`
}

func makeInPlaceholders(n int) string {
	if n <= 0 {
		return ""
	}
	var b strings.Builder
	b.Grow(n*2 - 1)
	for i := 0; i < n; i++ {
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteByte('?')
	}
	return b.String()
}

func calcAccuracyPct(correct, wrong int) float64 {
	total := correct + wrong
	if total <= 0 {
		return 0
	}
	return math.Round((float64(correct)/float64(total))*1000) / 10
}

func round1(v float64) float64 {
	return math.Round(v*10) / 10
}

func courseSortRank(courseID string) int {
	switch courseID {
	case "mayuan":
		return 0
	case "xigai":
		return 1
	default:
		return 2
	}
}

func (h *Handler) handleListUsers(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ctx := r.Context()
	q := r.URL.Query()
	queryText := strings.TrimSpace(q.Get("q"))
	filter := strings.ToLower(strings.TrimSpace(q.Get("filter")))
	if filter == "" {
		filter = "all"
	}
	limit, _ := strconv.Atoi(q.Get("limit"))
	if limit <= 0 {
		limit = 30
	} else if limit > 100 {
		limit = 100
	}
	offset, _ := strconv.Atoi(q.Get("offset"))
	if offset < 0 {
		offset = 0
	}

	db := h.store.ReadDB

	var summary AdminUsersSummaryDTO
	_ = db.QueryRowContext(ctx, `
		SELECT COUNT(*),
		       COALESCE(SUM(CASE WHEN banned != 0 THEN 1 ELSE 0 END), 0)
		FROM users
	`).Scan(&summary.TotalUsers, &summary.BannedUsers)
	_ = db.QueryRowContext(ctx, `SELECT COUNT(DISTINCT user_id) FROM user_vault_unlocks`).Scan(&summary.VaultUnlockedUsers)

	var clauses []string
	var args []any
	if queryText != "" {
		like := "%" + queryText + "%"
		clauses = append(clauses, `(LOWER(username) LIKE LOWER(?) OR LOWER(display_name) LIKE LOWER(?) OR LOWER(COALESCE(email, '')) LIKE LOWER(?))`)
		args = append(args, like, like, like)
	}
	switch filter {
	case "vault":
		clauses = append(clauses, `EXISTS (SELECT 1 FROM user_vault_unlocks uvu WHERE uvu.user_id = users.id)`)
	case "banned":
		clauses = append(clauses, `banned != 0`)
	}

	whereSQL := ""
	if len(clauses) > 0 {
		whereSQL = " WHERE " + strings.Join(clauses, " AND ")
	}

	var total int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM users`+whereSQL, args...).Scan(&total); err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "读取用户列表失败")
		return
	}

	listArgs := append(append([]any{}, args...), limit, offset)
	rows, err := db.QueryContext(ctx, `
		SELECT id, username, display_name, COALESCE(email, ''), role, banned, trust_level, sync_seq, created_at_ms
		FROM users`+whereSQL+`
		ORDER BY id DESC
		LIMIT ? OFFSET ?
	`, listArgs...)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "读取用户列表失败")
		return
	}
	defer rows.Close()

	users := make([]AdminUserListItemDTO, 0)
	byID := make(map[int64]*AdminUserListItemDTO)
	ids := make([]int64, 0)
	for rows.Next() {
		var u AdminUserListItemDTO
		var bannedInt int
		if err := rows.Scan(
			&u.ID, &u.Username, &u.DisplayName, &u.Email,
			&u.Role, &bannedInt, &u.TrustLevel, &u.SyncSeq, &u.CreatedAt,
		); err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "读取用户列表失败")
			return
		}
		u.Banned = bannedInt != 0
		u.VaultUnlocks = make([]UserVaultUnlockDTO, 0)
		users = append(users, u)
	}
	if err := rows.Err(); err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "读取用户列表失败")
		return
	}

	for i := range users {
		byID[users[i].ID] = &users[i]
		ids = append(ids, users[i].ID)
	}

	if len(ids) > 0 {
		h.enrichUserListItems(ctx, ids, byID)
	}

	httpx.WriteOK(w, map[string]any{
		"ok":      true,
		"total":   total,
		"summary": summary,
		"users":   users,
	})
}

func (h *Handler) enrichUserListItems(ctx context.Context, ids []int64, byID map[int64]*AdminUserListItemDTO) {
	db := h.store.ReadDB
	ph := makeInPlaceholders(len(ids))
	idArgs := make([]any, len(ids))
	for i, id := range ids {
		idArgs[i] = id
	}

	// 1. Vault unlocks joined with passcode metadata (never exposing raw passcode or DEK).
	if rows, err := db.QueryContext(ctx, `
		SELECT uvu.user_id, uvu.course_id, uvu.passcode_id,
		       COALESCE(vp.code_masked, ''), COALESCE(vp.label, ''), COALESCE(vp.scope, ''),
		       uvu.unlocked_at_ms
		FROM user_vault_unlocks uvu
		LEFT JOIN vault_passcodes vp ON vp.id = uvu.passcode_id
		WHERE uvu.user_id IN (`+ph+`)
		ORDER BY uvu.unlocked_at_ms DESC
	`, idArgs...); err == nil {
		for rows.Next() {
			var uid int64
			var pid sql.NullInt64
			var item UserVaultUnlockDTO
			if rows.Scan(&uid, &item.CourseID, &pid, &item.CodePreview, &item.PasscodeLabel, &item.PasscodeScope, &item.UnlockedAt) == nil {
				if pid.Valid {
					v := pid.Int64
					item.PasscodeID = &v
				}
				if u, ok := byID[uid]; ok {
					u.VaultUnlocks = append(u.VaultUnlocks, item)
				}
			}
		}
		_ = rows.Close()
	}

	// 2. Cloud question records from Zstd snapshots (+ legacy fallback if 0).
	if rows, err := db.QueryContext(ctx, `
		SELECT user_id, COALESCE(SUM(record_count), 0)
		FROM user_course_snapshots
		WHERE user_id IN (`+ph+`)
		GROUP BY user_id
	`, idArgs...); err == nil {
		for rows.Next() {
			var uid int64
			var cnt int
			if rows.Scan(&uid, &cnt) == nil {
				if u, ok := byID[uid]; ok {
					u.CloudQuestionRecords = cnt
				}
			}
		}
		_ = rows.Close()
	}

	var fallbackIDs []any
	for _, id := range ids {
		if u, ok := byID[id]; ok && u.CloudQuestionRecords == 0 {
			fallbackIDs = append(fallbackIDs, id)
		}
	}
	if len(fallbackIDs) > 0 {
		fph := makeInPlaceholders(len(fallbackIDs))
		if rows, err := db.QueryContext(ctx, `
			SELECT user_id, COUNT(*)
			FROM user_question_records
			WHERE user_id IN (`+fph+`)
			GROUP BY user_id
		`, fallbackIDs...); err == nil {
			for rows.Next() {
				var uid int64
				var cnt int
				if rows.Scan(&uid, &cnt) == nil {
					if u, ok := byID[uid]; ok && u.CloudQuestionRecords == 0 {
						u.CloudQuestionRecords = cnt
					}
				}
			}
			_ = rows.Close()
		}
	}

	// 3. Mock exam counts.
	if rows, err := db.QueryContext(ctx, `
		SELECT user_id, COUNT(*)
		FROM user_exam_records
		WHERE user_id IN (`+ph+`)
		GROUP BY user_id
	`, idArgs...); err == nil {
		for rows.Next() {
			var uid int64
			var cnt int
			if rows.Scan(&uid, &cnt) == nil {
				if u, ok := byID[uid]; ok {
					u.MockExamCount = cnt
				}
			}
		}
		_ = rows.Close()
	}

	// 4. Session activity summary.
	nowMs := time.Now().UnixMilli()
	sessArgs := append([]any{nowMs}, idArgs...)
	if rows, err := db.QueryContext(ctx, `
		SELECT user_id, MAX(last_seen_at_ms), COALESCE(SUM(CASE WHEN expires_at_ms > ? THEN 1 ELSE 0 END), 0)
		FROM sessions
		WHERE user_id IN (`+ph+`)
		GROUP BY user_id
	`, sessArgs...); err == nil {
		for rows.Next() {
			var uid int64
			var lastSeen sql.NullInt64
			var active int
			if rows.Scan(&uid, &lastSeen, &active) == nil {
				if u, ok := byID[uid]; ok {
					u.ActiveSessions = active
					if lastSeen.Valid && lastSeen.Int64 > 0 {
						ts := lastSeen.Int64
						u.LastSeenAt = &ts
					}
				}
			}
		}
		_ = rows.Close()
	}
}

func (h *Handler) handleUserStats(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_id", "用户 ID 无效")
		return
	}

	detail, err := h.computeUserDetail(r.Context(), id)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			httpx.WriteError(w, http.StatusNotFound, "not_found", "用户不存在")
			return
		}
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "读取用户详细统计失败")
		return
	}

	httpx.WriteOK(w, map[string]any{
		"ok":     true,
		"detail": detail,
	})
}

func (h *Handler) computeUserDetail(ctx context.Context, userID int64) (*AdminUserDetailDTO, error) {
	db := h.store.ReadDB
	nowMs := time.Now().UnixMilli()

	var profile AdminUserProfileDTO
	var bannedInt int
	err := db.QueryRowContext(ctx, `
		SELECT id, username, display_name, COALESCE(email, ''), role, banned, trust_level, sync_seq, created_at_ms, updated_at_ms
		FROM users WHERE id = ?
	`, userID).Scan(
		&profile.ID, &profile.Username, &profile.DisplayName, &profile.Email,
		&profile.Role, &bannedInt, &profile.TrustLevel, &profile.SyncSeq,
		&profile.CreatedAt, &profile.UpdatedAt,
	)
	if err != nil {
		return nil, err
	}
	profile.Banned = bannedInt != 0

	detail := &AdminUserDetailDTO{
		User:         profile,
		VaultUnlocks: make([]UserVaultUnlockDTO, 0),
		Activity: AdminUserActivityDTO{
			RecentSessions: make([]UserSessionDTO, 0),
		},
		Study: AdminUserStudyDTO{
			Courses:     make([]UserCourseStudyDTO, 0),
			RecentExams: make([]UserRecentExamDTO, 0),
		},
	}

	// Vault unlocks
	if rows, err := db.QueryContext(ctx, `
		SELECT uvu.course_id, uvu.passcode_id,
		       COALESCE(vp.code_masked, ''), COALESCE(vp.label, ''), COALESCE(vp.scope, ''),
		       uvu.unlocked_at_ms
		FROM user_vault_unlocks uvu
		LEFT JOIN vault_passcodes vp ON vp.id = uvu.passcode_id
		WHERE uvu.user_id = ?
		ORDER BY uvu.unlocked_at_ms DESC
	`, userID); err == nil {
		for rows.Next() {
			var pid sql.NullInt64
			var item UserVaultUnlockDTO
			if rows.Scan(&item.CourseID, &pid, &item.CodePreview, &item.PasscodeLabel, &item.PasscodeScope, &item.UnlockedAt) == nil {
				if pid.Valid {
					v := pid.Int64
					item.PasscodeID = &v
				}
				detail.VaultUnlocks = append(detail.VaultUnlocks, item)
			}
		}
		_ = rows.Close()
	}

	// Sessions summary & recent 5 sessions
	var lastSeen, lastLogin sql.NullInt64
	_ = db.QueryRowContext(ctx, `
		SELECT COUNT(*),
		       COALESCE(SUM(CASE WHEN expires_at_ms > ? THEN 1 ELSE 0 END), 0),
		       MAX(last_seen_at_ms),
		       MAX(created_at_ms)
		FROM sessions WHERE user_id = ?
	`, nowMs, userID).Scan(&detail.Activity.TotalSessions, &detail.Activity.ActiveSessions, &lastSeen, &lastLogin)
	if lastSeen.Valid && lastSeen.Int64 > 0 {
		ts := lastSeen.Int64
		detail.Activity.LastSeenAt = &ts
	}
	if lastLogin.Valid && lastLogin.Int64 > 0 {
		ts := lastLogin.Int64
		detail.Activity.LastLoginAt = &ts
	}

	if rows, err := db.QueryContext(ctx, `
		SELECT ip_prefix, user_agent, created_at_ms, last_seen_at_ms, expires_at_ms
		FROM sessions
		WHERE user_id = ?
		ORDER BY last_seen_at_ms DESC
		LIMIT 5
	`, userID); err == nil {
		for rows.Next() {
			var s UserSessionDTO
			if rows.Scan(&s.IPPrefix, &s.UserAgent, &s.CreatedAt, &s.LastSeenAt, &s.ExpiresAt) == nil {
				s.Active = s.ExpiresAt > nowMs
				detail.Activity.RecentSessions = append(detail.Activity.RecentSessions, s)
			}
		}
		_ = rows.Close()
	}

	// Per-course study aggregation (Zstd snapshots primary, legacy rows fallback for absent courses).
	courseMap := make(map[string]*UserCourseStudyDTO)
	snapshotCourses := make(map[string]bool)
	ensureCourse := func(cid string) *UserCourseStudyDTO {
		cid = strings.TrimSpace(cid)
		if cid == "" {
			return nil
		}
		cs, ok := courseMap[cid]
		if !ok {
			cs = &UserCourseStudyDTO{CourseID: cid}
			courseMap[cid] = cs
		}
		return cs
	}

	if rows, err := db.QueryContext(ctx, `
		SELECT course_id, records_zstd, record_count, updated_at_ms
		FROM user_course_snapshots
		WHERE user_id = ?
	`, userID); err == nil {
		for rows.Next() {
			var cid string
			var blob []byte
			var recCount int
			var updatedAt int64
			if rows.Scan(&cid, &blob, &recCount, &updatedAt) != nil {
				continue
			}
			cs := ensureCourse(cid)
			if cs == nil {
				continue
			}
			snapshotCourses[cid] = true
			cs.RecordCount = recCount
			if updatedAt > 0 {
				ts := updatedAt
				cs.SnapshotUpdatedAt = &ts
			}
			records, decErr := syncsvc.DecodeCourseSnapshot(cid, blob)
			if decErr != nil {
				continue
			}
			if len(records) > cs.RecordCount {
				cs.RecordCount = len(records)
			}
			var maxLast int64
			for _, rec := range records {
				if rec.Attempts > 0 {
					cs.AttemptedQuestions++
					cs.TotalAttempts += rec.Attempts
				}
				cs.CorrectCount += rec.CorrectCount
				cs.WrongCount += rec.WrongCount
				if rec.InWrongBook {
					cs.WrongBookCount++
				}
				if rec.Bookmarked {
					cs.BookmarkedCount++
				}
				if rec.ConsecutiveCorrect >= 2 && !rec.InWrongBook {
					cs.MasteredCount++
				}
				if rec.LastAttemptAt > maxLast {
					maxLast = rec.LastAttemptAt
				}
			}
			cs.AccuracyPct = calcAccuracyPct(cs.CorrectCount, cs.WrongCount)
			if maxLast > 0 {
				ts := maxLast
				cs.LastStudyAt = &ts
			}
		}
		_ = rows.Close()
	}

	// Legacy fallback for any course not yet in user_course_snapshots.
	if rows, err := db.QueryContext(ctx, `
		SELECT course_id,
		       COUNT(*),
		       COALESCE(SUM(CASE WHEN attempts > 0 THEN 1 ELSE 0 END), 0),
		       COALESCE(SUM(attempts), 0),
		       COALESCE(SUM(correct_count), 0),
		       COALESCE(SUM(wrong_count), 0),
		       COALESCE(SUM(CASE WHEN in_wrong_book != 0 THEN 1 ELSE 0 END), 0),
		       COALESCE(SUM(CASE WHEN bookmarked != 0 THEN 1 ELSE 0 END), 0),
		       COALESCE(SUM(CASE WHEN consecutive_correct >= 2 AND in_wrong_book = 0 THEN 1 ELSE 0 END), 0),
		       MAX(last_attempt_at_ms)
		FROM user_question_records
		WHERE user_id = ?
		GROUP BY course_id
	`, userID); err == nil {
		for rows.Next() {
			var cid string
			var recCount, attempted, totalAtt, correct, wrong, wb, bm, mastered int
			var maxLast sql.NullInt64
			if rows.Scan(&cid, &recCount, &attempted, &totalAtt, &correct, &wrong, &wb, &bm, &mastered, &maxLast) != nil {
				continue
			}
			if snapshotCourses[cid] {
				continue
			}
			cs := ensureCourse(cid)
			if cs == nil {
				continue
			}
			cs.RecordCount = recCount
			cs.AttemptedQuestions = attempted
			cs.TotalAttempts = totalAtt
			cs.CorrectCount = correct
			cs.WrongCount = wrong
			cs.WrongBookCount = wb
			cs.BookmarkedCount = bm
			cs.MasteredCount = mastered
			cs.AccuracyPct = calcAccuracyPct(correct, wrong)
			if maxLast.Valid && maxLast.Int64 > 0 {
				ts := maxLast.Int64
				cs.LastStudyAt = &ts
			}
		}
		_ = rows.Close()
	}

	// Mock exam aggregates per course + recent 5 exams.
	if rows, err := db.QueryContext(ctx, `
		SELECT course_id, COUNT(*), AVG(score), MAX(score)
		FROM user_exam_records
		WHERE user_id = ?
		GROUP BY course_id
	`, userID); err == nil {
		for rows.Next() {
			var cid string
			var cnt int
			var avgScore, maxScore sql.NullFloat64
			if rows.Scan(&cid, &cnt, &avgScore, &maxScore) != nil {
				continue
			}
			cs := ensureCourse(cid)
			if cs == nil {
				continue
			}
			cs.MockExamCount = cnt
			if avgScore.Valid {
				v := round1(avgScore.Float64)
				cs.AvgExamScore = &v
			}
			if maxScore.Valid {
				v := round1(maxScore.Float64)
				cs.BestExamScore = &v
			}
		}
		_ = rows.Close()
	}

	if rows, err := db.QueryContext(ctx, `
		SELECT exam_id, course_id, score, created_at_ms
		FROM user_exam_records
		WHERE user_id = ?
		ORDER BY created_at_ms DESC
		LIMIT 5
	`, userID); err == nil {
		for rows.Next() {
			var ex UserRecentExamDTO
			if rows.Scan(&ex.ExamID, &ex.CourseID, &ex.Score, &ex.CreatedAt) == nil {
				ex.Score = round1(ex.Score)
				detail.Study.RecentExams = append(detail.Study.RecentExams, ex)
			}
		}
		_ = rows.Close()
	}

	// Custom notes per course.
	if rows, err := db.QueryContext(ctx, `
		SELECT course_id, COUNT(*)
		FROM user_custom_notes
		WHERE user_id = ? AND deleted = 0
		GROUP BY course_id
	`, userID); err == nil {
		for rows.Next() {
			var cid string
			var cnt int
			if rows.Scan(&cid, &cnt) != nil {
				continue
			}
			if cs := ensureCourse(cid); cs != nil {
				cs.CustomNoteCount = cnt
			}
		}
		_ = rows.Close()
	}

	// Finalize sorted courses list and global study totals.
	courses := make([]UserCourseStudyDTO, 0, len(courseMap))
	var globalLastStudy int64
	for _, cs := range courseMap {
		courses = append(courses, *cs)
		detail.Study.TotalCloudRecords += cs.RecordCount
		detail.Study.AttemptedQuestions += cs.AttemptedQuestions
		detail.Study.TotalAttempts += cs.TotalAttempts
		detail.Study.CorrectCount += cs.CorrectCount
		detail.Study.WrongCount += cs.WrongCount
		detail.Study.MasteredCount += cs.MasteredCount
		detail.Study.WrongBookCount += cs.WrongBookCount
		detail.Study.BookmarkedCount += cs.BookmarkedCount
		detail.Study.MockExamCount += cs.MockExamCount
		detail.Study.CustomNoteCount += cs.CustomNoteCount
		if cs.LastStudyAt != nil && *cs.LastStudyAt > globalLastStudy {
			globalLastStudy = *cs.LastStudyAt
		}
	}
	sort.Slice(courses, func(i, j int) bool {
		ri, rj := courseSortRank(courses[i].CourseID), courseSortRank(courses[j].CourseID)
		if ri != rj {
			return ri < rj
		}
		return courses[i].CourseID < courses[j].CourseID
	})
	detail.Study.Courses = courses
	detail.Study.AccuracyPct = calcAccuracyPct(detail.Study.CorrectCount, detail.Study.WrongCount)
	if globalLastStudy > 0 {
		ts := globalLastStudy
		detail.Study.LastStudyAt = &ts
	}

	// Community & governance stats.
	var pledgeAt, cooldownUntil sql.NullInt64
	_ = db.QueryRowContext(ctx, `
		SELECT pledge_accepted_at_ms, abuse_strikes, cooldown_until_ms
		FROM user_community_meta
		WHERE user_id = ?
	`, userID).Scan(&pledgeAt, &detail.Community.AbuseStrikes, &cooldownUntil)
	if pledgeAt.Valid && pledgeAt.Int64 > 0 {
		ts := pledgeAt.Int64
		detail.Community.PledgeAcceptedAt = &ts
	}
	if cooldownUntil.Valid && cooldownUntil.Int64 > nowMs {
		ts := cooldownUntil.Int64
		detail.Community.CooldownUntil = &ts
	}

	_ = db.QueryRowContext(ctx, `
		SELECT COALESCE(SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END), 0),
		       COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0),
		       COALESCE(SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END), 0),
		       COALESCE(SUM(like_count), 0)
		FROM question_comments
		WHERE user_id = ?
	`, userID).Scan(
		&detail.Community.CommentsApproved,
		&detail.Community.CommentsPending,
		&detail.Community.CommentsRejected,
		&detail.Community.CommentLikesReceived,
	)

	_ = db.QueryRowContext(ctx, `
		SELECT COUNT(*),
		       COALESCE(SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END), 0),
		       COALESCE(SUM(CASE WHEN status = 'resolved_patched' THEN 1 ELSE 0 END), 0),
		       COALESCE(SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END), 0)
		FROM question_reports
		WHERE user_id = ?
	`, userID).Scan(
		&detail.Community.ErrataSubmitted,
		&detail.Community.ErrataOpen,
		&detail.Community.ErrataPatched,
		&detail.Community.ErrataRejected,
	)

	_ = db.QueryRowContext(ctx, `SELECT COUNT(*) FROM errata_report_votes WHERE user_id = ?`, userID).Scan(&detail.Community.ErrataVotesCast)
	_ = db.QueryRowContext(ctx, `SELECT COUNT(*) FROM comment_reports WHERE reporter_id = ?`, userID).Scan(&detail.Community.CommentReportsFiled)

	return detail, nil
}
