package errata

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/andybalholm/brotli"

	"sizheng/internal/antiabuse"
	"sizheng/internal/auth"
	"sizheng/internal/cache"
	"sizheng/internal/community"
	"sizheng/internal/httpx"
	"sizheng/internal/store"
)

const DisputedThreshold = 3

var (
	ErrInvalidCategory     = errors.New("错误类型无效")
	ErrInvalidDetail       = errors.New("请填写具体的纠错说明（4-1000 字）")
	ErrReportNotFound      = errors.New("纠错工单不存在")
	ErrPatchNotFound       = errors.New("补丁不存在")
	ErrRateLimited         = errors.New("提交反馈过于频繁，请稍后再试")
	ErrUnknownCourse       = errors.New("未知科目")
	ErrAnswerRequired      = errors.New("请先作答本题后再提交纠错或表态")
	ErrDuplicateOpenReport = errors.New("你已提交过本题的待处理纠错，请勿重复提交")
	ErrContentBlocked      = errors.New("纠错说明包含违规或敏感内容")
	ErrLowQualityContent   = errors.New("纠错说明包含过多无意义重复或符号")
	ErrDuplicateContent    = errors.New("请勿在短时间内重复提交相同内容")
	ErrCooldownActive      = errors.New("触发防滥用保护，请稍后再试")
	ErrSelfVoteForbidden   = errors.New("不能对自己的纠错反馈表态")
	ErrInvalidVote         = errors.New("表态选项无效（仅支持 agree / disagree / none）")
	ErrReportNotOpen       = errors.New("该纠错已处理完毕，暂不支持表态")
)

var knownCourses = map[string]bool{
	"mayuan":  true,
	"xigai":   true,
	"shigang": true,
	"maogai":  true,
	"sixiu":   true,
}

var validCategories = map[string]bool{
	"wrong_answer":    true,
	"typo":            true,
	"bad_explanation": true,
	"outdated":        true,
	"wrong_section":   true,
}

// ReportDTO is the API representation of a question error report.
type ReportDTO struct {
	ID              int64   `json:"id"`
	CourseID        string  `json:"courseId"`
	QuestionID      string  `json:"questionId"`
	UserID          int64   `json:"userId"`
	Username        string  `json:"username,omitempty"`
	DisplayName     string  `json:"displayName,omitempty"`
	Category        string  `json:"category"`
	SuggestedAnswer string  `json:"suggestedAnswer,omitempty"`
	Detail          string  `json:"detail"`
	Status          string  `json:"status"`
	AdminReply      string  `json:"adminReply,omitempty"`
	AgreeCount      int     `json:"agreeCount"`
	DisagreeCount   int     `json:"disagreeCount"`
	WeightedScore   float64 `json:"weightedScore"`
	MyVote          string  `json:"myVote,omitempty"`
	IsMine          bool    `json:"isMine,omitempty"`
	CreatedAt       int64   `json:"createdAt"`
	ResolvedAt      *int64  `json:"resolvedAt,omitempty"`
}

// SubmitReportOptions carries anti-abuse context for errata submission.
type SubmitReportOptions struct {
	CourseID         string
	QuestionID       string
	Category         string
	SuggestedAnswer  string
	Detail           string
	IPPrefix         string
	SkipAnswerCheck  bool
}

// VoteResult returns the updated vote tally for an errata report.
type VoteResult struct {
	ReportID      int64   `json:"reportId"`
	Vote          string  `json:"vote"`
	AgreeCount    int     `json:"agreeCount"`
	DisagreeCount int     `json:"disagreeCount"`
	WeightedScore float64 `json:"weightedScore"`
}

// OptionItem mirrors frontend question option structure.
type OptionItem struct {
	Key  string `json:"key"`
	Text string `json:"text"`
}

// QuestionPatchFields defines fields a live hot-patch can override on a question.
type QuestionPatchFields struct {
	Stem        *string      `json:"stem,omitempty"`
	Options     []OptionItem `json:"options,omitempty"`
	Answer      []string     `json:"answer,omitempty"`
	AnswerStr   *string      `json:"answerStr,omitempty"`
	Explanation *string      `json:"explanation,omitempty"`
	AnswerNote  *string      `json:"answerNote,omitempty"`
	SectionID   *string      `json:"sectionId,omitempty"`
	Hidden      *bool        `json:"hidden,omitempty"`
}

// PatchEntry is stored in the per-course patches map.
type PatchEntry struct {
	PatchVersion int64               `json:"patchVersion"`
	UpdatedAt    int64               `json:"updatedAt"`
	Fields       QuestionPatchFields `json:"fields"`
}

// AdminPatchDTO includes metadata for admin listing.
type AdminPatchDTO struct {
	PatchVersion   int64               `json:"patchVersion"`
	CourseID       string              `json:"courseId"`
	QuestionID     string              `json:"questionId"`
	Fields         QuestionPatchFields `json:"fields"`
	ApprovedBy     *int64              `json:"approvedBy,omitempty"`
	SourceReportID *int64              `json:"sourceReportId,omitempty"`
	UpdatedAt      int64               `json:"updatedAt"`
}

// DisputedInfo marks a question with >= 3 distinct open error reporters.
type DisputedInfo struct {
	ReportCount int    `json:"reportCount"`
	TopCategory string `json:"topCategory"`
}

// AdminReportGroup aggregates reports by question for the admin triage workbench.
type AdminReportGroup struct {
	CourseID         string               `json:"courseId"`
	QuestionID       string               `json:"questionId"`
	OpenCount        int                  `json:"openCount"`
	TotalCount       int                  `json:"totalCount"`
	NetWeightedScore float64              `json:"netWeightedScore"`
	LatestAt         int64                `json:"latestAt"`
	ConsensusAnswer  string               `json:"consensusAnswer,omitempty"`
	Reports          []ReportDTO          `json:"reports"`
	ActivePatch      *QuestionPatchFields `json:"activePatch,omitempty"`
}

// PrebuiltPatchSnapshot holds lock-free pre-compressed bytes & ETag for a course.
type PrebuiltPatchSnapshot struct {
	CourseID string
	Version  int64
	Raw      []byte
	Gzip     []byte
	Brotli   []byte
	ETag     string
}

type courseSlot struct {
	ptr atomic.Pointer[PrebuiltPatchSnapshot]
}

