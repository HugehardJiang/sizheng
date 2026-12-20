package errata

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"sizheng/internal/auth"
	"sizheng/internal/httpx"
)

// RegisterRoutes mounts errata reporting, voting, and lock-free hot-patch delivery endpoints.
func (s *Service) RegisterRoutes(mux *http.ServeMux, authSvc *auth.Service) {
	mux.Handle("POST /api/v1/errata/reports", authSvc.RequireAuth(http.HandlerFunc(s.handleSubmitReport)))
	mux.Handle("GET /api/v1/errata/my-reports", authSvc.RequireAuth(http.HandlerFunc(s.handleMyReports)))
	mux.Handle("GET /api/v1/questions/{qid}/errata", authSvc.OptionalAuth(http.HandlerFunc(s.handleQuestionErrata)))
	mux.Handle("POST /api/v1/errata/reports/{id}/vote", authSvc.RequireAuth(http.HandlerFunc(s.handleVoteReport)))
	mux.HandleFunc("GET /api/v1/courses/{course}/patches", s.handleCoursePatches)
}

func (s *Service) clientIPPrefix(r *http.Request) string {
	if s.ipEx == nil {
		return ""
	}
	return httpx.IPPrefix(s.ipEx.ClientIP(r))
}

func (s *Service) handleSubmitReport(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	sess := auth.SessionFromContext(r.Context())
	var req struct {
		CourseID        string `json:"courseId"`
		QuestionID      string `json:"questionId"`
		Category        string `json:"category"`
		SuggestedAnswer string `json:"suggestedAnswer"`
		Detail          string `json:"detail"`
	}
	if err := httpx.DecodeJSON(w, r, &req, 16*1024); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}
	report, err := s.SubmitReportWithOptions(r.Context(), sess.User, SubmitReportOptions{
		CourseID:        req.CourseID,
		QuestionID:      req.QuestionID,
		Category:        req.Category,
		SuggestedAnswer: req.SuggestedAnswer,
		Detail:          req.Detail,
		IPPrefix:        s.clientIPPrefix(r),
	})
	if err != nil {
		switch {
		case errors.Is(err, ErrAnswerRequired):
			httpx.WriteError(w, http.StatusForbidden, "answer_required", err.Error())
		case errors.Is(err, ErrDuplicateOpenReport):
			httpx.WriteError(w, http.StatusConflict, "duplicate_report", err.Error())
		case errors.Is(err, ErrCooldownActive):
			httpx.WriteError(w, http.StatusTooManyRequests, "cooldown_active", err.Error())
		case errors.Is(err, ErrDuplicateContent):
			httpx.WriteError(w, http.StatusTooManyRequests, "duplicate_content", err.Error())
		case errors.Is(err, ErrRateLimited):
			httpx.WriteError(w, http.StatusTooManyRequests, "rate_limited", err.Error())
		case errors.Is(err, ErrLowQualityContent):
			httpx.WriteError(w, http.StatusBadRequest, "low_quality_content", err.Error())
		case errors.Is(err, ErrContentBlocked):
			httpx.WriteError(w, http.StatusBadRequest, "content_blocked", err.Error())
		case errors.Is(err, ErrInvalidCategory), errors.Is(err, ErrInvalidDetail):
			httpx.WriteError(w, http.StatusBadRequest, "validation_error", err.Error())
		default:
			httpx.WriteError(w, http.StatusBadRequest, "validation_error", err.Error())
		}
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, map[string]any{
		"ok":     true,
		"report": report,
	})
}

func (s *Service) handleQuestionErrata(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	qid := r.PathValue("qid")
	var viewer *auth.UserDTO
	if sess := auth.SessionFromContext(r.Context()); sess != nil {
		u := sess.User
		viewer = &u
	}
	reports, hasActivePatch, err := s.ListQuestionErrata(r.Context(), qid, viewer)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "读取题目纠错反馈失败")
		return
	}
	httpx.WriteOK(w, map[string]any{
		"ok":             true,
		"questionId":     qid,
		"hasActivePatch": hasActivePatch,
		"reports":        reports,
	})
}

