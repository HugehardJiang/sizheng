package auth

import (
	"context"
	"errors"
	"math"
	"net/http"
	"strconv"
	"time"

	"sizheng/internal/httpx"
)

type ctxKey struct{}

// SessionFromContext returns the authenticated AuthSession from request context, or nil if guest.
func SessionFromContext(ctx context.Context) *AuthSession {
	v, _ := ctx.Value(ctxKey{}).(*AuthSession)
	return v
}

// OptionalAuth attaches *AuthSession to context if a valid cookie is present, without blocking guests.
func (s *Service) OptionalAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if c, err := r.Cookie(SessionCookieName); err == nil && c.Value != "" {
			if sess, err := s.LookupSession(r.Context(), c.Value); err == nil && sess != nil {
				r = r.WithContext(context.WithValue(r.Context(), ctxKey{}, sess))
			}
		}
		next.ServeHTTP(w, r)
	})
}

// RequireAuth ensures the request has a valid non-banned authenticated session.
func (s *Service) RequireAuth(next http.Handler) http.Handler {
	return s.OptionalAuth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sess := SessionFromContext(r.Context())
		if sess == nil {
			httpx.WriteError(w, http.StatusUnauthorized, "unauthorized", "请先登录账号")
			return
		}
		next.ServeHTTP(w, r)
	}))
}

// RequireFreshAuth verifies the session directly against DB (bypassing caches) for sensitive operations.
func (s *Service) RequireFreshAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := r.Cookie(SessionCookieName)
		if err != nil || c.Value == "" {
			httpx.WriteError(w, http.StatusUnauthorized, "unauthorized", "请先登录账号")
			return
		}
		sess, err := s.LookupSessionFresh(r.Context(), c.Value)
		if err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "校验登录状态失败")
			return
		}
		if sess == nil {
			httpx.WriteError(w, http.StatusUnauthorized, "unauthorized", "登录已失效，请重新登录")
			return
		}
		r = r.WithContext(context.WithValue(r.Context(), ctxKey{}, sess))
		next.ServeHTTP(w, r)
	})
}

// RequireAdmin ensures the request is authenticated directly from DB as non-banned role == "admin".
func (s *Service) RequireAdmin(next http.Handler) http.Handler {
	return s.RequireFreshAuth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sess := SessionFromContext(r.Context())
		if sess == nil || sess.User.Role != "admin" {
			httpx.WriteError(w, http.StatusForbidden, "forbidden", "需要管理员权限")
			return
		}
		next.ServeHTTP(w, r)
	}))
}

func (s *Service) setSessionCookie(w http.ResponseWriter, r *http.Request, rawToken string) {
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookieName,
		Value:    rawToken,
		Path:     "/",
		HttpOnly: true,
		Secure:   s.ipExtract.IsHTTPS(r),
		SameSite: http.SameSiteLaxMode,
		MaxAge:   int(SessionTTL.Seconds()),
	})
}

func (s *Service) clearSessionCookie(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookieName,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		Secure:   s.ipExtract.IsHTTPS(r),
		SameSite: http.SameSiteLaxMode,
		MaxAge:   -1,
		Expires:  time.Unix(0, 0),
	})
}

// RegisterRoutes mounts /api/v1/auth/* endpoints onto mux.
func (s *Service) RegisterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v1/auth/register", s.handleRegister)
	mux.HandleFunc("POST /api/v1/auth/login", s.handleLogin)
	mux.HandleFunc("POST /api/v1/auth/logout", s.handleLogout)
	mux.Handle("GET /api/v1/auth/me", s.OptionalAuth(http.HandlerFunc(s.handleMe)))
	mux.Handle("GET /api/v1/auth/sessions", s.RequireAuth(http.HandlerFunc(s.handleListSessions)))
	mux.Handle("DELETE /api/v1/auth/sessions/{id}", s.RequireFreshAuth(http.HandlerFunc(s.handleRevokeSession)))
	mux.Handle("POST /api/v1/auth/password", s.RequireFreshAuth(http.HandlerFunc(s.handleChangePassword)))
}

func writeRateLimitSec(w http.ResponseWriter, sec int, msg string) {
	if sec < 1 {
		sec = 1
	}
	w.Header().Set("Retry-After", strconv.Itoa(sec))
	httpx.WriteJSON(w, http.StatusTooManyRequests, map[string]any{
		"ok":            false,
		"error":         "rate_limited",
		"message":       msg,
		"retryAfterSec": sec,
	})
}

func writeAuthBusy(w http.ResponseWriter) {
	w.Header().Set("Retry-After", "2")
	httpx.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{
		"ok":            false,
		"error":         "service_busy",
		"message":       ErrAuthBusy.Error(),
		"retryAfterSec": 2,
	})
}

func (s *Service) allowAuthRate(r *http.Request, scope, ip string, limit int, window time.Duration, fallback *httpx.SlidingWindowLimiter) (bool, int) {
	if s.distCache != nil {
		return s.distCache.AllowRateLimit(r.Context(), scope, ip, limit, window)
	}
	allowed, _, retry := fallback.Allow(ip)
	if allowed {
		return true, 0
	}
	sec := int(math.Ceil(retry.Seconds()))
	if sec < 1 {
		sec = 1
	}
	return false, sec
}

