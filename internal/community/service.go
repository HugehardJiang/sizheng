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
	ErrAnswerRequired   = errors.New("请先作答本题后再发表讨论")
	ErrInvalidTag       = errors.New("请选择有效的讨论标签")
	ErrInvalidContent   = errors.New("评论长度需在 2-400 字之间")
	ErrContentBlocked   = errors.New("评论包含违规或敏感内容")
	ErrCommentNotFound  = errors.New("评论不存在")
	ErrCommentForbidden = errors.New("无权操作该评论")
	ErrRateLimited      = errors.New("评论发布过于频繁，请稍后再试")
	ErrUnknownCourse    = errors.New("未知科目")
)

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
	ID          int64  `json:"id"`
	CourseID    string `json:"courseId"`
	QuestionID  string `json:"questionId"`
	UserID      int64  `json:"userId"`
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	Role        string `json:"role"`
	ParentID    *int64 `json:"parentId"`
	Tag         string `json:"tag"`
	Content     string `json:"content"`
	Status      string `json:"status"`
	LikeCount   int    `json:"likeCount"`
	LikedByMe   bool   `json:"likedByMe"`
	IsMine      bool   `json:"isMine"`
	CreatedAt   int64  `json:"createdAt"`
}

type countCacheEntry struct {
	payload []byte
	etag    string
}

// Service manages question-scoped comments, likes, Aho-Corasick filtering, and count caching.
type Service struct {
	store         *store.Store
	distCache     *cache.Cache
	answerChecker AnswerChecker
	filter        *ContentFilter
	minRL         *httpx.SlidingWindowLimiter
	dayRL         *httpx.SlidingWindowLimiter

	mu         sync.RWMutex
	countCache map[string]*countCacheEntry
}

// SetCache attaches an optional distributed Redis/Memory Cache for rate limits and Pub/Sub invalidation.
func (s *Service) SetCache(c *cache.Cache) {
	s.distCache = c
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
		store:      st,
		filter:     filter,
		minRL:      httpx.NewSlidingWindowLimiter(3, time.Minute, 65536),
		dayRL:      httpx.NewSlidingWindowLimiter(30, 24*time.Hour, 65536),
		countCache: make(map[string]*countCacheEntry),
	}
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
		queryArgs = []any{viewerID, qid, limit, offset}
	} else if viewerID > 0 {
		// Shadow-pending visibility: public approved + author's own pending ONLY!
		whereVis = "c.question_id = ? AND (c.status = 'approved' OR (c.status = 'pending' AND c.user_id = ?))"
		countArgs = []any{qid, viewerID}
		queryArgs = []any{viewerID, qid, viewerID, limit, offset}
	} else {
		whereVis = "c.question_id = ? AND c.status = 'approved'"
		countArgs = []any{qid}
		queryArgs = []any{0, qid, limit, offset}
	}

	var total int
	if err := s.store.ReadDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM question_comments c WHERE `+whereVis, countArgs...).Scan(&total); err != nil {
		return nil, 0, err
	}

	q := fmt.Sprintf(`
		SELECT c.id, c.course_id, c.question_id, c.user_id, u.username, u.display_name, u.role,
		       c.parent_id, c.tag, c.content, c.status, c.like_count, c.created_at_ms,
		       CASE WHEN cl.user_id IS NOT NULL THEN 1 ELSE 0 END AS liked_by_me
		FROM question_comments c
		JOIN users u ON u.id = c.user_id
		LEFT JOIN comment_likes cl ON cl.comment_id = c.id AND cl.user_id = ?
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
		var likedInt int
		if err := rows.Scan(
			&dto.ID, &dto.CourseID, &dto.QuestionID, &dto.UserID, &dto.Username, &dto.DisplayName, &dto.Role,
			&parentID, &dto.Tag, &dto.Content, &dto.Status, &dto.LikeCount, &dto.CreatedAt, &likedInt,
		); err != nil {
			return nil, 0, err
		}
		if parentID.Valid {
			v := parentID.Int64
			dto.ParentID = &v
		}
		dto.LikedByMe = likedInt != 0
		dto.IsMine = viewerID > 0 && dto.UserID == viewerID
		out = append(out, dto)
	}
	return out, total, rows.Err()
}

