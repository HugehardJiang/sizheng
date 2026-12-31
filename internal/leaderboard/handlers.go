package leaderboard

import (
	"net/http"
	"strconv"
	"time"

	"sizheng/internal/auth"
	"sizheng/internal/httpx"
)

// RegisterRoutes mounts the opt-in reciprocal leaderboard endpoints.
func (s *Service) RegisterRoutes(mux *http.ServeMux, authSvc *auth.Service) {
	rl := httpx.NewSlidingWindowLimiter(10, time.Minute, 65536)

	mux.Handle("GET /api/v1/leaderboard", authSvc.OptionalAuth(http.HandlerFunc(s.handleGetBoard)))
	mux.Handle("POST /api/v1/leaderboard/opt-in", authSvc.RequireAuth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.handleSetOptIn(w, r, rl)
	})))
}

func (s *Service) handleGetBoard(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	var viewer *auth.UserDTO
	if sess := auth.SessionFromContext(r.Context()); sess != nil {
		u := sess.User
		viewer = &u
	}
	q := r.URL.Query()
	limit, _ := strconv.Atoi(q.Get("limit"))
	resp, err := s.GetBoard(r.Context(), viewer, q.Get("course"), q.Get("sort"), limit)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "获取排行榜失败")
		return
	}
	httpx.WriteOK(w, resp)
}

func (s *Service) handleSetOptIn(w http.ResponseWriter, r *http.Request, localRL *httpx.SlidingWindowLimiter) {
	w.Header().Set("Cache-Control", "private, no-store")
	sess := auth.SessionFromContext(r.Context())
	key := "uid:" + strconv.FormatInt(sess.User.ID, 10)
	allowed := true
	if s.distCache != nil {
		allowed, _ = s.distCache.AllowRateLimit(r.Context(), "leaderboard_optin", key, 10, time.Minute)
	} else {
		allowed, _, _ = localRL.Allow(key)
	}
	if !allowed {
		httpx.WriteError(w, http.StatusTooManyRequests, "rate_limited", "操作过于频繁，请稍后再试")
		return
	}

	var req struct {
		OptedIn bool `json:"optedIn"`
	}
	if err := httpx.DecodeJSON(w, r, &req, 4096); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}

	participantCount, err := s.SetOptIn(r.Context(), sess.User.ID, req.OptedIn)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "更新排行榜加入状态失败")
		return
	}

	httpx.WriteOK(w, map[string]any{
		"ok":               true,
		"optedIn":          req.OptedIn,
		"participantCount": participantCount,
	})
}
