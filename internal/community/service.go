package community

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"sizheng/internal/antiabuse"
	"sizheng/internal/auth"
	"sizheng/internal/cache"
	"sizheng/internal/httpx"
	"sizheng/internal/store"
)

// AnswerChecker checks whether a user has answered a question (backed by Zstd sync snapshots).
type AnswerChecker interface {
	HasAnswered(ctx context.Context, userID int64, courseID, questionID string) (bool, error)
}

var (
	ErrAnswerRequired      = errors.New("请先作答本题后再发表讨论")
	ErrInvalidTag          = errors.New("请选择有效的讨论标签")
	ErrInvalidContent      = errors.New("评论长度需在 2-400 字之间")
	ErrContentBlocked      = errors.New("评论包含违规或敏感内容")
	ErrLowQualityContent   = errors.New("内容包含过多无意义重复或符号")
	ErrDuplicateContent    = errors.New("请勿在短时间内重复发送相同内容")
	ErrPledgeRequired      = errors.New("首次发表评论前，请先阅读并承诺共同维护良好讨论环境")
	ErrCooldownActive      = errors.New("触发防滥用保护，请稍后再试")
	ErrCommentNotFound     = errors.New("评论不存在")
	ErrCommentForbidden    = errors.New("无权操作该评论")
	ErrRateLimited         = errors.New("操作过于频繁，请稍后再试")
	ErrUnknownCourse       = errors.New("未知科目")
	ErrInvalidReportReason = errors.New("请选择有效的举报原因")
	ErrSelfReportForbidden = errors.New("不能举报自己的评论")
	ErrAlreadyReported     = errors.New("你已经举报过这条评论")
)

var validReportReasons = map[string]bool{
	"spam_ad":        true,
	"abuse_flame":    true,
	"political_risk": true,
	"off_topic":      true,
	"misleading":     true,
}

var knownCourses = map[string]bool{
	"mayuan":  true,
	"xigai":   true,
	"shigang": true,
	"maogai":  true,
	"sixiu":   true,
}

// IsKnownCourse checks whether courseID is a valid supported course identifier.
func IsKnownCourse(courseID string) bool {
	return knownCourses[strings.TrimSpace(strings.ToLower(courseID))]
}

// CommentDTO is the API representation of a question comment.
type CommentDTO struct {
	ID              int64    `json:"id"`
	CourseID        string   `json:"courseId"`
	QuestionID      string   `json:"questionId"`
	UserID          int64    `json:"userId"`
	Username        string   `json:"username"`
	DisplayName     string   `json:"displayName"`
	Role            string   `json:"role"`
	ParentID        *int64   `json:"parentId"`
	Tag             string   `json:"tag"`
	Content         string   `json:"content"`
	Status          string   `json:"status"`
	LikeCount       int      `json:"likeCount"`
	LikedByMe       bool     `json:"likedByMe"`
	ReportedByMe    bool     `json:"reportedByMe,omitempty"`
	ReportCount     int      `json:"reportCount,omitempty"`
	TopReportReason string   `json:"topReportReason,omitempty"`
	ReportReasons   []string `json:"reportReasons,omitempty"`
	IsMine          bool     `json:"isMine"`
	CreatedAt       int64    `json:"createdAt"`
}

// CreateCommentOptions carries full anti-abuse context for comment creation.
type CreateCommentOptions struct {
	CourseID        string
	QuestionID      string
	Tag             string
	Content         string
	ParentID        *int64
	IPPrefix        string
	PledgeAccepted  bool
	SkipPledgeCheck bool
}

type countCacheEntry struct {
	payload []byte
	etag    string
}

// Service manages question-scoped comments, likes, reports, anti-abuse guards, and count caching.
type Service struct {
	store           *store.Store
	distCache       *cache.Cache
	guard           *antiabuse.Guard
	ipEx            *httpx.IPExtractor
	answerChecker   AnswerChecker
	filter          *ContentFilter
	minRL           *httpx.SlidingWindowLimiter
	dayRL           *httpx.SlidingWindowLimiter
	ipMinRL         *httpx.SlidingWindowLimiter
	ipDayRL         *httpx.SlidingWindowLimiter
	likeUserRL      *httpx.SlidingWindowLimiter
	likeIPRL        *httpx.SlidingWindowLimiter
	reportUser10mRL *httpx.SlidingWindowLimiter
	reportUserDayRL *httpx.SlidingWindowLimiter
	reportIP10mRL   *httpx.SlidingWindowLimiter

	mu         sync.RWMutex
	countCache map[string]*countCacheEntry
}

