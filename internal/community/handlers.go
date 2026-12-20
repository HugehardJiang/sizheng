package community

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"sizheng/internal/auth"
	"sizheng/internal/httpx"
)

// RegisterRoutes mounts public and authenticated community comment endpoints.
func (s *Service) RegisterRoutes(mux *http.ServeMux, authSvc *auth.Service) {
	mux.HandleFunc("GET /api/v1/courses/{course}/comment-counts", s.handleCourseCounts)
	mux.Handle("GET /api/v1/community/pledge", authSvc.RequireAuth(http.HandlerFunc(s.handleGetPledge)))
	mux.Handle("POST /api/v1/community/pledge", authSvc.RequireAuth(http.HandlerFunc(s.handleAcceptPledge)))
	mux.Handle("GET /api/v1/questions/{qid}/comments", authSvc.OptionalAuth(http.HandlerFunc(s.handleListComments)))
	mux.Handle("POST /api/v1/questions/{qid}/comments", authSvc.RequireAuth(http.HandlerFunc(s.handleCreateComment)))
	mux.Handle("POST /api/v1/comments/{id}/like", authSvc.RequireAuth(http.HandlerFunc(s.handleToggleLike)))
	mux.Handle("POST /api/v1/comments/{id}/report", authSvc.RequireAuth(http.HandlerFunc(s.handleReportComment)))
	mux.Handle("DELETE /api/v1/comments/{id}", authSvc.RequireAuth(http.HandlerFunc(s.handleDeleteComment)))
}

func (s *Service) clientIPPrefix(r *http.Request) string {
	if s.ipEx == nil {
		return ""
	}
	return httpx.IPPrefix(s.ipEx.ClientIP(r))
}

func (s *Service) handleGetPledge(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	sess := auth.SessionFromContext(r.Context())
	if sess.User.Role == "admin" {
		httpx.WriteOK(w, map[string]any{"ok": true, "accepted": true, "acceptedAt": 0})
		return
	}
	accepted, acceptedAt, err := s.GetPledgeStatus(r.Context(), sess.User.ID)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "读取社区公约状态失败")
		return
	}
	httpx.WriteOK(w, map[string]any{
		"ok":         true,
		"accepted":   accepted,
		"acceptedAt": acceptedAt,
	})
}

func (s *Service) handleAcceptPledge(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	sess := auth.SessionFromContext(r.Context())
	acceptedAt, err := s.AcceptPledge(r.Context(), sess.User.ID)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "保存社区公约确认失败")
		return
	}
	httpx.WriteOK(w, map[string]any{
		"ok":         true,
		"accepted":   true,
		"acceptedAt": acceptedAt,
	})
}

func (s *Service) handleCourseCounts(w http.ResponseWriter, r *http.Request) {
	courseID := r.PathValue("course")
	payload, etag, err := s.GetCourseCounts(r.Context(), courseID)
	if err != nil {
		if errors.Is(err, ErrUnknownCourse) {
			httpx.WriteError(w, http.StatusNotFound, "course_not_found", err.Error())
			return
		}
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "获取评论计数失败")
		return
	}
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "public, max-age=15")
	if matchETag(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}

func matchETag(inm, etag string) bool {
	if inm == "" {
		return false
	}
	for _, part := range strings.Split(inm, ",") {
		tok := strings.TrimSpace(part)
		tok = strings.TrimPrefix(tok, "W/")
		if tok == "*" || tok == etag {
			return true
		}
	}
	return false
}

func (s *Service) handleListComments(w http.ResponseWriter, r *http.Request) {
	qid := r.PathValue("qid")
	sortBy := r.URL.Query().Get("sort")
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))

	var viewer *auth.UserDTO
	pledgeAccepted := false
	if sess := auth.SessionFromContext(r.Context()); sess != nil {
		u := sess.User
		viewer = &u
		if u.Role == "admin" {
			pledgeAccepted = true
		} else if ok, _, err := s.GetPledgeStatus(r.Context(), u.ID); err == nil {
			pledgeAccepted = ok
		}
		w.Header().Set("Cache-Control", "private, no-store")
	}
	comments, total, err := s.ListQuestionComments(r.Context(), qid, sortBy, limit, offset, viewer)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "加载题目讨论失败")
		return
	}
	resp := map[string]any{
		"ok":         true,
		"questionId": qid,
		"total":      total,
		"comments":   comments,
	}
	if viewer != nil {
		resp["pledgeAccepted"] = pledgeAccepted
	}
	httpx.WriteOK(w, resp)
}