func (s *Service) handleVoteReport(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	sess := auth.SessionFromContext(r.Context())
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_id", "工单 ID 无效")
		return
	}
	var req struct {
		Vote string `json:"vote"`
	}
	if err := httpx.DecodeJSON(w, r, &req, 4096); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}
	res, err := s.VoteReport(r.Context(), sess.User, id, req.Vote, s.clientIPPrefix(r))
	if err != nil {
		switch {
		case errors.Is(err, ErrInvalidVote):
			httpx.WriteError(w, http.StatusBadRequest, "validation_error", err.Error())
		case errors.Is(err, ErrReportNotFound):
			httpx.WriteError(w, http.StatusNotFound, "not_found", err.Error())
		case errors.Is(err, ErrReportNotOpen):
			httpx.WriteError(w, http.StatusConflict, "report_closed", err.Error())
		case errors.Is(err, ErrSelfVoteForbidden):
			httpx.WriteError(w, http.StatusForbidden, "self_vote_forbidden", err.Error())
		case errors.Is(err, ErrAnswerRequired):
			httpx.WriteError(w, http.StatusForbidden, "answer_required", err.Error())
		case errors.Is(err, ErrCooldownActive):
			httpx.WriteError(w, http.StatusTooManyRequests, "cooldown_active", err.Error())
		case errors.Is(err, ErrRateLimited):
			httpx.WriteError(w, http.StatusTooManyRequests, "rate_limited", err.Error())
		default:
			httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "表态失败")
		}
		return
	}
	httpx.WriteOK(w, map[string]any{
		"ok":            true,
		"reportId":      res.ReportID,
		"vote":          res.Vote,
		"agreeCount":    res.AgreeCount,
		"disagreeCount": res.DisagreeCount,
		"weightedScore": res.WeightedScore,
	})
}

func (s *Service) handleMyReports(w http.ResponseWriter, r *http.Request) {
	sess := auth.SessionFromContext(r.Context())
	reports, err := s.ListMyReports(r.Context(), sess.User.ID)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "获取纠错记录失败")
		return
	}
	httpx.WriteOK(w, map[string]any{
		"ok":      true,
		"reports": reports,
	})
}

// handleCoursePatches serves pre-compressed JSON directly from atomic.Pointer with ETag 304 (zero SQL, zero lock).
func (s *Service) handleCoursePatches(w http.ResponseWriter, r *http.Request) {
	courseID := r.PathValue("course")
	snap, err := s.Snapshot(r.Context(), courseID)
	if err != nil || snap == nil {
		if errors.Is(err, ErrUnknownCourse) {
			httpx.WriteError(w, http.StatusNotFound, "course_not_found", err.Error())
			return
		}
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "读取题库热补丁失败")
		return
	}

	h := w.Header()
	h.Set("ETag", snap.ETag)
	h.Set("Cache-Control", "no-cache")
	h.Add("Vary", "Accept-Encoding")

	if etagMatches(r.Header.Get("If-None-Match"), snap.ETag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	h.Set("Content-Type", "application/json; charset=utf-8")
	ae := strings.ToLower(r.Header.Get("Accept-Encoding"))
	var body []byte
	switch {
	case strings.Contains(ae, "br") && len(snap.Brotli) > 0 && len(snap.Brotli) < len(snap.Raw):
		h.Set("Content-Encoding", "br")
		body = snap.Brotli
	case strings.Contains(ae, "gzip") && len(snap.Gzip) > 0 && len(snap.Gzip) < len(snap.Raw):
		h.Set("Content-Encoding", "gzip")
		body = snap.Gzip
	default:
		body = snap.Raw
	}
	h.Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(body)
}

func etagMatches(inm, etag string) bool {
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