// Service manages errata reports, voting, disputed-question aggregation, and lock-free hot-patch snapshots.
type Service struct {
	store          *store.Store
	distCache      *cache.Cache
	guard          *antiabuse.Guard
	filter         *community.ContentFilter
	answerChecker  community.AnswerChecker
	ipEx           *httpx.IPExtractor
	reportRL       *httpx.SlidingWindowLimiter
	reportDayRL    *httpx.SlidingWindowLimiter
	reportIPHourRL *httpx.SlidingWindowLimiter
	voteUserMinRL  *httpx.SlidingWindowLimiter
	voteUserHourRL *httpx.SlidingWindowLimiter
	voteIPMinRL    *httpx.SlidingWindowLimiter
	voteFlipRL     *httpx.SlidingWindowLimiter

	mu    sync.RWMutex
	slots map[string]*courseSlot
}

// SetCache attaches an optional distributed Redis/Memory Cache for rate limits and Pub/Sub broadcasts.
func (s *Service) SetCache(c *cache.Cache) {
	s.distCache = c
	if s.guard != nil {
		s.guard.SetCache(c)
	}
}

// SetAnswerChecker attaches the Zstd-snapshot-backed AnswerChecker for answer-gated reporting/voting.
func (s *Service) SetAnswerChecker(ac community.AnswerChecker) {
	s.answerChecker = ac
}

// SetIPExtractor attaches an IPExtractor for per-IP rate limiting and brigading detection.
func (s *Service) SetIPExtractor(ipEx *httpx.IPExtractor) {
	s.ipEx = ipEx
}

// SetFilter attaches an Aho-Corasick content filter for errata report details.
func (s *Service) SetFilter(f *community.ContentFilter) {
	if f != nil {
		s.filter = f
	}
}

// NewService constructs an errata Service and pre-builds snapshots for known courses.
func NewService(ctx context.Context, st *store.Store, initialCourses []string) (*Service, error) {
	svc := &Service{
		store:          st,
		guard:          antiabuse.NewGuard(st),
		filter:         community.NewDefaultFilter(),
		reportRL:       httpx.NewSlidingWindowLimiter(8, time.Hour, 65536),
		reportDayRL:    httpx.NewSlidingWindowLimiter(20, 24*time.Hour, 65536),
		reportIPHourRL: httpx.NewSlidingWindowLimiter(20, time.Hour, 65536),
		voteUserMinRL:  httpx.NewSlidingWindowLimiter(20, time.Minute, 65536),
		voteUserHourRL: httpx.NewSlidingWindowLimiter(120, time.Hour, 65536),
		voteIPMinRL:    httpx.NewSlidingWindowLimiter(45, time.Minute, 65536),
		voteFlipRL:     httpx.NewSlidingWindowLimiter(4, 5*time.Minute, 65536),
		slots:          make(map[string]*courseSlot),
	}
	if len(initialCourses) == 0 {
		initialCourses = []string{"mayuan", "xigai"}
	}
	for _, cid := range initialCourses {
		svc.getOrCreateSlot(cid)
	}
	if err := svc.RefreshAll(ctx); err != nil {
		return nil, err
	}
	return svc, nil
}

func (s *Service) allowLimit(ctx context.Context, scope, key string, limit int, window time.Duration, local *httpx.SlidingWindowLimiter) bool {
	if key == "" {
		return true
	}
	if s.distCache != nil {
		ok, _ := s.distCache.AllowRateLimit(ctx, scope, key, limit, window)
		return ok
	}
	ok, _, _ := local.Allow(key)
	return ok
}

