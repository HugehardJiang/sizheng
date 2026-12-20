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
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/andybalholm/brotli"

	"sizheng/internal/cache"
	"sizheng/internal/httpx"
	"sizheng/internal/store"
)

const DisputedThreshold = 3

var (
	ErrInvalidCategory = errors.New("错误类型无效")
	ErrInvalidDetail   = errors.New("请填写具体的纠错说明（4-1000 字）")
	ErrReportNotFound  = errors.New("纠错工单不存在")
	ErrPatchNotFound   = errors.New("补丁不存在")
	ErrRateLimited     = errors.New("提交反馈过于频繁，请稍后再试")
	ErrUnknownCourse   = errors.New("未知科目")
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
	ID              int64  `json:"id"`
	CourseID        string `json:"courseId"`
	QuestionID      string `json:"questionId"`
	UserID          int64  `json:"userId"`
	Username        string `json:"username,omitempty"`
	DisplayName     string `json:"displayName,omitempty"`
	Category        string `json:"category"`
	SuggestedAnswer string `json:"suggestedAnswer,omitempty"`
	Detail          string `json:"detail"`
	Status          string `json:"status"`
	AdminReply      string `json:"adminReply,omitempty"`
	CreatedAt       int64  `json:"createdAt"`
	ResolvedAt      *int64 `json:"resolvedAt,omitempty"`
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
	CourseID        string               `json:"courseId"`
	QuestionID      string               `json:"questionId"`
	OpenCount       int                  `json:"openCount"`
	TotalCount      int                  `json:"totalCount"`
	LatestAt        int64                `json:"latestAt"`
	ConsensusAnswer string               `json:"consensusAnswer,omitempty"`
	Reports         []ReportDTO          `json:"reports"`
	ActivePatch     *QuestionPatchFields `json:"activePatch,omitempty"`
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

// Service manages errata reports, disputed-question aggregation, and lock-free hot-patch snapshots.
type Service struct {
	store     *store.Store
	distCache *cache.Cache
	reportRL  *httpx.SlidingWindowLimiter

	mu    sync.RWMutex
	slots map[string]*courseSlot
}

// SetCache attaches an optional distributed Redis/Memory Cache for rate limits and Pub/Sub broadcasts.
func (s *Service) SetCache(c *cache.Cache) {
	s.distCache = c
}

// NewService constructs an errata Service and pre-builds snapshots for known courses.
func NewService(ctx context.Context, st *store.Store, initialCourses []string) (*Service, error) {
	svc := &Service{
		store:    st,
		reportRL: httpx.NewSlidingWindowLimiter(20, time.Hour, 65536),
		slots:    make(map[string]*courseSlot),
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

	// Aggregate open reports by question_id to find disputed questions (>= 3 distinct reporters).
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

	// Exact distinct reporter count per question (across all categories).
	qRows, err := s.store.ReadDB.QueryContext(ctx, `
		SELECT question_id, COUNT(DISTINCT user_id) AS distinct_users
		FROM question_reports
		WHERE course_id = ? AND status = 'open'
		GROUP BY question_id
		HAVING COUNT(DISTINCT user_id) >= ?
	`, courseID, DisputedThreshold)
	if err != nil {
		return err
	}
	defer qRows.Close()
	for qRows.Next() {
		var qid string
		var cnt int
		if err := qRows.Scan(&qid, &cnt); err != nil {
			return err
		}
		disputed[qid] = DisputedInfo{
			ReportCount: cnt,
			TopCategory: catTop[qid].topCat,
		}
	}
	if err := qRows.Err(); err != nil {
		return err
	}

	payloadObj := map[string]any{
		"ok":          true,
		"courseId":    courseID,
		"version":     maxVer,
		"generatedAt": time.Now().UnixMilli(),
		"patches":     patches,
		"disputed":    disputed,
	}
	raw, err := json.Marshal(payloadObj)
	if err != nil {
		return err
	}

	// Hash content without generatedAt for stable ETag across identical refreshes!
	etagInput, _ := json.Marshal(map[string]any{
		"version":  maxVer,
		"patches":  patches,
		"disputed": disputed,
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
func (s *Service) SubmitReport(ctx context.Context, userID int64, courseID, qid, category, suggestedAnswer, detail string) (*ReportDTO, error) {
	courseID = strings.TrimSpace(strings.ToLower(courseID))
	qid = strings.TrimSpace(qid)
	category = strings.TrimSpace(strings.ToLower(category))
	suggestedAnswer = strings.TrimSpace(strings.ToUpper(suggestedAnswer))
	detail = strings.TrimSpace(detail)

	if courseID == "" && strings.Contains(qid, ":") {
		courseID = strings.ToLower(strings.SplitN(qid, ":", 2)[0])
	}
	if courseID == "" || qid == "" {
		return nil, errors.New("缺少科目或题目 ID")
	}
	if !validCategories[category] {
		return nil, ErrInvalidCategory
	}
	if len([]rune(detail)) < 4 || len([]rune(detail)) > 1000 {
		return nil, ErrInvalidDetail
	}
	if len(suggestedAnswer) > 32 {
		suggestedAnswer = suggestedAnswer[:32]
	}

	rlKey := "uid:" + strconv.FormatInt(userID, 10)
	if s.distCache != nil {
		if ok, _ := s.distCache.AllowRateLimit(ctx, "errata_report", rlKey, 20, time.Hour); !ok {
			return nil, ErrRateLimited
		}
	} else if ok, _, _ := s.reportRL.Allow(rlKey); !ok {
		return nil, ErrRateLimited
	}

	nowMs := time.Now().UnixMilli()
	var id int64
	err := s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `
			INSERT INTO question_reports (course_id, question_id, user_id, category, suggested_answer, detail, status, admin_reply, created_at_ms)
			VALUES (?, ?, ?, ?, ?, ?, 'open', '', ?)
		`, courseID, qid, userID, category, suggestedAnswer, detail, nowMs)
		if err != nil {
			return err
		}
		id, err = res.LastInsertId()
		return err
	})
	if err != nil {
		return nil, err
	}

	// Check if disputed threshold was crossed and refresh snapshot immediately.
	var distinctReporters int
	_ = s.store.ReadDB.QueryRowContext(ctx, `
		SELECT COUNT(DISTINCT user_id) FROM question_reports
		WHERE course_id = ? AND question_id = ? AND status = 'open'
	`, courseID, qid).Scan(&distinctReporters)
	if distinctReporters >= DisputedThreshold {
		_ = s.RefreshCourse(ctx, courseID)
		if s.distCache != nil {
			_ = s.distCache.PublishEvent(ctx, "patches:"+courseID)
		}
	}

	return &ReportDTO{
		ID:              id,
		CourseID:        courseID,
		QuestionID:      qid,
		UserID:          userID,
		Category:        category,
		SuggestedAnswer: suggestedAnswer,
		Detail:          detail,
		Status:          "open",
		CreatedAt:       nowMs,
	}, nil
}

// ListMyReports returns reports submitted by userID.
func (s *Service) ListMyReports(ctx context.Context, userID int64) ([]ReportDTO, error) {
	rows, err := s.store.ReadDB.QueryContext(ctx, `
		SELECT id, course_id, question_id, user_id, category, suggested_answer, detail, status, admin_reply, created_at_ms, resolved_at_ms
		FROM question_reports
		WHERE user_id = ?
		ORDER BY created_at_ms DESC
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
		if err := rows.Scan(&r.ID, &r.CourseID, &r.QuestionID, &r.UserID, &r.Category, &r.SuggestedAnswer, &r.Detail, &r.Status, &r.AdminReply, &r.CreatedAt, &resAt); err != nil {
			return nil, err
		}
		if resAt.Valid {
			v := resAt.Int64
			r.ResolvedAt = &v
		}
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
		       r.category, r.suggested_answer, r.detail, r.status, r.admin_reply, r.created_at_ms, r.resolved_at_ms
		FROM question_reports r
		JOIN users u ON u.id = r.user_id
		WHERE `+strings.Join(clauses, " AND ")+`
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
			&r.Category, &r.SuggestedAnswer, &r.Detail, &r.Status, &r.AdminReply, &r.CreatedAt, &resAt); err != nil {
			return nil, err
		}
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
