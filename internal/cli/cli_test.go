package cli

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"sizheng/internal/auth"
)

func TestFullServerAndLiveCLIOperations(t *testing.T) {
	ctx := context.Background()
	tmp := t.TempDir()
	dbPath := filepath.Join(tmp, "sizheng.db")
	sockPath := filepath.Join(tmp, "admin.sock")
	webDir := filepath.Join(tmp, "web")
	if err := os.MkdirAll(webDir, 0o755); err != nil {
		t.Fatalf("mkdir web: %v", err)
	}
	if err := os.WriteFile(filepath.Join(webDir, "index.html"), []byte("<!doctype html><html><body>sizheng</body></html>"), 0o644); err != nil {
		t.Fatalf("write index.html: %v", err)
	}

	// Use real packed data/built if present so manifest/telemetry/vault_deks are tested end-to-end!
	dataDir := filepath.Join("..", "..", "data", "built")
	if _, err := os.Stat(filepath.Join(dataDir, "manifest.json")); err != nil {
		dataDir = ""
	}

	app, err := NewAppServer(ctx, ServerConfig{
		Host:      "127.0.0.1",
		Port:      0,
		DBPath:    dbPath,
		DataDir:   dataDir,
		WebDir:    webDir,
		AdminSock: sockPath,
	})
	if err != nil {
		t.Fatalf("NewAppServer failed: %v", err)
	}
	defer func() { _ = app.Close(context.Background()) }()

	ts := httptest.NewServer(app.Handler)
	defer ts.Close()

	// 1. Healthz returns 200 OK
	resp, err := http.Get(ts.URL + "/healthz")
	if err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("healthz failed: resp=%v err=%v", resp, err)
	}
	_ = resp.Body.Close()

	// 2. Manifest returns 200 OK with live courses
	mResp, err := http.Get(ts.URL + "/api/v1/manifest")
	if err != nil || mResp.StatusCode != http.StatusOK {
		t.Fatalf("manifest failed: resp=%v err=%v", mResp, err)
	}
	_ = mResp.Body.Close()

	// 3. CLI `user create` + `vault add` + `backup` run LIVE against the running server without SQLITE_BUSY!
	if err := Run([]string{"user", "create", "cliuser", "--password", "Password123", "--db", dbPath, "--admin-sock", sockPath}); err != nil {
		t.Fatalf("cli user create failed: %v", err)
	}
	// Login via HTTP to populate session LRU cache
	loginReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/v1/auth/login", bytes.NewBufferString(`{"username":"cliuser","password":"Password123"}`))
	loginReq.Header.Set("Content-Type", "application/json")
	loginResp, err := http.DefaultClient.Do(loginReq)
	if err != nil || loginResp.StatusCode != http.StatusOK {
		t.Fatalf("login failed: %v %v", loginResp, err)
	}
	var sessCookie *http.Cookie
	for _, c := range loginResp.Cookies() {
		if c.Name == auth.SessionCookieName {
			sessCookie = c
		}
	}
	_ = loginResp.Body.Close()
	if sessCookie == nil {
		t.Fatal("missing session cookie")
	}

	// Verify /api/v1/admin/settings is 403 before CLI role promotion
	admReq1, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/v1/admin/settings", nil)
	admReq1.AddCookie(sessCookie)
	admResp1, _ := http.DefaultClient.Do(admReq1)
	if admResp1.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 before CLI role promotion, got %d", admResp1.StatusCode)
	}
	_ = admResp1.Body.Close()

	// Live CLI `user role cliuser admin` invalidates running server's session cache via control endpoint!
	if err := Run([]string{"user", "role", "cliuser", "admin", "--db", dbPath, "--admin-sock", sockPath}); err != nil {
		t.Fatalf("cli user role failed: %v", err)
	}
	admReq2, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/v1/admin/settings", nil)
	admReq2.AddCookie(sessCookie)
	admResp2, _ := http.DefaultClient.Do(admReq2)
	if admResp2.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 immediately after live CLI role promotion, got %d", admResp2.StatusCode)
	}
	_ = admResp2.Body.Close()

	// Seed DEKs explicitly so the test does not depend on gitignored local data/built/vault_deks.json.
	if err := app.Vault.UpsertKey(ctx, "mayuan", base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0x11}, 64)), "h1"); err != nil {
		t.Fatalf("seed mayuan DEK: %v", err)
	}
	if err := app.Vault.UpsertKey(ctx, "xigai", base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0x22}, 64)), "h2"); err != nil {
		t.Fatalf("seed xigai DEK: %v", err)
	}

	// Live CLI `vault add` + HTTP `/api/v1/vault/unlock`
	if err := Run([]string{"vault", "add", "LIVE2026", "--scope", "all", "--label", "test", "--db", dbPath, "--admin-sock", sockPath}); err != nil {
		t.Fatalf("cli vault add failed: %v", err)
	}
	unlockResp, err := http.Post(ts.URL+"/api/v1/vault/unlock", "application/json", bytes.NewBufferString(`{"passcode":"LIVE2026"}`))
	if err != nil || unlockResp.StatusCode != http.StatusOK {
		t.Fatalf("vault unlock failed: resp=%v err=%v", unlockResp, err)
	}
	var unlockBody struct {
		OK      bool              `json:"ok"`
		RawKeys map[string]string `json:"rawKeys"`
	}
	_ = json.NewDecoder(unlockResp.Body).Decode(&unlockBody)
	_ = unlockResp.Body.Close()
	if !unlockBody.OK || len(unlockBody.RawKeys) < 2 {
		t.Fatalf("expected ok=true and >=2 rawKeys on vault unlock, got %+v", unlockBody)
	}

	// Live CLI `backup` via VACUUM INTO while server is running
	bakPath := filepath.Join(tmp, "live-backup.db")
	if err := Run([]string{"backup", bakPath, "--db", dbPath}); err != nil {
		t.Fatalf("cli backup failed: %v", err)
	}
	if info, err := os.Stat(bakPath); err != nil || info.Size() == 0 {
		t.Fatalf("backup file invalid: info=%v err=%v", info, err)
	}

	// Live CLI `user ban` immediately revokes running server session!
	if err := Run([]string{"user", "ban", "cliuser", "--db", dbPath, "--admin-sock", sockPath}); err != nil {
		t.Fatalf("cli user ban failed: %v", err)
	}
	admReq3, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/v1/admin/settings", nil)
	admReq3.AddCookie(sessCookie)
	admResp3, _ := http.DefaultClient.Do(admReq3)
	if admResp3.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 immediately after live CLI ban, got %d", admResp3.StatusCode)
	}
	_ = admResp3.Body.Close()
}