func (s *Service) hasAnswered(ctx context.Context, userID int64, courseID, qid string) (bool, error) {
	if s.answerChecker != nil {
		return s.answerChecker.HasAnswered(ctx, userID, courseID, qid)
	}
	var answered int
	err := s.store.ReadDB.QueryRowContext(ctx, `
		SELECT 1 FROM user_question_records
		WHERE user_id = ? AND question_id = ? AND attempts > 0
		LIMIT 1
	`, userID, qid).Scan(&answered)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

func round2(v float64) float64 {
	return math.Round(v*100) / 100
}

func (s *Service) getOrCreateSlot(courseID string) *courseSlot {
	courseID = strings.TrimSpace(strings.ToLower(courseID))
	s.mu.RLock()
	slot, ok := s.slots[courseID]
	s.mu.RUnlock()
	if ok {
		return slot
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if slot, ok = s.slots[courseID]; ok {
		return slot
	}
	slot = &courseSlot{}
	s.slots[courseID] = slot
	return slot
}

// Snapshot returns the pre-compressed lock-free snapshot for courseID.
// Rejects unknown courses to prevent unbounded memory growth.
func (s *Service) Snapshot(ctx context.Context, courseID string) (*PrebuiltPatchSnapshot, error) {
	courseID = strings.TrimSpace(strings.ToLower(courseID))
	s.mu.RLock()
	slot, registered := s.slots[courseID]
	s.mu.RUnlock()
	if !registered {
		if !knownCourses[courseID] {
			return nil, ErrUnknownCourse
		}
		slot = s.getOrCreateSlot(courseID)
	}
	if snap := slot.ptr.Load(); snap != nil {
		return snap, nil
	}
	if err := s.RefreshCourse(ctx, courseID); err != nil {
		return nil, err
	}
	return slot.ptr.Load(), nil
}

// CoursePatchVersion returns the latest patch_version for courseID (used by /api/v1/manifest).
func (s *Service) CoursePatchVersion(courseID string) int64 {
	courseID = strings.TrimSpace(strings.ToLower(courseID))
	s.mu.RLock()
	slot, ok := s.slots[courseID]
	s.mu.RUnlock()
	if !ok {
		return 0
	}
	if snap := slot.ptr.Load(); snap != nil {
		return snap.Version
	}
	return 0
}

// RefreshAll rebuilds snapshots for all registered courses and any courses present in DB.
func (s *Service) RefreshAll(ctx context.Context) error {
	courses := make(map[string]struct{})
	s.mu.RLock()
	for cid := range s.slots {
		courses[cid] = struct{}{}
	}
	s.mu.RUnlock()

	if rows, err := s.store.ReadDB.QueryContext(ctx, `SELECT DISTINCT course_id FROM question_patches UNION SELECT DISTINCT course_id FROM question_reports`); err == nil {
		defer rows.Close()
		for rows.Next() {
			var cid string
			if err := rows.Scan(&cid); err == nil && cid != "" {
				courses[cid] = struct{}{}
			}
		}
	}

	for cid := range courses {
		if err := s.RefreshCourse(ctx, cid); err != nil {
			return err
		}
	}
	return nil
}

// RefreshCourse rebuilds and atomically swaps the pre-compressed patches+disputed snapshot for courseID.
func (s *Service) RefreshCourse(ctx context.Context, courseID string) error {
	courseID = strings.TrimSpace(strings.ToLower(courseID))
	if courseID == "" {
		return nil
	}

	patches := make(map[string]PatchEntry)
	var maxVer int64

	pRows, err := s.store.ReadDB.QueryContext(ctx, `
		SELECT patch_version, question_id, patch_json, updated_at_ms
		FROM question_patches
		WHERE course_id = ?
		ORDER BY patch_version ASC
	`, courseID)
	if err != nil {
		return err
	}
	defer pRows.Close()
	for pRows.Next() {
		var ver, upd int64
		var qid, pJSON string
		if err := pRows.Scan(&ver, &qid, &pJSON, &upd); err != nil {
			return err
		}
		var fields QuestionPatchFields
		if err := json.Unmarshal([]byte(pJSON), &fields); err != nil {
			continue
		}
		patches[qid] = PatchEntry{PatchVersion: ver, UpdatedAt: upd, Fields: fields}
		if ver > maxVer {
			maxVer = ver
		}
	}
	if err := pRows.Err(); err != nil {
		return err
	}

	// Aggregate open reports by question_id to build openCounts and weighted disputed flags.
	openCounts := make(map[string]int)
	disputed := make(map[string]DisputedInfo)
	dRows, err := s.store.ReadDB.QueryContext(ctx, `
		SELECT question_id, category, COUNT(DISTINCT user_id) AS reporters
		FROM question_reports
		WHERE course_id = ? AND status = 'open'
		GROUP BY question_id, category
	`, courseID)
	if err != nil {
		return err
	}
	defer dRows.Close()

	type agg struct {
		topCat   string
		topCount int
	}
	catTop := make(map[string]agg)
	for dRows.Next() {
		var qid, cat string
		var cnt int
		if err := dRows.Scan(&qid, &cat, &cnt); err != nil {
			return err
		}
		cur := catTop[qid]
		if cnt > cur.topCount {
			cur.topCount = cnt
			cur.topCat = cat
			catTop[qid] = cur
		}
	}
	if err := dRows.Err(); err != nil {
		return err
	}

	ocRows, err := s.store.ReadDB.QueryContext(ctx, `
		SELECT question_id, COUNT(*) AS open_cnt
		FROM question_reports
		WHERE course_id = ? AND status = 'open'
		GROUP BY question_id
	`, courseID)
	if err != nil {
		return err
	}
	defer ocRows.Close()
	for ocRows.Next() {
		var qid string
		var cnt int
		if err := ocRows.Scan(&qid, &cnt); err != nil {
			return err
		}
		openCounts[qid] = cnt
	}
	if err := ocRows.Err(); err != nil {
		return err
	}

	// Per-question distinct reporters + weighted vote consensus (anti-brigade disputed detection).
	qRows, err := s.store.ReadDB.QueryContext(ctx, `
		SELECT r.question_id, COUNT(DISTINCT r.user_id) AS distinct_users
		FROM question_reports r
		WHERE r.course_id = ? AND r.status = 'open'
		GROUP BY r.question_id
	`, courseID)
	if err != nil {
		return err
	}
	defer qRows.Close()
	distinctByQ := make(map[string]int)
	for qRows.Next() {
		var qid string
		var cnt int
		if err := qRows.Scan(&qid, &cnt); err != nil {
			return err
		}
		distinctByQ[qid] = cnt
	}
	if err := qRows.Err(); err != nil {
		return err
	}

	type voteAgg struct {
		netWeight  float64
		maxAgree   int
		maxWScore  float64
	}
	voteByQ := make(map[string]voteAgg)
	vRows, err := s.store.ReadDB.QueryContext(ctx, `
		SELECT r.question_id, r.id,
		       COALESCE(SUM(CASE WHEN v.vote = 'agree' THEN 1 ELSE 0 END), 0) AS agree_cnt,
		       COALESCE(SUM(CASE WHEN v.vote = 'agree' THEN v.weight WHEN v.vote = 'disagree' THEN -v.weight ELSE 0 END), 0) AS w_score
		FROM question_reports r
		LEFT JOIN errata_report_votes v ON v.report_id = r.id
		WHERE r.course_id = ? AND r.status = 'open'
		GROUP BY r.question_id, r.id
	`, courseID)
	if err == nil {
		defer vRows.Close()
		for vRows.Next() {
			var qid string
			var rid int64
			var agreeCnt int
			var wScore float64
			if err := vRows.Scan(&qid, &rid, &agreeCnt, &wScore); err == nil {
				cur := voteByQ[qid]
				cur.netWeight += wScore
				if agreeCnt > cur.maxAgree {
					cur.maxAgree = agreeCnt
				}
				if wScore > cur.maxWScore {
					cur.maxWScore = wScore
				}
				voteByQ[qid] = cur
			}
		}
	}

	for qid, distinctCnt := range distinctByQ {
		va := voteByQ[qid]
		if (distinctCnt >= DisputedThreshold && va.netWeight >= -1.0) || (va.maxAgree >= 4 && va.maxWScore >= 3.0) {
			disputed[qid] = DisputedInfo{
				ReportCount: distinctCnt,
				TopCategory: catTop[qid].topCat,
			}
		}
	}

	payloadObj := map[string]any{
		"ok":          true,
		"courseId":    courseID,
		"version":     maxVer,
		"generatedAt": time.Now().UnixMilli(),
		"patches":     patches,
		"disputed":    disputed,
		"openCounts":  openCounts,
	}
	raw, err := json.Marshal(payloadObj)
	if err != nil {
		return err
	}

	// Hash content without generatedAt for stable ETag across identical refreshes!
	etagInput, _ := json.Marshal(map[string]any{
		"version":    maxVer,
		"patches":    patches,
		"disputed":   disputed,
		"openCounts": openCounts,
	})
	sum := sha256.Sum256(etagInput)
	etag := `"` + hex.EncodeToString(sum[:8]) + `"`

	var gzBuf bytes.Buffer
	if gw, err := gzip.NewWriterLevel(&gzBuf, gzip.BestCompression); err == nil {
		_, _ = gw.Write(raw)
		_ = gw.Close()
	}
	var brBuf bytes.Buffer
	bw := brotli.NewWriterLevel(&brBuf, brotli.BestCompression)
	_, _ = bw.Write(raw)
	_ = bw.Close()

	snap := &PrebuiltPatchSnapshot{
		CourseID: courseID,
		Version:  maxVer,
		Raw:      raw,
		Gzip:     gzBuf.Bytes(),
		Brotli:   brBuf.Bytes(),
		ETag:     etag,
	}
	s.getOrCreateSlot(courseID).ptr.Store(snap)
	return nil
}

// SubmitReport creates a structured errata report from an authenticated user.
// Kept backward-compatible for direct Go callers (skips answer-gating when answerChecker is unset).
func (s *Service) SubmitReport(ctx context.Context, userID int64, courseID, qid, category, suggestedAnswer, detail string) (*ReportDTO, error) {
	return s.SubmitReportWithOptions(ctx, auth.UserDTO{ID: userID, Role: "user"}, SubmitReportOptions{
		CourseID:        courseID,
		QuestionID:      qid,
		Category:        category,
		SuggestedAnswer: suggestedAnswer,
		Detail:          detail,
		SkipAnswerCheck: true,
	})
}

// SubmitReportWithOptions enforces cooldown, rate limits, answer-gating, duplicate open report guard,
// content quality, Aho-Corasick filtering, and duplicate/raid checks.
func (s *Service) SubmitReportWithOptions(ctx context.Context, user auth.UserDTO, opts SubmitReportOptions) (*ReportDTO, error) {
	courseID := strings.TrimSpace(strings.ToLower(opts.CourseID))
	qid := strings.TrimSpace(opts.QuestionID)
	category := strings.TrimSpace(strings.ToLower(opts.Category))
	suggestedAnswer := strings.TrimSpace(strings.ToUpper(opts.SuggestedAnswer))
	detail := strings.TrimSpace(opts.Detail)

	if courseID == "" && strings.Contains(qid, ":") {
		courseID = strings.ToLower(strings.SplitN(qid, ":", 2)[0])
	}
	if courseID == "" || qid == "" {
		return nil, errors.New("缺少科目或题目 ID")
	}
	if !validCategories[category] {
		return nil, ErrInvalidCategory
	}
	if n := utf8.RuneCountInString(detail); n < 4 || n > 1000 {
		return nil, ErrInvalidDetail
	}
	if len(suggestedAnswer) > 32 {
		suggestedAnswer = suggestedAnswer[:32]
	}

	nowMs := time.Now().UnixMilli()
	if user.Role != "admin" {
		if meta, mErr := s.guard.GetUserMeta(ctx, user.ID); mErr == nil {
			if blocked, rem := antiabuse.CheckCooldown(meta, nowMs); blocked {
				return nil, fmt.Errorf("%w（剩余约 %d 秒）", ErrCooldownActive, rem)
			}
		}
		rlKey := "uid:" + strconv.FormatInt(user.ID, 10)
		if !s.allowLimit(ctx, "errata_report", rlKey, 8, time.Hour, s.reportRL) {
			return nil, ErrRateLimited
		}
		if !s.allowLimit(ctx, "errata_report_day", rlKey, 20, 24*time.Hour, s.reportDayRL) {
			return nil, ErrRateLimited
		}
		if opts.IPPrefix != "" {
			if !s.allowLimit(ctx, "errata_report_ip", "ip:"+opts.IPPrefix, 20, time.Hour, s.reportIPHourRL) {
				return nil, ErrRateLimited
			}
		}

		if !opts.SkipAnswerCheck {
			hasAns, err := s.hasAnswered(ctx, user.ID, courseID, qid)
			if err != nil {
				return nil, err
			}
			if !hasAns {
				return nil, ErrAnswerRequired
			}
		}

		// Prevent spamming multiple open reports for the same question by one user.
		var exists int
		err := s.store.ReadDB.QueryRowContext(ctx, `
			SELECT 1 FROM question_reports
			WHERE user_id = ? AND question_id = ? AND status = 'open'
			LIMIT 1
		`, user.ID, qid).Scan(&exists)
		if err == nil {
			return nil, ErrDuplicateOpenReport
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
	}

	if qOK, qReason := antiabuse.CheckContentQuality(detail); !qOK {
		return nil, fmt.Errorf("%w: %s", ErrLowQualityContent, qReason)
	}
	if s.filter != nil {
		verdict := s.filter.Check(detail)
		if verdict.Verdict == community.VerdictBlock {
			if user.Role != "admin" {
				_, _ = s.guard.RecordStrike(ctx, user.ID, 1)
			}
			return nil, fmt.Errorf("%w: %s", ErrContentBlocked, verdict.Reason)
		}
	}
	if user.Role != "admin" {
		if isDup, _ := s.guard.CheckDuplicateOrRaid(ctx, "errata", user.ID, antiabuse.NormalizeText(detail)); isDup {
			return nil, ErrDuplicateContent
		}
	}

	var id int64
	err := s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `
			INSERT INTO question_reports (course_id, question_id, user_id, category, suggested_answer, detail, status, admin_reply, created_at_ms)
			VALUES (?, ?, ?, ?, ?, ?, 'open', '', ?)
		`, courseID, qid, user.ID, category, suggestedAnswer, detail, nowMs)
		if err != nil {
			return err
		}
		id, err = res.LastInsertId()
		return err
	})
	if err != nil {
		return nil, err
	}

	// Refresh snapshot immediately so openCounts and disputed flags stay live.
	_ = s.RefreshCourse(ctx, courseID)
	if s.distCache != nil {
		_ = s.distCache.PublishEvent(ctx, "patches:"+courseID)
	}

	return &ReportDTO{
		ID:              id,
		CourseID:        courseID,
		QuestionID:      qid,
		UserID:          user.ID,
		Username:        user.Username,
		DisplayName:     user.DisplayName,
		Category:        category,
		SuggestedAnswer: suggestedAnswer,
		Detail:          detail,
		Status:          "open",
		IsMine:          true,
		CreatedAt:       nowMs,
	}, nil
}

