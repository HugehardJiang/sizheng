package setup

import (
	"errors"
	"net/http"

	"sizheng/internal/httpx"
)

// RegisterRoutes mounts /api/v1/setup/* endpoints. Every endpoint strictly returns 404 when locked.
func (s *Service) RegisterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/setup/status", s.handleStatus)
	mux.HandleFunc("POST /api/v1/setup/test", s.handleTest)
	mux.HandleFunc("POST /api/v1/setup/apply", s.handleApply)
}

func (s *Service) requireOpen(w http.ResponseWriter) bool {
	w.Header().Set("Cache-Control", "no-store")
	if !s.IsOpen() {
		httpx.WriteError(w, http.StatusNotFound, "setup_locked", ErrSetupLocked.Error())
		return false
	}
	return true
}

func (s *Service) requireToken(w http.ResponseWriter, r *http.Request, bodyToken string) bool {
	if !s.RequiresToken() {
		return true
	}
	tok := r.Header.Get("X-Setup-Token")
	if tok == "" {
		tok = bodyToken
	}
	if !s.VerifyToken(tok) {
		httpx.WriteError(w, http.StatusForbidden, "invalid_setup_token", ErrInvalidSetupToken.Error())
		return false
	}
	return true
}

func (s *Service) handleStatus(w http.ResponseWriter, r *http.Request) {
	if !s.requireOpen(w) {
		return
	}
	snap, err := s.Status(r.Context())
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "读取初始化配置状态失败")
		return
	}
	tokenReq := s.RequiresToken()
	if tokenReq && !s.VerifyToken(r.Header.Get("X-Setup-Token")) {
		// Mask existing hosts/paths/users until the operator supplies the one-time setup token.
		snap = CurrentConfigSnapshot{
			DBDriver:      "sqlite",
			MySQLHost:     "127.0.0.1",
			MySQLPort:     3306,
			MySQLDatabase: "sizheng",
			RedisHost:     "127.0.0.1",
			RedisPort:     6379,
			RedisDB:       0,
			HasAdmin:      snap.HasAdmin,
		}
	}
	httpx.WriteOK(w, map[string]any{
		"ok":            true,
		"needsSetup":    true,
		"tokenRequired": tokenReq,
		"current":       snap,
	})
}

func (s *Service) handleTest(w http.ResponseWriter, r *http.Request) {
	if !s.requireOpen(w) {
		return
	}
	var req SetupRequest
	if err := httpx.DecodeJSON(w, r, &req, 32*1024); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}
	if !s.requireToken(w, r, req.SetupToken) {
		return
	}
	dbRes, redisRes := s.TestConnection(r.Context(), req)
	httpx.WriteOK(w, map[string]any{
		"ok":    dbRes.OK && redisRes.OK,
		"db":    dbRes,
		"redis": redisRes,
	})
}

func (s *Service) handleApply(w http.ResponseWriter, r *http.Request) {
	if !s.requireOpen(w) {
		return
	}
	var req SetupRequest
	if err := httpx.DecodeJSON(w, r, &req, 32*1024); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}
	if !s.requireToken(w, r, req.SetupToken) {
		return
	}
	outcome, err := s.Apply(r.Context(), req)
	if err != nil {
		if errors.Is(err, ErrSetupLocked) {
			httpx.WriteError(w, http.StatusNotFound, "setup_locked", err.Error())
			return
		}
		httpx.WriteError(w, http.StatusBadRequest, "setup_apply_failed", err.Error())
		return
	}
	httpx.WriteOK(w, map[string]any{
		"ok":                   true,
		"locked":               true,
		"dbDriver":             outcome.DBDriver,
		"redisEnabled":         outcome.RedisEnabled,
		"adminCreated":         outcome.AdminCreated,
		"vaultPasscodeCreated": outcome.VaultPasscodeCreated,
		"message":              "配置已生效并热切换，Web 初始化入口已自动锁定",
	})
}