// SetCache attaches an optional distributed Redis/Memory Cache for rate limits and Pub/Sub invalidation.
func (s *Service) SetCache(c *cache.Cache) {
	s.distCache = c
	if s.guard != nil {
		s.guard.SetCache(c)
	}
}

// SetIPExtractor attaches an IPExtractor for per-IP rate limiting and brigading detection.
func (s *Service) SetIPExtractor(ipEx *httpx.IPExtractor) {
	s.ipEx = ipEx
}

// SetAnswerChecker attaches the Zstd-snapshot-backed AnswerChecker for answer-gated posting.
func (s *Service) SetAnswerChecker(ac AnswerChecker) {
	s.answerChecker = ac
}

// NewService constructs a community Service with default Aho-Corasick filter and rate limiters.
func NewService(st *store.Store, filter *ContentFilter) *Service {
	if filter == nil {
		filter = NewDefaultFilter()
	}
	return &Service{
		store:           st,
		guard:           antiabuse.NewGuard(st),
		filter:          filter,
		minRL:           httpx.NewSlidingWindowLimiter(3, time.Minute, 65536),
		dayRL:           httpx.NewSlidingWindowLimiter(30, 24*time.Hour, 65536),
		ipMinRL:         httpx.NewSlidingWindowLimiter(8, time.Minute, 65536),
		ipDayRL:         httpx.NewSlidingWindowLimiter(80, 24*time.Hour, 65536),
		likeUserRL:      httpx.NewSlidingWindowLimiter(30, time.Minute, 65536),
		likeIPRL:        httpx.NewSlidingWindowLimiter(60, time.Minute, 65536),
		reportUser10mRL: httpx.NewSlidingWindowLimiter(6, 10*time.Minute, 65536),
		reportUserDayRL: httpx.NewSlidingWindowLimiter(20, 24*time.Hour, 65536),
		reportIP10mRL:   httpx.NewSlidingWindowLimiter(15, 10*time.Minute, 65536),
		countCache:      make(map[string]*countCacheEntry),
	}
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

// GetPledgeStatus reports whether userID has accepted the community discussion pledge.
func (s *Service) GetPledgeStatus(ctx context.Context, userID int64) (bool, int64, error) {
	meta, err := s.guard.GetUserMeta(ctx, userID)
	if err != nil {
		return false, 0, err
	}
	return meta.PledgeAcceptedAt > 0, meta.PledgeAcceptedAt, nil
}

// AcceptPledge persists userID's acceptance of the community discussion pledge.
func (s *Service) AcceptPledge(ctx context.Context, userID int64) (int64, error) {
	return s.guard.AcceptPledge(ctx, userID)
}

func normalizeTag(raw string) (string, bool) {
	switch strings.TrimSpace(strings.ToLower(raw)) {
	case "mnemonic":
		return "mnemonic", true
	case "distinction", "confusion":
		return "distinction", true
	case "source":
		return "source", true
	case "trap":
		return "trap", true
	default:
		return "", false
	}
}

func inferCourseID(courseID, qid string) string {
	courseID = strings.TrimSpace(strings.ToLower(courseID))
	if courseID != "" {
		return courseID
	}
	if idx := strings.IndexByte(qid, ':'); idx > 0 {
		return strings.ToLower(qid[:idx])
	}
	return "unknown"
}

// InvalidateCourseCounts clears the cached per-course comment counts snapshot.
func (s *Service) InvalidateCourseCounts(courseID string) {
	s.mu.Lock()
	if courseID == "" {
		s.countCache = make(map[string]*countCacheEntry)
	} else {
		delete(s.countCache, courseID)
	}
	s.mu.Unlock()
}

// GetCourseCounts returns pre-encoded JSON + ETag for approved comment counts in courseID.
func (s *Service) GetCourseCounts(ctx context.Context, courseID string) ([]byte, string, error) {
	courseID = strings.TrimSpace(strings.ToLower(courseID))
	if !IsKnownCourse(courseID) {
		return nil, "", ErrUnknownCourse
	}
	s.mu.RLock()
	if entry, ok := s.countCache[courseID]; ok {
		s.mu.RUnlock()
		return entry.payload, entry.etag, nil
	}
	s.mu.RUnlock()

	rows, err := s.store.ReadDB.QueryContext(ctx, `
		SELECT question_id, COUNT(*)
		FROM question_comments
		WHERE course_id = ? AND status = 'approved'
		GROUP BY question_id
	`, courseID)
	if err != nil {
		return nil, "", err
	}
	defer rows.Close()

	counts := make(map[string]int)
	for rows.Next() {
		var qid string
		var cnt int
		if err := rows.Scan(&qid, &cnt); err != nil {
			return nil, "", err
		}
		counts[qid] = cnt
	}
	if err := rows.Err(); err != nil {
		return nil, "", err
	}

	payload, err := json.Marshal(map[string]any{
		"ok":       true,
		"courseId": courseID,
		"counts":   counts,
	})
	if err != nil {
		return nil, "", err
	}
	sum := sha256.Sum256(payload)
	etag := `"` + hex.EncodeToString(sum[:8]) + `"`

	s.mu.Lock()
	s.countCache[courseID] = &countCacheEntry{payload: payload, etag: etag}
	s.mu.Unlock()
	return payload, etag, nil
}

// ListQuestionComments returns visible comments for a question with shadow-pending isolation.
func (s *Service) ListQuestionComments(ctx context.Context, qid, sortBy string, limit, offset int, viewer *auth.UserDTO) ([]CommentDTO, int, error) {
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	if offset < 0 {
		offset = 0
	}
	orderClause := "c.like_count DESC, c.created_at_ms ASC"
	if sortBy == "new" {
		orderClause = "c.created_at_ms DESC"
	}

	var viewerID int64
	isAdmin := false
	if viewer != nil {
		viewerID = viewer.ID
		isAdmin = viewer.Role == "admin"
	}

	var whereVis string
	var countArgs []any
	var queryArgs []any
	if isAdmin {
		whereVis = "c.question_id = ? AND c.status IN ('approved', 'pending')"
		countArgs = []any{qid}
		queryArgs = []any{viewerID, viewerID, qid, limit, offset}
	} else if viewerID > 0 {
		// Shadow-pending visibility: public approved + author's own pending ONLY!
		whereVis = "c.question_id = ? AND (c.status = 'approved' OR (c.status = 'pending' AND c.user_id = ?))"
		countArgs = []any{qid, viewerID}
		queryArgs = []any{viewerID, viewerID, qid, viewerID, limit, offset}
	} else {
		whereVis = "c.question_id = ? AND c.status = 'approved'"
		countArgs = []any{qid}
		queryArgs = []any{0, 0, qid, limit, offset}
	}

	var total int
	if err := s.store.ReadDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM question_comments c WHERE `+whereVis, countArgs...).Scan(&total); err != nil {
		return nil, 0, err
	}

	q := fmt.Sprintf(`
		SELECT c.id, c.course_id, c.question_id, c.user_id, u.username, u.display_name, u.role,
		       c.parent_id, c.tag, c.content, c.status, c.like_count, c.created_at_ms,
		       CASE WHEN cl.user_id IS NOT NULL THEN 1 ELSE 0 END AS liked_by_me,
		       CASE WHEN cr.reporter_id IS NOT NULL THEN 1 ELSE 0 END AS reported_by_me
		FROM question_comments c
		JOIN users u ON u.id = c.user_id
		LEFT JOIN comment_likes cl ON cl.comment_id = c.id AND cl.user_id = ?
		LEFT JOIN comment_reports cr ON cr.comment_id = c.id AND cr.reporter_id = ?
		WHERE %s
		ORDER BY %s
		LIMIT ? OFFSET ?
	`, whereVis, orderClause)

	rows, err := s.store.ReadDB.QueryContext(ctx, q, queryArgs...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	out := make([]CommentDTO, 0)
	for rows.Next() {
		var dto CommentDTO
		var parentID sql.NullInt64
		var likedInt, reportedInt int
		if err := rows.Scan(
			&dto.ID, &dto.CourseID, &dto.QuestionID, &dto.UserID, &dto.Username, &dto.DisplayName, &dto.Role,
			&parentID, &dto.Tag, &dto.Content, &dto.Status, &dto.LikeCount, &dto.CreatedAt, &likedInt, &reportedInt,
		); err != nil {
			return nil, 0, err
		}
		if parentID.Valid {
			v := parentID.Int64
			dto.ParentID = &v
		}
		dto.LikedByMe = likedInt != 0
		dto.ReportedByMe = reportedInt != 0
		dto.IsMine = viewerID > 0 && dto.UserID == viewerID
		out = append(out, dto)
	}
	return out, total, rows.Err()
}

// CreateComment enforces answer-gating, rate limits, Aho-Corasick filtering, and audit_mode.
// Kept backward-compatible for direct Go callers (skips interactive pledge check).
func (s *Service) CreateComment(ctx context.Context, user auth.UserDTO, courseID, qid, tag, content string, parentID *int64) (*CommentDTO, bool, error) {
	return s.CreateCommentWithOptions(ctx, user, CreateCommentOptions{
		CourseID:        courseID,
		QuestionID:      qid,
		Tag:             tag,
		Content:         content,
		ParentID:        parentID,
		SkipPledgeCheck: true,
	})
}

// CreateCommentWithOptions enforces pledge, cooldown, dual user+IP rate limits, answer-gating,
// content quality, Aho-Corasick filtering, duplicate/raid detection, and audit_mode.
func (s *Service) CreateCommentWithOptions(ctx context.Context, user auth.UserDTO, opts CreateCommentOptions) (*CommentDTO, bool, error) {
	qid := strings.TrimSpace(opts.QuestionID)
	courseID := inferCourseID(opts.CourseID, qid)
	normTag, ok := normalizeTag(opts.Tag)
	if !ok {
		return nil, false, ErrInvalidTag
	}
	content := strings.TrimSpace(opts.Content)
	nRunes := utf8.RuneCountInString(content)
	if nRunes < 2 || nRunes > 400 {
		return nil, false, ErrInvalidContent
	}

	nowMs := time.Now().UnixMilli()
	var meta antiabuse.UserMeta
	if user.Role != "admin" {
		if m, err := s.guard.GetUserMeta(ctx, user.ID); err == nil {
			meta = m
		}
		if blocked, rem := antiabuse.CheckCooldown(meta, nowMs); blocked {
			return nil, false, fmt.Errorf("%w（剩余约 %d 秒）", ErrCooldownActive, rem)
		}
		if !opts.SkipPledgeCheck && meta.PledgeAcceptedAt == 0 {
			if opts.PledgeAccepted {
				if ts, err := s.guard.AcceptPledge(ctx, user.ID); err == nil {
					meta.PledgeAcceptedAt = ts
				}
			} else {
				return nil, false, ErrPledgeRequired
			}
		}

		userKey := fmt.Sprintf("u:%d", user.ID)
		if !s.allowLimit(ctx, "comm_min", userKey, 3, time.Minute, s.minRL) {
			return nil, false, ErrRateLimited
		}
		if !s.allowLimit(ctx, "comm_day", userKey, 30, 24*time.Hour, s.dayRL) {
			return nil, false, ErrRateLimited
		}
		if opts.IPPrefix != "" {
			ipKey := "ip:" + opts.IPPrefix
			if !s.allowLimit(ctx, "comm_ip_min", ipKey, 8, time.Minute, s.ipMinRL) {
				return nil, false, ErrRateLimited
			}
			if !s.allowLimit(ctx, "comm_ip_day", ipKey, 80, 24*time.Hour, s.ipDayRL) {
				return nil, false, ErrRateLimited
			}
		}
	}

	// Answer-gating: non-admin must have answered this question (checked via Zstd snapshots + v1.0.0 fallback).
	if user.Role != "admin" {
		if s.answerChecker != nil {
			hasAns, err := s.answerChecker.HasAnswered(ctx, user.ID, courseID, qid)
			if err != nil {
				return nil, false, err
			}
			if !hasAns {
				return nil, false, ErrAnswerRequired
			}
		} else {
			var answered int
			err := s.store.ReadDB.QueryRowContext(ctx, `
				SELECT 1 FROM user_question_records
				WHERE user_id = ? AND question_id = ? AND attempts > 0
				LIMIT 1
			`, user.ID, qid).Scan(&answered)
			if errors.Is(err, sql.ErrNoRows) {
				return nil, false, ErrAnswerRequired
			}
			if err != nil {
				return nil, false, err
			}
		}
	}

	// Content quality anti-spam guard (gibberish/repetition/symbol flood).
	if qOK, qReason := antiabuse.CheckContentQuality(content); !qOK {
		return nil, false, fmt.Errorf("%w: %s", ErrLowQualityContent, qReason)
	}

	// Content moderation scan (< 20us Aho-Corasick).
	verdict := s.filter.Check(content)
	if verdict.Verdict == VerdictBlock {
		if user.Role != "admin" {
			_, _ = s.guard.RecordStrike(ctx, user.ID, 1)
		}
		return nil, false, fmt.Errorf("%w: %s", ErrContentBlocked, verdict.Reason)
	}

	// Duplicate / copy-paste raid detection (admin exempt).
	isRaid := false
	if user.Role != "admin" {
		norm := antiabuse.NormalizeText(content)
		var isDup bool
		isDup, isRaid = s.guard.CheckDuplicateOrRaid(ctx, "comment", user.ID, norm)
		if isDup {
			return nil, false, ErrDuplicateContent
		}
	}

	// Flatten parentID to 1-level threading if replying to a reply.
	// Shadow-pending isolation: only allow attaching to approved comments, or own pending comments (or admin).
	var resolvedParent *int64
	if opts.ParentID != nil && *opts.ParentID > 0 {
		var pQID string
		var grandParent sql.NullInt64
		isAdminInt := 0
		if user.Role == "admin" {
			isAdminInt = 1
		}
		err := s.store.ReadDB.QueryRowContext(ctx, `
			SELECT question_id, parent_id FROM question_comments
			WHERE id = ? AND (status = 'approved' OR (status = 'pending' AND (user_id = ? OR ? = 1)))
		`, *opts.ParentID, user.ID, isAdminInt).Scan(&pQID, &grandParent)
		if err == nil && pQID == qid {
			if grandParent.Valid {
				gp := grandParent.Int64
				resolvedParent = &gp
			} else {
				p := *opts.ParentID
				resolvedParent = &p
			}
		}
	}

	// Determine initial status from audit_mode + trust level + AC gray verdict + anti-raid + abuse strikes.
	status := "pending"
	if user.Role == "admin" {
		status = "approved"
	} else if verdict.Verdict == VerdictClean && !isRaid && meta.AbuseStrikes < 2 {
		auditMode, _ := s.store.GetSetting(ctx, "audit_mode", "auto_trust")
		if auditMode == "auto_trust" {
			trusted := user.TrustLevel >= 1
			if !trusted {
				trusted = s.guard.CountUserAnswered(ctx, user.ID) >= 30
			}
			if trusted {
				status = "approved"
			}
		}
	}

	var parentArg any
	if resolvedParent != nil {
		parentArg = *resolvedParent
	}

	var id int64
	err := s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `
			INSERT INTO question_comments (course_id, question_id, user_id, parent_id, tag, content, status, like_count, created_at_ms, updated_at_ms)
			VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
		`, courseID, qid, user.ID, parentArg, normTag, content, status, nowMs, nowMs)
		if err != nil {
			return err
		}
		id, err = res.LastInsertId()
		return err
	})
	if err != nil {
		return nil, false, err
	}

	if status == "approved" {
		s.InvalidateCourseCounts(courseID)
		if s.distCache != nil {
			_ = s.distCache.PublishEvent(ctx, "comments:"+courseID)
		}
	}

	dto := &CommentDTO{
		ID:          id,
		CourseID:    courseID,
		QuestionID:  qid,
		UserID:      user.ID,
		Username:    user.Username,
		DisplayName: user.DisplayName,
		Role:        user.Role,
		ParentID:    resolvedParent,
		Tag:         normTag,
		Content:     content,
		Status:      status,
		LikeCount:   0,
		LikedByMe:   false,
		IsMine:      true,
		CreatedAt:   nowMs,
	}
	return dto, status == "pending", nil
}

// ReportComment records a structured report on an approved comment and applies
// trust-weighted, IP-brigading-resistant auto-hiding when consensus is reached.
func (s *Service) ReportComment(ctx context.Context, user auth.UserDTO, commentID int64, reason, detail, ipPrefix string) (autoHidden bool, reportCount int, err error) {
	reason = strings.TrimSpace(strings.ToLower(reason))
	if !validReportReasons[reason] {
		return false, 0, ErrInvalidReportReason
	}
	detail = strings.TrimSpace(detail)
	if utf8.RuneCountInString(detail) > 200 {
		rs := []rune(detail)
		detail = string(rs[:200])
	}

	nowMs := time.Now().UnixMilli()
	var meta antiabuse.UserMeta
	if user.Role != "admin" {
		if m, mErr := s.guard.GetUserMeta(ctx, user.ID); mErr == nil {
			meta = m
		}
		if blocked, rem := antiabuse.CheckCooldown(meta, nowMs); blocked {
			return false, 0, fmt.Errorf("%w（剩余约 %d 秒）", ErrCooldownActive, rem)
		}
		userKey := fmt.Sprintf("u:%d", user.ID)
		if !s.allowLimit(ctx, "comm_rep_10m", userKey, 6, 10*time.Minute, s.reportUser10mRL) {
			return false, 0, ErrRateLimited
		}
		if !s.allowLimit(ctx, "comm_rep_day", userKey, 20, 24*time.Hour, s.reportUserDayRL) {
			return false, 0, ErrRateLimited
		}
		if ipPrefix != "" {
			if !s.allowLimit(ctx, "comm_rep_ip_10m", "ip:"+ipPrefix, 15, 10*time.Minute, s.reportIP10mRL) {
				return false, 0, ErrRateLimited
			}
		}
	}

	var ownerID int64
	var courseID, status string
	if err := s.store.ReadDB.QueryRowContext(ctx, `
		SELECT user_id, course_id, status FROM question_comments WHERE id = ?
	`, commentID).Scan(&ownerID, &courseID, &status); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, 0, ErrCommentNotFound
		}
		return false, 0, err
	}
	if status != "approved" {
		return false, 0, ErrCommentNotFound
	}
	if ownerID == user.ID && user.Role != "admin" {
		return false, 0, ErrSelfReportForbidden
	}

	totalAnswered := s.guard.CountUserAnswered(ctx, user.ID)
	baseWeight := antiabuse.ComputeTrustWeight(user.Role, user.TrustLevel, user.CreatedAt, totalAnswered, meta.AbuseStrikes, nowMs)
	weight := baseWeight
	if user.Role != "admin" && ipPrefix != "" {
		var sameIP int
		_ = s.store.ReadDB.QueryRowContext(ctx, `
			SELECT COUNT(*) FROM comment_reports
			WHERE comment_id = ? AND reporter_ip_prefix = ? AND status = 'open'
		`, commentID, ipPrefix).Scan(&sameIP)
		weight = antiabuse.ApplyIPBrigadeDiscount(baseWeight, sameIP)
	}

	err = s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO comment_reports (comment_id, reporter_id, reporter_ip_prefix, reason, detail, weight, status, created_at_ms)
			VALUES (?, ?, ?, ?, ?, ?, 'open', ?)
		`, commentID, user.ID, ipPrefix, reason, detail, weight, nowMs)
		if err != nil {
			if store.IsUniqueViolation(err) {
				return ErrAlreadyReported
			}
			return err
		}
		return nil
	})
	if err != nil {
		return false, 0, err
	}

	var weightedSum float64
	var trustedPolitical int
	_ = s.store.ReadDB.QueryRowContext(ctx, `
		SELECT COUNT(DISTINCT reporter_id), COALESCE(SUM(weight), 0),
		       COALESCE(SUM(CASE WHEN reason = 'political_risk' AND weight >= 0.85 THEN 1 ELSE 0 END), 0)
		FROM comment_reports
		WHERE comment_id = ? AND status = 'open'
	`, commentID).Scan(&reportCount, &weightedSum, &trustedPolitical)

	shouldHide := user.Role == "admin" ||
		(reportCount >= 3 && weightedSum >= 2.2) ||
		(reportCount >= 2 && trustedPolitical > 0 && weightedSum >= 1.5)

	if shouldHide {
		err = s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
			res, err := tx.ExecContext(ctx, `
				UPDATE question_comments SET status = 'pending', updated_at_ms = ?
				WHERE id = ? AND status = 'approved'
			`, nowMs, commentID)
			if err != nil {
				return err
			}
			if aff, _ := res.RowsAffected(); aff > 0 {
				autoHidden = true
			}
			return nil
		})
		if err != nil {
			return false, reportCount, err
		}
		if autoHidden {
			s.InvalidateCourseCounts(courseID)
			if s.distCache != nil {
				_ = s.distCache.PublishEvent(ctx, "comments:"+courseID)
			}
		}
	}

	return autoHidden, reportCount, nil
}