// ListQuestionErrata returns open and recently-patched errata reports for a question
// with community agree/disagree counts and viewer vote state.
func (s *Service) ListQuestionErrata(ctx context.Context, qid string, viewer *auth.UserDTO) ([]ReportDTO, bool, error) {
	qid = strings.TrimSpace(qid)
	var viewerID int64
	if viewer != nil {
		viewerID = viewer.ID
	}

	var hasPatchInt int
	_ = s.store.ReadDB.QueryRowContext(ctx, `SELECT 1 FROM question_patches WHERE question_id = ? LIMIT 1`, qid).Scan(&hasPatchInt)

	rows, err := s.store.ReadDB.QueryContext(ctx, `
		SELECT r.id, r.course_id, r.question_id, r.user_id, u.username, u.display_name,
		       r.category, r.suggested_answer, r.detail, r.status, r.admin_reply, r.created_at_ms, r.resolved_at_ms,
		       COALESCE(SUM(CASE WHEN v.vote = 'agree' THEN 1 ELSE 0 END), 0) AS agree_cnt,
		       COALESCE(SUM(CASE WHEN v.vote = 'disagree' THEN 1 ELSE 0 END), 0) AS disagree_cnt,
		       COALESCE(SUM(CASE WHEN v.vote = 'agree' THEN v.weight WHEN v.vote = 'disagree' THEN -v.weight ELSE 0 END), 0) AS w_score,
		       COALESCE(mv.vote, '') AS my_vote
		FROM question_reports r
		JOIN users u ON u.id = r.user_id
		LEFT JOIN errata_report_votes v ON v.report_id = r.id
		LEFT JOIN errata_report_votes mv ON mv.report_id = r.id AND mv.user_id = ?
		WHERE r.question_id = ? AND r.status IN ('open', 'resolved_patched')
		GROUP BY r.id, r.course_id, r.question_id, r.user_id, u.username, u.display_name,
		         r.category, r.suggested_answer, r.detail, r.status, r.admin_reply, r.created_at_ms, r.resolved_at_ms, mv.vote
		LIMIT 20
	`, viewerID, qid)
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()

	out := make([]ReportDTO, 0)
	for rows.Next() {
		var r ReportDTO
		var resAt sql.NullInt64
		if err := rows.Scan(
			&r.ID, &r.CourseID, &r.QuestionID, &r.UserID, &r.Username, &r.DisplayName,
			&r.Category, &r.SuggestedAnswer, &r.Detail, &r.Status, &r.AdminReply, &r.CreatedAt, &resAt,
			&r.AgreeCount, &r.DisagreeCount, &r.WeightedScore, &r.MyVote,
		); err != nil {
			return nil, false, err
		}
		if resAt.Valid {
			v := resAt.Int64
			r.ResolvedAt = &v
		}
		r.WeightedScore = round2(r.WeightedScore)
		r.IsMine = viewerID > 0 && r.UserID == viewerID
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, false, err
	}

	sort.Slice(out, func(i, j int) bool {
		iOpen := out[i].Status == "open"
		jOpen := out[j].Status == "open"
		if iOpen != jOpen {
			return iOpen
		}
		if out[i].WeightedScore != out[j].WeightedScore {
			return out[i].WeightedScore > out[j].WeightedScore
		}
		if out[i].AgreeCount != out[j].AgreeCount {
			return out[i].AgreeCount > out[j].AgreeCount
		}
		return out[i].CreatedAt > out[j].CreatedAt
	})
	return out, hasPatchInt != 0, nil
}