func (s *Service) handleRegister(w http.ResponseWriter, r *http.Request) {
	ip := s.ipExtract.ClientIP(r)
	if allowed, retrySec := s.allowAuthRate(r, "auth_reg", ip, 6, 10*time.Minute, s.regRL); !allowed {
		writeRateLimitSec(w, retrySec, "注册过于频繁，请稍后再试")
		return
	}
	var req struct {
		Username    string `json:"username"`
		Password    string `json:"password"`
		DisplayName string `json:"displayName"`
		Email       string `json:"email"`
	}
	if err := httpx.DecodeJSON(w, r, &req, 16*1024); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}
	user, rawTok, err := s.Register(r.Context(), req.Username, req.Password, req.DisplayName, req.Email, r.UserAgent(), ip)
	if err != nil {
		switch {
		case errors.Is(err, ErrAuthBusy):
			writeAuthBusy(w)
		case errors.Is(err, ErrInvalidUsername), errors.Is(err, ErrInvalidPassword), errors.Is(err, ErrInvalidEmail):
			httpx.WriteError(w, http.StatusBadRequest, "validation_error", err.Error())
		case errors.Is(err, ErrUsernameTaken):
			httpx.WriteError(w, http.StatusConflict, "username_taken", err.Error())
		case errors.Is(err, ErrEmailTaken):
			httpx.WriteError(w, http.StatusConflict, "email_taken", err.Error())
		default:
			httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "注册失败，请稍后重试")
		}
		return
	}
	s.setSessionCookie(w, r, rawTok)
	httpx.WriteJSON(w, http.StatusCreated, map[string]any{
		"ok":   true,
		"user": user,
	})
}

func (s *Service) handleLogin(w http.ResponseWriter, r *http.Request) {
	ip := s.ipExtract.ClientIP(r)
	if allowed, retrySec := s.allowAuthRate(r, "auth_login", ip, 15, time.Minute, s.loginRL); !allowed {
		writeRateLimitSec(w, retrySec, "登录尝试过于频繁，请稍后再试")
		return
	}
	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := httpx.DecodeJSON(w, r, &req, 16*1024); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}
	user, rawTok, err := s.Login(r.Context(), req.Username, req.Password, r.UserAgent(), ip)
	if err != nil {
		switch {
		case errors.Is(err, ErrAuthBusy):
			writeAuthBusy(w)
		case errors.Is(err, ErrInvalidCreds):
			httpx.WriteError(w, http.StatusUnauthorized, "invalid_credentials", err.Error())
		case errors.Is(err, ErrUserBanned):
			httpx.WriteError(w, http.StatusForbidden, "user_banned", err.Error())
		default:
			httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "登录失败，请稍后重试")
		}
		return
	}
	s.setSessionCookie(w, r, rawTok)
	httpx.WriteOK(w, map[string]any{
		"ok":   true,
		"user": user,
	})
}

func (s *Service) handleLogout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(SessionCookieName); err == nil && c.Value != "" {
		if err := s.Logout(r.Context(), HashSessionToken(c.Value)); err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "logout_failed", "退出登录失败，请稍后重试")
			return
		}
	}
	s.clearSessionCookie(w, r)
	httpx.WriteOK(w, map[string]any{"ok": true})
}

func (s *Service) handleMe(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	sess := SessionFromContext(r.Context())
	if sess == nil {
		httpx.WriteOK(w, map[string]any{
			"ok":            true,
			"authenticated": false,
			"user":          nil,
		})
		return
	}
	httpx.WriteOK(w, map[string]any{
		"ok":            true,
		"authenticated": true,
		"user":          sess.User,
	})
}

func (s *Service) handleListSessions(w http.ResponseWriter, r *http.Request) {
	sess := SessionFromContext(r.Context())
	sessions, err := s.ListSessions(r.Context(), sess.User.ID, sess.TokenHash)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "读取设备会话失败")
		return
	}
	httpx.WriteOK(w, map[string]any{
		"ok":       true,
		"sessions": sessions,
	})
}

func (s *Service) handleRevokeSession(w http.ResponseWriter, r *http.Request) {
	sess := SessionFromContext(r.Context())
	id := r.PathValue("id")
	if err := s.RevokeSession(r.Context(), sess.User.ID, id); err != nil {
		if errors.Is(err, ErrSessionNotFound) {
			httpx.WriteError(w, http.StatusNotFound, "not_found", err.Error())
			return
		}
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "吊销会话失败")
		return
	}
	httpx.WriteOK(w, map[string]any{"ok": true})
}

func (s *Service) handleChangePassword(w http.ResponseWriter, r *http.Request) {
	sess := SessionFromContext(r.Context())
	var req struct {
		CurrentPassword string `json:"currentPassword"`
		NewPassword     string `json:"newPassword"`
	}
	if err := httpx.DecodeJSON(w, r, &req, 16*1024); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}
	ip := s.ipExtract.ClientIP(r)
	newTok, err := s.ChangePassword(r.Context(), sess.User.ID, req.CurrentPassword, req.NewPassword, r.UserAgent(), ip)
	if err != nil {
		switch {
		case errors.Is(err, ErrAuthBusy):
			writeAuthBusy(w)
		case errors.Is(err, ErrInvalidPassword):
			httpx.WriteError(w, http.StatusBadRequest, "validation_error", err.Error())
		case errors.Is(err, ErrInvalidCreds):
			httpx.WriteError(w, http.StatusUnauthorized, "invalid_credentials", "当前密码错误")
		default:
			httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "修改密码失败")
		}
		return
	}
	s.setSessionCookie(w, r, newTok)
	httpx.WriteOK(w, map[string]any{"ok": true})
}