// ToggleLike toggles a user's like on a comment atomically.
func (s *Service) ToggleLike(ctx context.Context, userID, commentID int64) (liked bool, likeCount int, err error) {
	return s.ToggleLikeWithIP(ctx, userID, commentID, "")
}

// ToggleLikeWithIP toggles a user's like with per-user and per-IP rate limits.
func (s *Service) ToggleLikeWithIP(ctx context.Context, userID, commentID int64, ipPrefix string) (liked bool, likeCount int, err error) {
	if !s.allowLimit(ctx, "comm_like_u", fmt.Sprintf("u:%d", userID), 30, time.Minute, s.likeUserRL) {
		return false, 0, ErrRateLimited
	}
	if ipPrefix != "" && !s.allowLimit(ctx, "comm_like_ip", "ip:"+ipPrefix, 60, time.Minute, s.likeIPRL) {
		return false, 0, ErrRateLimited
	}
	err = s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		var status string
		var ownerID int64
		if err := tx.QueryRowContext(ctx, `SELECT status, user_id FROM question_comments WHERE id = ?`, commentID).Scan(&status, &ownerID); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return ErrCommentNotFound
			}
			return err
		}
		if status == "deleted" || status == "rejected" || (status == "pending" && ownerID != userID) {
			return ErrCommentNotFound
		}

		res, err := tx.ExecContext(ctx, `DELETE FROM comment_likes WHERE comment_id = ? AND user_id = ?`, commentID, userID)
		if err != nil {
			return err
		}
		if aff, _ := res.RowsAffected(); aff > 0 {
			liked = false
			if _, err := tx.ExecContext(ctx, `UPDATE question_comments SET like_count = CASE WHEN like_count > 0 THEN like_count - 1 ELSE 0 END WHERE id = ?`, commentID); err != nil {
				return err
			}
		} else {
			liked = true
			if _, err := tx.ExecContext(ctx, `INSERT INTO comment_likes (comment_id, user_id, created_at_ms) VALUES (?, ?, ?)`, commentID, userID, time.Now().UnixMilli()); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `UPDATE question_comments SET like_count = like_count + 1 WHERE id = ?`, commentID); err != nil {
				return err
			}
		}
		return tx.QueryRowContext(ctx, `SELECT like_count FROM question_comments WHERE id = ?`, commentID).Scan(&likeCount)
	})
	return liked, likeCount, err
}