// VoteReport casts, changes, or clears a user's agree/disagree vote on an open errata report
// with answer-gating, self-vote guard, rate/flip-flop limits, IP brigading decay, and polarity attenuation.
func (s *Service) VoteReport(ctx context.Context, user auth.UserDTO, reportID int64, vote, ipPrefix string) (*VoteResult, error) {
	vote = strings.TrimSpace(strings.ToLower(vote))
	if vote != "agree" && vote != "disagree" && vote != "none" {
		return nil, ErrInvalidVote
	}

	var courseID, qid, status string
	var ownerID int64
	if err := s.store.ReadDB.QueryRowContext(ctx, `
		SELECT course_id, question_id, user_id, status FROM question_reports WHERE id = ?
	`, reportID).Scan(&courseID, &qid, &ownerID, &status); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrReportNotFound
		}
		return nil, err
	}
	if status != "open" {
		return nil, ErrReportNotOpen
	}
	if ownerID == user.ID {
		return nil, ErrSelfVoteForbidden
	}

	nowMs := time.Now().UnixMilli()
	var meta antiabuse.UserMeta
	if user.Role != "admin" {
		if m, mErr := s.guard.GetUserMeta(ctx, user.ID); mErr == nil {
			meta = m
		}
		if blocked, rem := antiabuse.CheckCooldown(meta, nowMs); blocked {
			return nil, fmt.Errorf("%w（剩余约 %d 秒）", ErrCooldownActive, rem)
		}
		hasAns, err := s.hasAnswered(ctx, user.ID, courseID, qid)
		if err != nil {
			return nil, err
		}
		if !hasAns {
			return nil, ErrAnswerRequired
		}

		uKey := fmt.Sprintf("u:%d", user.ID)
		if !s.allowLimit(ctx, "err_vote_min", uKey, 20, time.Minute, s.voteUserMinRL) {
			return nil, ErrRateLimited
		}
		if !s.allowLimit(ctx, "err_vote_hr", uKey, 120, time.Hour, s.voteUserHourRL) {
			return nil, ErrRateLimited
		}
		if ipPrefix != "" && !s.allowLimit(ctx, "err_vote_ip", "ip:"+ipPrefix, 45, time.Minute, s.voteIPMinRL) {
			return nil, ErrRateLimited
		}
		flipKey := fmt.Sprintf("u:%d:r:%d", user.ID, reportID)
		if !s.allowLimit(ctx, "err_vote_flip", flipKey, 4, 5*time.Minute, s.voteFlipRL) {
			return nil, ErrRateLimited
		}
	}

	isNewOrChanged := false
	err := s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		if vote == "none" {
			_, err := tx.ExecContext(ctx, `DELETE FROM errata_report_votes WHERE report_id = ? AND user_id = ?`, reportID, user.ID)
			return err
		}

		var prevVote string
		err := tx.QueryRowContext(ctx, `SELECT vote FROM errata_report_votes WHERE report_id = ? AND user_id = ?`, reportID, user.ID).Scan(&prevVote)
		if errors.Is(err, sql.ErrNoRows) || prevVote != vote {
			isNewOrChanged = true
		} else if err != nil {
			return err
		}

		totalAnswered := s.guard.CountUserAnswered(ctx, user.ID)
		weight := antiabuse.ComputeTrustWeight(user.Role, user.TrustLevel, user.CreatedAt, totalAnswered, meta.AbuseStrikes, nowMs)
		if user.Role != "admin" {
			if ipPrefix != "" {
				var sameIP int
				_ = tx.QueryRowContext(ctx, `
					SELECT COUNT(*) FROM errata_report_votes
					WHERE report_id = ? AND ip_prefix = ? AND user_id != ?
				`, reportID, ipPrefix, user.ID).Scan(&sameIP)
				weight = antiabuse.ApplyIPBrigadeDiscount(weight, sameIP)
			}
			weight = antiabuse.ApplyPolarityAttenuation(weight, meta.VoteHistory)
		}

		var q string
		if s.store.IsMySQL() {
			q = `INSERT INTO errata_report_votes (report_id, user_id, ip_prefix, vote, weight, created_at_ms, updated_at_ms)
				VALUES (?, ?, ?, ?, ?, ?, ?)
				ON DUPLICATE KEY UPDATE
					ip_prefix = VALUES(ip_prefix),
					vote = VALUES(vote),
					weight = VALUES(weight),
					updated_at_ms = VALUES(updated_at_ms)`
		} else {
			q = `INSERT INTO errata_report_votes (report_id, user_id, ip_prefix, vote, weight, created_at_ms, updated_at_ms)
				VALUES (?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(report_id, user_id) DO UPDATE SET
					ip_prefix = excluded.ip_prefix,
					vote = excluded.vote,
					weight = excluded.weight,
					updated_at_ms = excluded.updated_at_ms`
		}
		_, err = tx.ExecContext(ctx, q, reportID, user.ID, ipPrefix, vote, weight, nowMs, nowMs)
		return err
	})
	if err != nil {
		return nil, err
	}

	if isNewOrChanged && vote != "none" && user.Role != "admin" {
		ch := byte('A')
		if vote == "disagree" {
			ch = 'D'
		}
		_ = s.guard.AppendVoteHistory(ctx, user.ID, ch)
	}

	var agreeCnt, disagreeCnt int
	var wScore float64
	if err := s.store.ReadDB.QueryRowContext(ctx, `
		SELECT COALESCE(SUM(CASE WHEN vote = 'agree' THEN 1 ELSE 0 END), 0),
		       COALESCE(SUM(CASE WHEN vote = 'disagree' THEN 1 ELSE 0 END), 0),
		       COALESCE(SUM(CASE WHEN vote = 'agree' THEN weight WHEN vote = 'disagree' THEN -weight ELSE 0 END), 0)
		FROM errata_report_votes
		WHERE report_id = ?
	`, reportID).Scan(&agreeCnt, &disagreeCnt, &wScore); err != nil {
		return nil, err
	}

	_ = s.RefreshCourse(ctx, courseID)
	if s.distCache != nil {
		_ = s.distCache.PublishEvent(ctx, "patches:"+courseID)
	}

	return &VoteResult{
		ReportID:      reportID,
		Vote:          vote,
		AgreeCount:    agreeCnt,
		DisagreeCount: disagreeCnt,
		WeightedScore: round2(wScore),
	}, nil
}