func TestVaultImportDEKsLiveAndDBDirAutoload(t *testing.T) {
	ctx := context.Background()
	tmp := t.TempDir()
	dbPath := filepath.Join(tmp, "sizheng.db")
	sockPath := filepath.Join(tmp, "admin.sock")

	// 1. Server starts cleanly WITHOUT any vault_deks.json present
	app, err := NewAppServer(ctx, ServerConfig{
		Host:      "127.0.0.1",
		Port:      0,
		DBPath:    dbPath,
		AdminSock: sockPath,
	})
	if err != nil {
		t.Fatalf("NewAppServer without vault_deks failed: %v", err)
	}
	defer func() { _ = app.Close(context.Background()) }()

	ts := httptest.NewServer(app.Handler)
	defer ts.Close()

	// Add passcode + import private DEKs live via CLI
	if err := Run([]string{"vault", "add", "DEKTEST99", "--scope", "all", "--db", dbPath, "--admin-sock", sockPath}); err != nil {
		t.Fatalf("vault add failed: %v", err)
	}
	dekFile := filepath.Join(tmp, "private_deks.json")
	myKey := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0x11}, 64))
	xgKey := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0x22}, 64))
	dekJSON := `{"generatedAt":"2026-12-20T00:00:00Z","keys":{"mayuan":{"courseId":"mayuan","rawKeyB64":"` + myKey + `","vaultHash":"h1"},"xigai":{"courseId":"xigai","rawKeyB64":"` + xgKey + `","vaultHash":"h2"}}}`
	if err := os.WriteFile(dekFile, []byte(dekJSON), 0o600); err != nil {
		t.Fatalf("write dek file: %v", err)
	}
	if err := Run([]string{"vault", "import-deks", dekFile, "--db", dbPath, "--admin-sock", sockPath}); err != nil {
		t.Fatalf("vault import-deks failed: %v", err)
	}

	// Running server immediately serves the newly imported DEKs without restart!
	resp, err := http.Post(ts.URL+"/api/v1/vault/unlock", "application/json", bytes.NewBufferString(`{"passcode":"DEKTEST99"}`))
	if err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("unlock after live import-deks failed: resp=%v err=%v", resp, err)
	}
	var body struct {
		OK      bool              `json:"ok"`
		RawKeys map[string]string `json:"rawKeys"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&body)
	_ = resp.Body.Close()
	if !body.OK || body.RawKeys["mayuan"] != myKey || body.RawKeys["xigai"] != xgKey {
		t.Fatalf("expected live-imported DEKs, got %+v", body)
	}

	// 2. Startup auto-loads <dir-of-db>/vault_deks.json (persists across upgrades)
	tmp2 := t.TempDir()
	db2 := filepath.Join(tmp2, "sizheng.db")
	if err := os.WriteFile(filepath.Join(tmp2, "vault_deks.json"), []byte(dekJSON), 0o600); err != nil {
		t.Fatalf("write db-dir vault_deks.json: %v", err)
	}
	app2, err := NewAppServer(ctx, ServerConfig{
		Host:   "127.0.0.1",
		Port:   0,
		DBPath: db2,
	})
	if err != nil {
		t.Fatalf("NewAppServer db-dir autoload failed: %v", err)
	}
	defer func() { _ = app2.Close(context.Background()) }()
	if _, err := app2.Vault.CreatePasscode(ctx, "AUTO2026", "all", "", 0, nil, nil); err != nil {
		t.Fatalf("create passcode: %v", err)
	}
	res, err := app2.Vault.Unlock(ctx, "AUTO2026", "", 0)
	if err != nil || res.RawKeys["mayuan"] != myKey {
		t.Fatalf("expected db-dir vault_deks.json auto-loaded, got res=%+v err=%v", res, err)
	}
}