// DeleteComment soft-deletes a comment if owned by user or if user is admin.
func (s *Service) DeleteComment(ctx context.Context, user auth.UserDTO, commentID int64) error {
	var ownerID int64
	var courseID string
	err := s.store.ReadDB.QueryRowContext(ctx, `SELECT user_id, course_id FROM question_comments WHERE id = ? AND status != 'deleted'`, commentID).Scan(&ownerID, &courseID)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrCommentNotFound
	}
	if err != nil {
		return err
	}
	if user.Role != "admin" && ownerID != user.ID {
		return ErrCommentForbidden
	}
	err = s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE question_comments SET status = 'deleted', updated_at_ms = ? WHERE id = ?`, time.Now().UnixMilli(), commentID)
		return err
	})
	if err != nil {
		return err
	}
	s.InvalidateCourseCounts(courseID)
	if s.distCache != nil {
		_ = s.distCache.PublishEvent(ctx, "comments:"+courseID)
	}
	return nil
}

// AdminListComments returns moderated/all comments for /api/v1/admin/comments.
func (s *Service) AdminListComments(ctx context.Context, statusFilter, courseFilter, query string, limit, offset int) ([]CommentDTO, int, error) {
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	if offset < 0 {
		offset = 0
	}
	clauses := []string{"1=1"}
	args := []any{}

	orderBy := "c.created_at_ms DESC"
	switch statusFilter {
	case "pending", "approved", "rejected", "deleted":
		clauses = append(clauses, "c.status = ?")
		args = append(args, statusFilter)
	case "reported":
		clauses = append(clauses, "c.status != 'deleted' AND EXISTS (SELECT 1 FROM comment_reports cr WHERE cr.comment_id = c.id AND cr.status = 'open')")
		orderBy = "(SELECT COUNT(*) FROM comment_reports cr2 WHERE cr2.comment_id = c.id AND cr2.status = 'open') DESC, c.created_at_ms DESC"
	case "", "all":
		clauses = append(clauses, "c.status != 'deleted'")
	default:
		clauses = append(clauses, "c.status = 'pending'")
	}
	if courseFilter != "" {
		clauses = append(clauses, "c.course_id = ?")
		args = append(args, strings.ToLower(strings.TrimSpace(courseFilter)))
	}
	if q := strings.TrimSpace(query); q != "" {
		clauses = append(clauses, "(c.content LIKE ? OR c.question_id LIKE ? OR u.username LIKE ?)")
		like := "%" + q + "%"
		args = append(args, like, like, like)
	}

	where := strings.Join(clauses, " AND ")
	var total int
	if err := s.store.ReadDB.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM question_comments c JOIN users u ON u.id = c.user_id WHERE `+where, args...,
	).Scan(&total); err != nil {
		return nil, 0, err
	}

	listArgs := append(append([]any{}, args...), limit, offset)
	rows, err := s.store.ReadDB.QueryContext(ctx, `
		SELECT c.id, c.course_id, c.question_id, c.user_id, u.username, u.display_name, u.role,
		       c.parent_id, c.tag, c.content, c.status, c.like_count, c.created_at_ms
		FROM question_comments c
		JOIN users u ON u.id = c.user_id
		WHERE `+where+`
		ORDER BY `+orderBy+`
		LIMIT ? OFFSET ?
	`, listArgs...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	out := make([]CommentDTO, 0)
	idxByID := make(map[int64]int)
	idPlaceholders := make([]string, 0)
	idArgs := make([]any, 0)
	for rows.Next() {
		var dto CommentDTO
		var parentID sql.NullInt64
		if err := rows.Scan(
			&dto.ID, &dto.CourseID, &dto.QuestionID, &dto.UserID, &dto.Username, &dto.DisplayName, &dto.Role,
			&parentID, &dto.Tag, &dto.Content, &dto.Status, &dto.LikeCount, &dto.CreatedAt,
		); err != nil {
			return nil, 0, err
		}
		if parentID.Valid {
			v := parentID.Int64
			dto.ParentID = &v
		}
		idxByID[dto.ID] = len(out)
		idPlaceholders = append(idPlaceholders, "?")
		idArgs = append(idArgs, dto.ID)
		out = append(out, dto)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}

	// Batch-enrich open report counts and reasons for returned comments.
	if len(idPlaceholders) > 0 {
		rRows, err := s.store.ReadDB.QueryContext(ctx, `
			SELECT comment_id, reason, COUNT(*) AS cnt
			FROM comment_reports
			WHERE status = 'open' AND comment_id IN (`+strings.Join(idPlaceholders, ",")+`)
			GROUP BY comment_id, reason
		`, idArgs...)
		if err == nil {
			defer rRows.Close()
			topCnt := make(map[int64]int)
			for rRows.Next() {
				var cid int64
				var reason string
				var cnt int
				if err := rRows.Scan(&cid, &reason, &cnt); err == nil {
					if idx, ok := idxByID[cid]; ok {
						out[idx].ReportCount += cnt
						out[idx].ReportReasons = append(out[idx].ReportReasons, reason)
						if cnt > topCnt[cid] {
							topCnt[cid] = cnt
							out[idx].TopReportReason = reason
						}
					}
				}
			}
		}
	}
	return out, total, nil
}