// ListMyReports returns reports submitted by userID along with peer agree/disagree counts.
func (s *Service) ListMyReports(ctx context.Context, userID int64) ([]ReportDTO, error) {
	rows, err := s.store.ReadDB.QueryContext(ctx, `
		SELECT r.id, r.course_id, r.question_id, r.user_id, r.category, r.suggested_answer, r.detail, r.status, r.admin_reply, r.created_at_ms, r.resolved_at_ms,
		       COALESCE(SUM(CASE WHEN v.vote = 'agree' THEN 1 ELSE 0 END), 0) AS agree_cnt,
		       COALESCE(SUM(CASE WHEN v.vote = 'disagree' THEN 1 ELSE 0 END), 0) AS disagree_cnt,
		       COALESCE(SUM(CASE WHEN v.vote = 'agree' THEN v.weight WHEN v.vote = 'disagree' THEN -v.weight ELSE 0 END), 0) AS w_score
		FROM question_reports r
		LEFT JOIN errata_report_votes v ON v.report_id = r.id
		WHERE r.user_id = ?
		GROUP BY r.id, r.course_id, r.question_id, r.user_id, r.category, r.suggested_answer, r.detail, r.status, r.admin_reply, r.created_at_ms, r.resolved_at_ms
		ORDER BY r.created_at_ms DESC
		LIMIT 100
	`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]ReportDTO, 0)
	for rows.Next() {
		var r ReportDTO
		var resAt sql.NullInt64
		if err := rows.Scan(
			&r.ID, &r.CourseID, &r.QuestionID, &r.UserID, &r.Category, &r.SuggestedAnswer, &r.Detail, &r.Status, &r.AdminReply, &r.CreatedAt, &resAt,
			&r.AgreeCount, &r.DisagreeCount, &r.WeightedScore,
		); err != nil {
			return nil, err
		}
		if resAt.Valid {
			v := resAt.Int64
			r.ResolvedAt = &v
		}
		r.WeightedScore = round2(r.WeightedScore)
		out = append(out, r)
	}
	return out, rows.Err()
}

