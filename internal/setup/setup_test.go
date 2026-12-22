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

func TestSetupOneTimeTokenEnforcementAndMasking(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "tok.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	cfgPath := filepath.Join(t.TempDir(), "config.env")
	svc := NewService(cfgPath, true, RuntimeCallbacks{
		CurrentState: func(ctx context.Context) (CurrentRawState, *store.Store) {
			return CurrentRawState{
				DBDriver:   "mysql",
				MySQLDSN:   "secretuser:secretpw@tcp(10.20.30.40:3306)/prod",
				SQLitePath: "/secret/path.db",
			}, st
		},
	})
	tok := svc.SetupToken()
	if len(tok) != 16 {
		t.Fatalf("expected 16-char generated setup token, got %q", tok)
	}
	mux := http.NewServeMux()
	svc.RegisterRoutes(mux)

	// 1. GET /status without token masks host/path/user
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/setup/status", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on status, got %d", rec.Code)
	}
	var stResp struct {
		TokenRequired bool                  `json:"tokenRequired"`
		Current       CurrentConfigSnapshot `json:"current"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &stResp); err != nil {
		t.Fatal(err)
	}
	if !stResp.TokenRequired || stResp.Current.MySQLHost == "10.20.30.40" || stResp.Current.SQLitePath == "/secret/path.db" {
		t.Fatalf("expected tokenRequired=true and masked config, got %+v", stResp)
	}

	// 2. GET /status with valid X-Setup-Token reveals sanitized config
	reqAuth := httptest.NewRequest(http.MethodGet, "/api/v1/setup/status", nil)
	reqAuth.Header.Set("X-Setup-Token", strings.ToLower(tok))
	recAuth := httptest.NewRecorder()
	mux.ServeHTTP(recAuth, reqAuth)
	if err := json.Unmarshal(recAuth.Body.Bytes(), &stResp); err != nil {
		t.Fatal(err)
	}
	if stResp.Current.MySQLHost != "10.20.30.40" {
		t.Fatalf("expected unmasked host with valid token, got %+v", stResp)
	}

	// 3. POST /test without or wrong token returns 403 invalid_setup_token
	for _, body := range []string{`{"dbDriver":"sqlite"}`, `{"dbDriver":"sqlite","setupToken":"WRONG"}`} {
		r := httptest.NewRequest(http.MethodPost, "/api/v1/setup/test", strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for body %s, got %d: %s", body, w.Code, w.Body.String())
		}
	}

	// 4. POST /test with valid token succeeds (200)
	okReq := httptest.NewRequest(http.MethodPost, "/api/v1/setup/test",
		strings.NewReader(`{"dbDriver":"sqlite","sqlitePath":"`+filepath.ToSlash(st.Path)+`","setupToken":"`+tok+`"}`))
	okReq.Header.Set("Content-Type", "application/json")
	okRec := httptest.NewRecorder()
	mux.ServeHTTP(okRec, okReq)
	if okRec.Code != http.StatusOK {
		t.Fatalf("expected 200 with valid token, got %d: %s", okRec.Code, okRec.Body.String())
	}
}
