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
	mux.Handle("GET /api/v1/questions/{qid}/comments", authSvc.OptionalAuth(http.HandlerFunc(s.handleListComments)))
	mux.Handle("POST /api/v1/questions/{qid}/comments", authSvc.RequireAuth(http.HandlerFunc(s.handleCreateComment)))
	mux.Handle("POST /api/v1/comments/{id}/like", authSvc.RequireAuth(http.HandlerFunc(s.handleToggleLike)))
	mux.Handle("DELETE /api/v1/comments/{id}", authSvc.RequireAuth(http.HandlerFunc(s.handleDeleteComment)))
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
	if sess := auth.SessionFromContext(r.Context()); sess != nil {
		u := sess.User
		viewer = &u
	}
	comments, total, err := s.ListQuestionComments(r.Context(), qid, sortBy, limit, offset, viewer)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "加载题目讨论失败")
		return
	}
	httpx.WriteOK(w, map[string]any{
		"ok":         true,
		"questionId": qid,
		"total":      total,
		"comments":   comments,
	})
}

func (s *Service) handleCreateComment(w http.ResponseWriter, r *http.Request) {
	sess := auth.SessionFromContext(r.Context())
	qid := r.PathValue("qid")
	var req struct {
		CourseID string `json:"courseId"`
		ParentID *int64 `json:"parentId"`
		Tag      string `json:"tag"`
		Content  string `json:"content"`
	}
	if err := httpx.DecodeJSON(w, r, &req, 16*1024); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}
	dto, shadowPending, err := s.CreateComment(r.Context(), sess.User, req.CourseID, qid, req.Tag, req.Content, req.ParentID)
	if err != nil {
		switch {
		case errors.Is(err, ErrAnswerRequired):
			httpx.WriteError(w, http.StatusForbidden, "answer_required", err.Error())
		case errors.Is(err, ErrRateLimited):
			httpx.WriteError(w, http.StatusTooManyRequests, "rate_limited", err.Error())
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
	liked, likeCount, err := s.ToggleLike(r.Context(), sess.User.ID, id)
	if err != nil {
		if errors.Is(err, ErrCommentNotFound) {
			httpx.WriteError(w, http.StatusNotFound, "not_found", err.Error())
			return
		}
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "操作失败")
		return
	}
	httpx.WriteOK(w, map[string]any{
		"ok":        true,
		"liked":     liked,
		"likeCount": likeCount,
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
