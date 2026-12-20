package vault

import (
	"errors"
	"math"
	"net/http"
	"strconv"
	"time"

	"sizheng/internal/auth"
	"sizheng/internal/httpx"
)

// RegisterRoutes mounts public/authenticated vault endpoints (/api/v1/vault/*).
func (s *Service) RegisterRoutes(mux *http.ServeMux, authSvc *auth.Service, ipEx *httpx.IPExtractor) {
	if ipEx == nil {
		ipEx = httpx.DefaultIPExtractor()
	}
	mux.Handle("POST /api/v1/vault/unlock", authSvc.OptionalAuth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		ip := ipEx.ClientIP(r)
		allowed := true
		sec := 0
		if s.distCache != nil {
			allowed, sec = s.distCache.AllowRateLimit(r.Context(), "vault_unlock", ip, 10, time.Minute)
		} else {
			ok, _, wait := s.unlockRL.Allow(ip)
			allowed = ok
			sec = int(math.Ceil(wait.Seconds()))
		}
		if !allowed {
			if sec < 1 {
				sec = 1
			}
			w.Header().Set("Retry-After", strconv.Itoa(sec))
			httpx.WriteJSON(w, http.StatusTooManyRequests, map[string]any{
				"ok":            false,
				"error":         "rate_limited",
				"message":       "口令尝试过于频繁，请稍后再试",
				"retryAfterSec": sec,
			})
			return
		}
		var req struct {
			Passcode string `json:"passcode"`
			CourseID string `json:"courseId"`
		}
		if err := httpx.DecodeJSON(w, r, &req, 4096); err != nil {
			httpx.WriteDecodeError(w, err)
			return
		}
		var userID int64
		if sess := auth.SessionFromContext(r.Context()); sess != nil {
			userID = sess.User.ID
		}
		res, err := s.Unlock(r.Context(), req.Passcode, req.CourseID, userID)
		if err != nil {
			if errors.Is(err, ErrVaultKeysNotConfigured) {
				httpx.WriteError(w, http.StatusServiceUnavailable, "vault_keys_not_configured", err.Error())
				return
			}
			if errors.Is(err, ErrInvalidPasscode) {
				httpx.WriteError(w, http.StatusForbidden, "invalid_passcode", err.Error())
				return
			}
			httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "校验冲刺口令失败")
			return
		}
		httpx.WriteOK(w, map[string]any{
			"ok":              true,
			"scope":           res.Scope,
			"rawKeys":         res.RawKeys,
			"unlockedCourses": res.UnlockedCourses,
		})
	})))

	mux.Handle("GET /api/v1/vault/entitlements", authSvc.RequireAuth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		sess := auth.SessionFromContext(r.Context())
		rawKeys, unlocked, err := s.Entitlements(r.Context(), sess.User.ID)
		if err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "查询已解锁权限失败")
			return
		}
		httpx.WriteOK(w, map[string]any{
			"ok":              true,
			"rawKeys":         rawKeys,
			"unlockedCourses": unlocked,
		})
	})))
}