func (s *Service) handleCreateComment(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	sess := auth.SessionFromContext(r.Context())
	qid := r.PathValue("qid")
	var req struct {
		CourseID       string `json:"courseId"`
		ParentID       *int64 `json:"parentId"`
		Tag            string `json:"tag"`
		Content        string `json:"content"`
		PledgeAccepted bool   `json:"pledgeAccepted"`
	}
	if err := httpx.DecodeJSON(w, r, &req, 16*1024); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}
	dto, shadowPending, err := s.CreateCommentWithOptions(r.Context(), sess.User, CreateCommentOptions{
		CourseID:       req.CourseID,
		QuestionID:     qid,
		ParentID:       req.ParentID,
		Tag:            req.Tag,
		Content:        req.Content,
		IPPrefix:       s.clientIPPrefix(r),
		PledgeAccepted: req.PledgeAccepted,
	})
	if err != nil {
		switch {
		case errors.Is(err, ErrPledgeRequired):
			httpx.WriteError(w, http.StatusForbidden, "pledge_required", err.Error())
		case errors.Is(err, ErrAnswerRequired):
			httpx.WriteError(w, http.StatusForbidden, "answer_required", err.Error())
		case errors.Is(err, ErrCooldownActive):
			httpx.WriteError(w, http.StatusTooManyRequests, "cooldown_active", err.Error())
		case errors.Is(err, ErrDuplicateContent):
			httpx.WriteError(w, http.StatusTooManyRequests, "duplicate_content", err.Error())
		case errors.Is(err, ErrRateLimited):
			httpx.WriteError(w, http.StatusTooManyRequests, "rate_limited", err.Error())
		case errors.Is(err, ErrLowQualityContent):
			httpx.WriteError(w, http.StatusBadRequest, "low_quality_content", err.Error())
		case errors.Is(err, ErrInvalidTag), errors.Is(err, ErrInvalidContent), errors.Is(err, ErrContentBlocked):
			httpx.WriteError(w, http.StatusBadRequest, "validation_error", err.Error())
		default:
			httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "发表讨论失败")
		}
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, map[string]any{
		"ok":            true,
		"comment":       dto,
		"shadowPending": shadowPending,
	})
}

func (s *Service) handleToggleLike(w http.ResponseWriter, r *http.Request) {
	sess := auth.SessionFromContext(r.Context())
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_id", "评论 ID 无效")
		return
	}
	liked, likeCount, err := s.ToggleLikeWithIP(r.Context(), sess.User.ID, id, s.clientIPPrefix(r))
	if err != nil {
		switch {
		case errors.Is(err, ErrRateLimited):
			httpx.WriteError(w, http.StatusTooManyRequests, "rate_limited", err.Error())
		case errors.Is(err, ErrCommentNotFound):
			httpx.WriteError(w, http.StatusNotFound, "not_found", err.Error())
		default:
			httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "操作失败")
		}
		return
	}
	httpx.WriteOK(w, map[string]any{
		"ok":        true,
		"liked":     liked,
		"likeCount": likeCount,
	})
}

func (s *Service) handleReportComment(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	sess := auth.SessionFromContext(r.Context())
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_id", "评论 ID 无效")
		return
	}
	var req struct {
		Reason string `json:"reason"`
		Detail string `json:"detail"`
	}
	if err := httpx.DecodeJSON(w, r, &req, 4096); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}
	autoHidden, reportCount, err := s.ReportComment(r.Context(), sess.User, id, req.Reason, req.Detail, s.clientIPPrefix(r))
	if err != nil {
		switch {
		case errors.Is(err, ErrInvalidReportReason):
			httpx.WriteError(w, http.StatusBadRequest, "validation_error", err.Error())
		case errors.Is(err, ErrSelfReportForbidden):
			httpx.WriteError(w, http.StatusForbidden, "self_report_forbidden", err.Error())
		case errors.Is(err, ErrAlreadyReported):
			httpx.WriteError(w, http.StatusConflict, "already_reported", err.Error())
		case errors.Is(err, ErrCooldownActive):
			httpx.WriteError(w, http.StatusTooManyRequests, "cooldown_active", err.Error())
		case errors.Is(err, ErrRateLimited):
			httpx.WriteError(w, http.StatusTooManyRequests, "rate_limited", err.Error())
		case errors.Is(err, ErrCommentNotFound):
			httpx.WriteError(w, http.StatusNotFound, "not_found", err.Error())
		default:
			httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "提交举报失败")
		}
		return
	}
	httpx.WriteOK(w, map[string]any{
		"ok":          true,
		"autoHidden":  autoHidden,
		"reportCount": reportCount,
	})
}

func (s *Service) handleDeleteComment(w http.ResponseWriter, r *http.Request) {
	sess := auth.SessionFromContext(r.Context())
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_id", "评论 ID 无效")
		return
	}
	if err := s.DeleteComment(r.Context(), sess.User, id); err != nil {
		switch {
		case errors.Is(err, ErrCommentNotFound):
			httpx.WriteError(w, http.StatusNotFound, "not_found", err.Error())
		case errors.Is(err, ErrCommentForbidden):
			httpx.WriteError(w, http.StatusForbidden, "forbidden", err.Error())
		default:
			httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "删除评论失败")
		}
		return
	}
	httpx.WriteOK(w, map[string]any{"ok": true})
}