// AdminListReportGroups aggregates reports by (course_id, question_id), sorted by openCount DESC.
func (s *Service) AdminListReportGroups(ctx context.Context, statusFilter, courseFilter string) ([]AdminReportGroup, error) {
	clauses := []string{"1=1"}
	args := []any{}
	switch statusFilter {
	case "open", "resolved_patched", "rejected", "duplicate":
		clauses = append(clauses, "r.status = ?")
		args = append(args, statusFilter)
	case "", "all":
	default:
		clauses = append(clauses, "r.status = 'open'")
	}
	if courseFilter != "" {
		clauses = append(clauses, "r.course_id = ?")
		args = append(args, strings.ToLower(strings.TrimSpace(courseFilter)))
	}

	rows, err := s.store.ReadDB.QueryContext(ctx, `
		SELECT r.id, r.course_id, r.question_id, r.user_id, u.username, u.display_name,
		       r.category, r.suggested_answer, r.detail, r.status, r.admin_reply, r.created_at_ms, r.resolved_at_ms,
		       COALESCE(SUM(CASE WHEN v.vote = 'agree' THEN 1 ELSE 0 END), 0) AS agree_cnt,
		       COALESCE(SUM(CASE WHEN v.vote = 'disagree' THEN 1 ELSE 0 END), 0) AS disagree_cnt,
		       COALESCE(SUM(CASE WHEN v.vote = 'agree' THEN v.weight WHEN v.vote = 'disagree' THEN -v.weight ELSE 0 END), 0) AS w_score
		FROM question_reports r
		JOIN users u ON u.id = r.user_id
		LEFT JOIN errata_report_votes v ON v.report_id = r.id
		WHERE `+strings.Join(clauses, " AND ")+`
		GROUP BY r.id, r.course_id, r.question_id, r.user_id, u.username, u.display_name,
		         r.category, r.suggested_answer, r.detail, r.status, r.admin_reply, r.created_at_ms, r.resolved_at_ms
		ORDER BY r.created_at_ms DESC
		LIMIT 500
	`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	groupMap := make(map[string]*AdminReportGroup)
	ansVotes := make(map[string]map[string]int)

	for rows.Next() {
		var r ReportDTO
		var resAt sql.NullInt64
		if err := rows.Scan(&r.ID, &r.CourseID, &r.QuestionID, &r.UserID, &r.Username, &r.DisplayName,
			&r.Category, &r.SuggestedAnswer, &r.Detail, &r.Status, &r.AdminReply, &r.CreatedAt, &resAt,
			&r.AgreeCount, &r.DisagreeCount, &r.WeightedScore); err != nil {
			return nil, err
		}
		r.WeightedScore = round2(r.WeightedScore)
		if resAt.Valid {
			v := resAt.Int64
			r.ResolvedAt = &v
		}
		k := r.CourseID + "\x00" + r.QuestionID
		g, ok := groupMap[k]
		if !ok {
			g = &AdminReportGroup{
				CourseID:   r.CourseID,
				QuestionID: r.QuestionID,
				Reports:    make([]ReportDTO, 0),
			}
			groupMap[k] = g
		}
		g.Reports = append(g.Reports, r)
		g.TotalCount++
		if r.Status == "open" {
			g.OpenCount++
			g.NetWeightedScore = round2(g.NetWeightedScore + r.WeightedScore)
		}
		if r.CreatedAt > g.LatestAt {
			g.LatestAt = r.CreatedAt
		}
		if r.SuggestedAnswer != "" {
			if ansVotes[k] == nil {
				ansVotes[k] = make(map[string]int)
			}
			ansVotes[k][r.SuggestedAnswer]++
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	// Attach any existing active patch for those questions.
	activePatches := make(map[string]QuestionPatchFields)
	pRows, err := s.store.ReadDB.QueryContext(ctx, `SELECT question_id, patch_json FROM question_patches`)
	if err == nil {
		defer pRows.Close()
		for pRows.Next() {
			var qid, pJSON string
			if err := pRows.Scan(&qid, &pJSON); err == nil {
				var f QuestionPatchFields
				if json.Unmarshal([]byte(pJSON), &f) == nil {
					activePatches[qid] = f
				}
			}
		}
	}

	groups := make([]AdminReportGroup, 0, len(groupMap))
	for k, g := range groupMap {
		bestAns := ""
		bestCnt := 0
		for ans, cnt := range ansVotes[k] {
			if cnt > bestCnt {
				bestCnt = cnt
				bestAns = ans
			}
		}
		g.ConsensusAnswer = bestAns
		if ap, ok := activePatches[g.QuestionID]; ok {
			cp := ap
			g.ActivePatch = &cp
		}
		groups = append(groups, *g)
	}
	sort.Slice(groups, func(i, j int) bool {
		iOpen := groups[i].OpenCount > 0
		jOpen := groups[j].OpenCount > 0
		if iOpen != jOpen {
			return iOpen
		}
		if groups[i].NetWeightedScore != groups[j].NetWeightedScore {
			return groups[i].NetWeightedScore > groups[j].NetWeightedScore
		}
		if groups[i].OpenCount != groups[j].OpenCount {
			return groups[i].OpenCount > groups[j].OpenCount
		}
		return groups[i].LatestAt > groups[j].LatestAt
	})
	return groups, nil
}

// UpsertPatch writes/replaces a question patch, optionally resolves all open reports for that question,
// and atomically refreshes the pre-compressed course snapshot.
func (s *Service) UpsertPatch(ctx context.Context, adminID int64, courseID, qid string, fields QuestionPatchFields, sourceReportID *int64, resolveOpenReports bool, adminReply string) (int64, error) {
	courseID = strings.TrimSpace(strings.ToLower(courseID))
	qid = strings.TrimSpace(qid)
	if courseID == "" && strings.Contains(qid, ":") {
		courseID = strings.ToLower(strings.SplitN(qid, ":", 2)[0])
	}
	if courseID == "" || qid == "" {
		return 0, errors.New("缺少科目或题目 ID")
	}
	patchBytes, err := json.Marshal(fields)
	if err != nil {
		return 0, err
	}
	nowMs := time.Now().UnixMilli()
	var srcArg any
	if sourceReportID != nil && *sourceReportID > 0 {
		srcArg = *sourceReportID
	}

	var newVer int64
	err = s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		// Replace row to advance autoincrement patch_version cleanly on every update.
		_, _ = tx.ExecContext(ctx, `DELETE FROM question_patches WHERE question_id = ?`, qid)
		res, err := tx.ExecContext(ctx, `
			INSERT INTO question_patches (course_id, question_id, patch_json, approved_by, source_report_id, updated_at_ms)
			VALUES (?, ?, ?, ?, ?, ?)
		`, courseID, qid, string(patchBytes), adminID, srcArg, nowMs)
		if err != nil {
			return err
		}
		newVer, err = res.LastInsertId()
		if err != nil {
			return err
		}
		if resolveOpenReports {
			reply := strings.TrimSpace(adminReply)
			if reply == "" {
				reply = "已采纳并全网热更新修复"
			}
			_, err = tx.ExecContext(ctx, `
				UPDATE question_reports
				SET status = 'resolved_patched', admin_reply = ?, resolved_at_ms = ?
				WHERE course_id = ? AND question_id = ? AND status = 'open'
			`, reply, nowMs, courseID, qid)
			if err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return 0, err
	}
	if err := s.RefreshCourse(ctx, courseID); err != nil {
		return newVer, err
	}
	if s.distCache != nil {
		_ = s.distCache.PublishEvent(ctx, "patches:"+courseID)
	}
	return newVer, nil
}

// ResolveReport resolves a report, optionally publishing a live hot-patch in the same flow.
func (s *Service) ResolveReport(ctx context.Context, adminID, reportID int64, status, adminReply string, applyPatch bool, patch *QuestionPatchFields) (int64, error) {
	switch status {
	case "resolved_patched", "rejected", "duplicate":
	default:
		return 0, errors.New("无效的工单状态")
	}
	var courseID, qid string
	err := s.store.ReadDB.QueryRowContext(ctx, `SELECT course_id, question_id FROM question_reports WHERE id = ?`, reportID).Scan(&courseID, &qid)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrReportNotFound
	}
	if err != nil {
		return 0, err
	}

	if applyPatch && patch != nil {
		rid := reportID
		return s.UpsertPatch(ctx, adminID, courseID, qid, *patch, &rid, true, adminReply)
	}

	nowMs := time.Now().UnixMilli()
	err = s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			UPDATE question_reports
			SET status = ?, admin_reply = ?, resolved_at_ms = ?
			WHERE id = ?
		`, status, strings.TrimSpace(adminReply), nowMs, reportID)
		return err
	})
	if err != nil {
		return 0, err
	}
	_ = s.RefreshCourse(ctx, courseID)
	if s.distCache != nil {
		_ = s.distCache.PublishEvent(ctx, "patches:"+courseID)
	}
	return 0, nil
}

// ListPatches returns active hot-patches (optionally filtered by course).
func (s *Service) ListPatches(ctx context.Context, courseFilter string) ([]AdminPatchDTO, error) {
	var rows *sql.Rows
	var err error
	if courseFilter != "" {
		rows, err = s.store.ReadDB.QueryContext(ctx, `
			SELECT patch_version, course_id, question_id, patch_json, approved_by, source_report_id, updated_at_ms
			FROM question_patches WHERE course_id = ? ORDER BY patch_version DESC
		`, strings.ToLower(strings.TrimSpace(courseFilter)))
	} else {
		rows, err = s.store.ReadDB.QueryContext(ctx, `
			SELECT patch_version, course_id, question_id, patch_json, approved_by, source_report_id, updated_at_ms
			FROM question_patches ORDER BY patch_version DESC
		`)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]AdminPatchDTO, 0)
	for rows.Next() {
		var dto AdminPatchDTO
		var pJSON string
		var appBy, srcID sql.NullInt64
		if err := rows.Scan(&dto.PatchVersion, &dto.CourseID, &dto.QuestionID, &pJSON, &appBy, &srcID, &dto.UpdatedAt); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(pJSON), &dto.Fields)
		if appBy.Valid {
			v := appBy.Int64
			dto.ApprovedBy = &v
		}
		if srcID.Valid {
			v := srcID.Int64
			dto.SourceReportID = &v
		}
		out = append(out, dto)
	}
	return out, rows.Err()
}

// DeletePatch revokes a live hot-patch by question_id and atomically refreshes the course snapshot.
func (s *Service) DeletePatch(ctx context.Context, qid string) error {
	var courseID string
	err := s.store.ReadDB.QueryRowContext(ctx, `SELECT course_id FROM question_patches WHERE question_id = ?`, qid).Scan(&courseID)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrPatchNotFound
	}
	if err != nil {
		return err
	}
	if _, err := s.store.WriteDB.ExecContext(ctx, `DELETE FROM question_patches WHERE question_id = ?`, qid); err != nil {
		return err
	}
	if err := s.RefreshCourse(ctx, courseID); err != nil {
		return err
	}
	if s.distCache != nil {
		_ = s.distCache.PublishEvent(ctx, "patches:"+courseID)
	}
	return nil
}

// PrunePatchesUpTo deletes hot-patches with patch_version <= maxPatchVersion (optionally scoped to one course),
// refreshes in-memory snapshots, and broadcasts a Redis invalidation event.
// Using an explicit upper bound ensures newly published patches created during a release window are preserved.
func (s *Service) PrunePatchesUpTo(ctx context.Context, maxPatchVersion int64, courseFilter string) (int64, error) {
	if maxPatchVersion <= 0 {
		return 0, errors.New("maxPatchVersion 必须为正整数")
	}
	courseFilter = strings.ToLower(strings.TrimSpace(courseFilter))
	if courseFilter != "" && !knownCourses[courseFilter] {
		return 0, ErrUnknownCourse
	}

	var res sql.Result
	var err error
	if courseFilter != "" {
		res, err = s.store.WriteDB.ExecContext(ctx,
			`DELETE FROM question_patches WHERE patch_version <= ? AND course_id = ?`,
			maxPatchVersion, courseFilter,
		)
	} else {
		res, err = s.store.WriteDB.ExecContext(ctx,
			`DELETE FROM question_patches WHERE patch_version <= ?`,
			maxPatchVersion,
		)
	}
	if err != nil {
		return 0, err
	}
	deleted, _ := res.RowsAffected()

	if courseFilter != "" {
		if err := s.RefreshCourse(ctx, courseFilter); err != nil {
			return deleted, err
		}
		if s.distCache != nil {
			_ = s.distCache.PublishEvent(ctx, "patches:"+courseFilter)
		}
	} else {
		if err := s.RefreshAll(ctx); err != nil {
			return deleted, err
		}
		if s.distCache != nil {
			_ = s.distCache.PublishEvent(ctx, "patches:")
		}
	}
	return deleted, nil
}