// CreateComment enforces answer-gating, rate limits, Aho-Corasick filtering, and audit_mode.
func (s *Service) CreateComment(ctx context.Context, user auth.UserDTO, courseID, qid, tag, content string, parentID *int64) (*CommentDTO, bool, error) {
	qid = strings.TrimSpace(qid)
	courseID = inferCourseID(courseID, qid)
	normTag, ok := normalizeTag(tag)
	if !ok {
		return nil, false, ErrInvalidTag
	}
	content = strings.TrimSpace(content)
	nRunes := utf8.RuneCountInString(content)
	if nRunes < 2 || nRunes > 400 {
		return nil, false, ErrInvalidContent
	}

	// Rate limits (regular users: 3/min, 30/day; distributed via Redis when enabled).
	if user.Role != "admin" {
		key := fmt.Sprintf("u:%d", user.ID)
		if s.distCache != nil {
			if ok, _ := s.distCache.AllowRateLimit(ctx, "comm_min", key, 3, time.Minute); !ok {
				return nil, false, ErrRateLimited
			}
			if ok, _ := s.distCache.AllowRateLimit(ctx, "comm_day", key, 30, 24*time.Hour); !ok {
				return nil, false, ErrRateLimited
			}
		} else {
			if ok, _, _ := s.minRL.Allow(key); !ok {
				return nil, false, ErrRateLimited
			}
			if ok, _, _ := s.dayRL.Allow(key); !ok {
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

	// Content moderation scan (< 20us Aho-Corasick).
	verdict := s.filter.Check(content)
	if verdict.Verdict == VerdictBlock {
		return nil, false, fmt.Errorf("%w: %s", ErrContentBlocked, verdict.Reason)
	}

	// Flatten parentID to 1-level threading if replying to a reply.
	// Shadow-pending isolation: only allow attaching to approved comments, or own pending comments (or admin).
	var resolvedParent *int64
	if parentID != nil && *parentID > 0 {
		var pQID string
		var grandParent sql.NullInt64
		isAdminInt := 0
		if user.Role == "admin" {
			isAdminInt = 1
		}
		err := s.store.ReadDB.QueryRowContext(ctx, `
			SELECT question_id, parent_id FROM question_comments
			WHERE id = ? AND (status = 'approved' OR (status = 'pending' AND (user_id = ? OR ? = 1)))
		`, *parentID, user.ID, isAdminInt).Scan(&pQID, &grandParent)
		if err == nil && pQID == qid {
			if grandParent.Valid {
				gp := grandParent.Int64
				resolvedParent = &gp
			} else {
				p := *parentID
				resolvedParent = &p
			}
		}
	}

	// Determine initial status from audit_mode + trust level + AC gray verdict.
	status := "pending"
	if user.Role == "admin" {
		status = "approved"
	} else if verdict.Verdict == VerdictClean {
		auditMode, _ := s.store.GetSetting(ctx, "audit_mode", "auto_trust")
		if auditMode == "auto_trust" {
			trusted := user.TrustLevel >= 1
			if !trusted {
				var totalAnswered int
				_ = s.store.ReadDB.QueryRowContext(ctx, `SELECT COALESCE(SUM(record_count), 0) FROM user_course_snapshots WHERE user_id = ?`, user.ID).Scan(&totalAnswered)
				if totalAnswered < 30 {
					var legacyCnt int
					_ = s.store.ReadDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM user_question_records WHERE user_id = ? AND attempts > 0`, user.ID).Scan(&legacyCnt)
					totalAnswered += legacyCnt
				}
				trusted = totalAnswered >= 30
			}
			if trusted {
				status = "approved"
			}
		}
	}

	nowMs := time.Now().UnixMilli()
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

// ToggleLike toggles a user's like on a comment atomically.
func (s *Service) ToggleLike(ctx context.Context, userID, commentID int64) (liked bool, likeCount int, err error) {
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

	switch statusFilter {
	case "pending", "approved", "rejected", "deleted":
		clauses = append(clauses, "c.status = ?")
		args = append(args, statusFilter)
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
		ORDER BY c.created_at_ms DESC
		LIMIT ? OFFSET ?
	`, listArgs...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	out := make([]CommentDTO, 0)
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
		out = append(out, dto)
	}
	return out, total, rows.Err()
}

// AdminModerateComments applies approve|reject|delete to one or more comment IDs and invalidates count cache.
func (s *Service) AdminModerateComments(ctx context.Context, ids []int64, action string) (int, error) {
	var targetStatus string
	switch action {
	case "approve":
		targetStatus = "approved"
	case "reject":
		targetStatus = "rejected"
	case "delete":
		targetStatus = "deleted"
	default:
		return 0, errors.New("无效的审核操作")
	}
	if len(ids) == 0 {
		return 0, nil
	}

	updated := 0
	nowMs := time.Now().UnixMilli()
	err := s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		for _, id := range ids {
			res, err := tx.ExecContext(ctx, `UPDATE question_comments SET status = ?, updated_at_ms = ? WHERE id = ?`, targetStatus, nowMs, id)
			if err != nil {
				return err
			}
			if aff, _ := res.RowsAffected(); aff > 0 {
				updated++
			}
		}
		return nil
	})
	if err != nil {
		return 0, err
	}
	s.InvalidateCourseCounts("")
	if s.distCache != nil {
		_ = s.distCache.PublishEvent(ctx, "comments:")
	}
	return updated, nil
}
