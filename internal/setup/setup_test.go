package setup

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"sizheng/internal/store"
)

func TestEnvFileRoundTripSpecialChars(t *testing.T) {
	cfgPath := filepath.Join(t.TempDir(), "config.env")
	if err := UpdateEnvFile(cfgPath, map[string]string{
		"PORT":                   "17890",
		"HOST":                   "0.0.0.0",
		"SIZHENG_MYSQL_DSN":      "user:p'w$1&2@tcp(127.0.0.1:3306)/sizheng?tls=true&timeout=5s",
		"SIZHENG_REDIS_PASSWORD": "r'e$d&is$(cmd)",
		"SIZHENG_SETUP_LOCKED":   "1",
	}); err != nil {
		t.Fatalf("UpdateEnvFile: %v", err)
	}
	parsed, err := ParseEnvFile(cfgPath)
	if err != nil {
		t.Fatalf("ParseEnvFile: %v", err)
	}
	if parsed["PORT"] != "17890" || parsed["SIZHENG_SETUP_LOCKED"] != "1" {
		t.Fatalf("unexpected basic keys: %+v", parsed)
	}
	if parsed["SIZHENG_MYSQL_DSN"] != "user:p'w$1&2@tcp(127.0.0.1:3306)/sizheng?tls=true&timeout=5s" {
		t.Fatalf("DSN corrupted: %q", parsed["SIZHENG_MYSQL_DSN"])
	}
	if parsed["SIZHENG_REDIS_PASSWORD"] != "r'e$d&is$(cmd)" {
		t.Fatalf("Redis password corrupted: %q", parsed["SIZHENG_REDIS_PASSWORD"])
	}
}

func TestSetupLocked404AndNoPasswordLeak(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "s.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	svc := NewService(filepath.Join(t.TempDir(), "config.env"), false, RuntimeCallbacks{
		CurrentState: func(ctx context.Context) (CurrentRawState, *store.Store) {
			return CurrentRawState{
				DBDriver:      "mysql",
				SQLitePath:    st.Path,
				MySQLDSN:      "szuser:SUPER_SECRET_MYSQL_PW@tcp(10.0.0.5:3306)/sizheng",
				RedisAddr:     "10.0.0.6:6379",
				RedisPassword: "SUPER_SECRET_REDIS_PW",
				RedisDB:       2,
			}, st
		},
	})
	mux := http.NewServeMux()
	svc.RegisterRoutes(mux)

	// 1. Locked -> ALL /api/v1/setup/* MUST return 404
	for _, ep := range []struct {
		method, path string
	}{
		{http.MethodGet, "/api/v1/setup/status"},
		{http.MethodPost, "/api/v1/setup/test"},
		{http.MethodPost, "/api/v1/setup/apply"},
	} {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(ep.method, ep.path, nil))
		if rec.Code != http.StatusNotFound {
			t.Fatalf("expected 404 when locked for %s %s, got %d", ep.method, ep.path, rec.Code)
		}
		if rec.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("expected Cache-Control: no-store on %s %s", ep.method, ep.path)
		}
	}

	// 2. Unlocked -> GET /api/v1/setup/status NEVER leaks raw passwords
	svc.SetOpen(true)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/setup/status", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 when unlocked, got %d: %s", rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	if strings.Contains(body, "SUPER_SECRET_MYSQL_PW") || strings.Contains(body, "SUPER_SECRET_REDIS_PW") {
		t.Fatalf("SECURITY VIOLATION: password leaked in /api/v1/setup/status: %s", body)
	}
	var resp struct {
		OK         bool                  `json:"ok"`
		NeedsSetup bool                  `json:"needsSetup"`
		Current    CurrentConfigSnapshot `json:"current"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal status: %v", err)
	}
	if !resp.OK || !resp.NeedsSetup || resp.Current.MySQLHost != "10.0.0.5" || !resp.Current.HasMySQLPassword || !resp.Current.HasRedisPassword {
		t.Fatalf("unexpected status payload: %+v", resp)
	}
}