// AdminModerateComments applies approve|reject|delete to one or more comment IDs,
// resolves open reports, records abuse strikes on non-admin authors when rejected/deleted,
// and invalidates count cache.
func (s *Service) AdminModerateComments(ctx context.Context, ids []int64, action string) (int, error) {
	var targetStatus string
	var reportStatus string
	penalize := false
	switch action {
	case "approve":
		targetStatus = "approved"
		reportStatus = "dismissed"
	case "reject":
		targetStatus = "rejected"
		reportStatus = "actioned"
		penalize = true
	case "delete":
		targetStatus = "deleted"
		reportStatus = "actioned"
		penalize = true
	default:
		return 0, errors.New("无效的审核操作")
	}
	if len(ids) == 0 {
		return 0, nil
	}

	updated := 0
	strikeUsers := make(map[int64]int)
	nowMs := time.Now().UnixMilli()
	err := s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		for _, id := range ids {
			var ownerID int64
			var ownerRole string
			var prevStatus string
			if err := tx.QueryRowContext(ctx, `
				SELECT c.user_id, u.role, c.status
				FROM question_comments c
				JOIN users u ON u.id = c.user_id
				WHERE c.id = ?
			`, id).Scan(&ownerID, &ownerRole, &prevStatus); err != nil {
				if errors.Is(err, sql.ErrNoRows) {
					continue
				}
				return err
			}

			res, err := tx.ExecContext(ctx, `UPDATE question_comments SET status = ?, updated_at_ms = ? WHERE id = ?`, targetStatus, nowMs, id)
			if err != nil {
				return err
			}
			if aff, _ := res.RowsAffected(); aff > 0 {
				updated++
				_, _ = tx.ExecContext(ctx, `UPDATE comment_reports SET status = ? WHERE comment_id = ? AND status = 'open'`, reportStatus, id)
				if penalize && ownerRole != "admin" && prevStatus != "rejected" && prevStatus != "deleted" {
					strikeUsers[ownerID]++
				}
			}
		}
		return nil
	})
	if err != nil {
		return 0, err
	}
	for uid, delta := range strikeUsers {
		_, _ = s.guard.RecordStrike(ctx, uid, delta)
	}
	s.InvalidateCourseCounts("")
	if s.distCache != nil {
		_ = s.distCache.PublishEvent(ctx, "comments:")
	}
	return updated, nil
}
