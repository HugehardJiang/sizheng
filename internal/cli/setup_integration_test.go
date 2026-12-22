package cli

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"sizheng/internal/auth"
	"sizheng/internal/setup"
)

func TestSetupWizardHotSwapResetAndAdminBootstrapInvariant(t *testing.T) {
	ctx := context.Background()
	tmp := t.TempDir()
	dbPath := filepath.Join(tmp, "sizheng.db")
	cfgPath := filepath.Join(tmp, "config.env")
	sockPath := filepath.Join(tmp, "admin.sock")

	app, err := NewAppServer(ctx, ServerConfig{
		Host:       "127.0.0.1",
		Port:       0,
		DBPath:     dbPath,
		ConfigPath: cfgPath,
		AdminSock:  sockPath,
		SetupOpen:  true,
	})
	if err != nil {
		t.Fatalf("NewAppServer: %v", err)
	}
	defer func() { _ = app.Close(context.Background()) }()

	// 1. Manifest & healthz report needsSetup: true
	mRec := httptest.NewRecorder()
	app.Handler.ServeHTTP(mRec, httptest.NewRequest(http.MethodGet, "/api/v1/manifest", nil))
	var mBody map[string]any
	_ = json.Unmarshal(mRec.Body.Bytes(), &mBody)
	if mBody["needsSetup"] != true {
		t.Fatalf("expected manifest needsSetup=true, got %+v", mBody)
	}

	// 2. GET /api/v1/setup/status -> 200, hasAdmin=false
	stRec := httptest.NewRecorder()
	app.Handler.ServeHTTP(stRec, httptest.NewRequest(http.MethodGet, "/api/v1/setup/status", nil))
	if stRec.Code != http.StatusOK {
		t.Fatalf("setup status expected 200, got %d: %s", stRec.Code, stRec.Body.String())
	}
	var stResp struct {
		OK      bool                        `json:"ok"`
		Current setup.CurrentConfigSnapshot `json:"current"`
	}
	_ = json.Unmarshal(stRec.Body.Bytes(), &stResp)
	if !stResp.OK || stResp.Current.HasAdmin {
		t.Fatalf("expected hasAdmin=false initially, got %+v", stResp)
	}

	// Capture one-time setup token generated when SetupOpen=true
	initToken := app.Setup.SetupToken()
	if initToken == "" {
		t.Fatal("expected non-empty one-time setup token when SetupOpen=true")
	}

	// 3. POST /api/v1/setup/test without token MUST return 403
	unauthRec := httptest.NewRecorder()
	app.Handler.ServeHTTP(unauthRec, httptest.NewRequest(http.MethodPost, "/api/v1/setup/test",
		bytes.NewBufferString(`{"dbDriver":"sqlite","redisEnabled":false}`)))
	if unauthRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 without setup token, got %d: %s", unauthRec.Code, unauthRec.Body.String())
	}

	// 3b. POST /api/v1/setup/test with valid X-Setup-Token -> 200 ok=true
	testReq := httptest.NewRequest(http.MethodPost, "/api/v1/setup/test",
		bytes.NewBufferString(`{"dbDriver":"sqlite","redisEnabled":false}`))
	testReq.Header.Set("X-Setup-Token", initToken)
	testRec := httptest.NewRecorder()
	app.Handler.ServeHTTP(testRec, testReq)
	if testRec.Code != http.StatusOK {
		t.Fatalf("setup test expected 200, got %d: %s", testRec.Code, testRec.Body.String())
	}
	var testResp struct {
		OK bool `json:"ok"`
		DB struct {
			OK bool `json:"ok"`
		} `json:"db"`
	}
	_ = json.Unmarshal(testRec.Body.Bytes(), &testResp)
	if !testResp.OK || !testResp.DB.OK {
		t.Fatalf("expected setup test ok=true, got %s", testRec.Body.String())
	}

	// 4. POST /api/v1/setup/apply -> hot-swaps runtime, creates initial admin + vault passcode, locks setup!
	applyBody := `{"dbDriver":"sqlite","redisEnabled":false,"adminUsername":"initadmin","adminPassword":"AdminPass123","initialVaultCode":"WIZARD26","initialVaultScope":"all","legacyXigaiOrigin":"http://127.0.0.1:17891"}`
	apReq := httptest.NewRequest(http.MethodPost, "/api/v1/setup/apply", bytes.NewBufferString(applyBody))
	apReq.Header.Set("X-Setup-Token", initToken)
	apRec := httptest.NewRecorder()
	app.Handler.ServeHTTP(apRec, apReq)
	if apRec.Code != http.StatusOK {
		t.Fatalf("setup apply expected 200, got %d: %s", apRec.Code, apRec.Body.String())
	}
	var apResp struct {
		OK                   bool   `json:"ok"`
		Locked               bool   `json:"locked"`
		DBDriver             string `json:"dbDriver"`
		AdminCreated         bool   `json:"adminCreated"`
		VaultPasscodeCreated bool   `json:"vaultPasscodeCreated"`
	}
	_ = json.Unmarshal(apRec.Body.Bytes(), &apResp)
	if !apResp.OK || !apResp.Locked || !apResp.AdminCreated || !apResp.VaultPasscodeCreated {
		t.Fatalf("unexpected apply response: %+v", apResp)
	}

	// Verify config.env persisted SIZHENG_SETUP_LOCKED=1
	envMap, err := setup.ParseEnvFile(cfgPath)
	if err != nil || envMap["SIZHENG_SETUP_LOCKED"] != "1" {
		t.Fatalf("expected config.env SIZHENG_SETUP_LOCKED=1, got %+v err=%v", envMap, err)
	}

	// Verify ALL /api/v1/setup/* endpoints now return 404!
	lockRec := httptest.NewRecorder()
	app.Handler.ServeHTTP(lockRec, httptest.NewRequest(http.MethodGet, "/api/v1/setup/status", nil))
	if lockRec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 after apply lock, got %d", lockRec.Code)
	}

	// Verify manifest now reports needsSetup: false
	mRec2 := httptest.NewRecorder()
	app.Handler.ServeHTTP(mRec2, httptest.NewRequest(http.MethodGet, "/api/v1/manifest", nil))
	var mBody2 map[string]any
	_ = json.Unmarshal(mRec2.Body.Bytes(), &mBody2)
	if mBody2["needsSetup"] != false {
		t.Fatalf("expected manifest needsSetup=false after apply, got %+v", mBody2)
	}

	// Verify initial admin can immediately log in & reach /api/v1/admin/settings on hot-swapped runtime!
	loginRec := httptest.NewRecorder()
	app.Handler.ServeHTTP(loginRec, httptest.NewRequest(http.MethodPost, "/api/v1/auth/login",
		bytes.NewBufferString(`{"username":"initadmin","password":"AdminPass123"}`)))
	if loginRec.Code != http.StatusOK {
		t.Fatalf("initial admin login failed %d: %s", loginRec.Code, loginRec.Body.String())
	}
	var admCookie *http.Cookie
	for _, c := range loginRec.Result().Cookies() {
		if c.Name == auth.SessionCookieName {
			admCookie = c
		}
	}
	admReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/settings", nil)
	admReq.AddCookie(admCookie)
	admRec := httptest.NewRecorder()
	app.Handler.ServeHTTP(admRec, admReq)
	if admRec.Code != http.StatusOK {
		t.Fatalf("admin settings expected 200, got %d: %s", admRec.Code, admRec.Body.String())
	}

	// 5. CLI `sizheng setup reset` live-unlocks running server with ZERO restart!
	if err := Run([]string{"setup", "reset", "--config", cfgPath, "--admin-sock", sockPath, "-y"}); err != nil {
		t.Fatalf("cli setup reset failed: %v", err)
	}
	if err := Run([]string{"setup", "status", "--config", cfgPath}); err != nil {
		t.Fatalf("cli setup status failed: %v", err)
	}

	resetToken := app.Setup.SetupToken()
	if resetToken == "" || resetToken == initToken {
		t.Fatalf("expected rotated non-empty setup token after reset (init=%q reset=%q)", initToken, resetToken)
	}

	stReq2 := httptest.NewRequest(http.MethodGet, "/api/v1/setup/status", nil)
	stReq2.Header.Set("X-Setup-Token", resetToken)
	stRec2 := httptest.NewRecorder()
	app.Handler.ServeHTTP(stRec2, stReq2)
	if stRec2.Code != http.StatusOK {
		t.Fatalf("expected 200 immediately after live CLI setup reset, got %d", stRec2.Code)
	}
	var stResp2 struct {
		Current setup.CurrentConfigSnapshot `json:"current"`
	}
	_ = json.Unmarshal(stRec2.Body.Bytes(), &stResp2)
	if !stResp2.Current.HasAdmin {
		t.Fatalf("expected hasAdmin=true after reset, got %+v", stResp2.Current)
	}

	// 6. Attempt to create a SECOND admin via /api/v1/setup/apply MUST be refused (adminCreated=false)!
	apReq2 := httptest.NewRequest(http.MethodPost, "/api/v1/setup/apply",
		bytes.NewBufferString(`{"dbDriver":"sqlite","redisEnabled":false,"adminUsername":"hackeradmin","adminPassword":"HackerPass123"}`))
	apReq2.Header.Set("X-Setup-Token", resetToken)
	apRec2 := httptest.NewRecorder()
	app.Handler.ServeHTTP(apRec2, apReq2)
	if apRec2.Code != http.StatusOK {
		t.Fatalf("re-apply failed %d: %s", apRec2.Code, apRec2.Body.String())
	}
	var apResp2 struct {
		AdminCreated bool `json:"adminCreated"`
		Locked       bool `json:"locked"`
	}
	_ = json.Unmarshal(apRec2.Body.Bytes(), &apResp2)
	if apResp2.AdminCreated || !apResp2.Locked {
		t.Fatalf("SECURITY VIOLATION: expected adminCreated=false when admin already exists, got %+v", apResp2)
	}

	// Confirm hackeradmin does NOT exist
	hackLogin := httptest.NewRecorder()
	app.Handler.ServeHTTP(hackLogin, httptest.NewRequest(http.MethodPost, "/api/v1/auth/login",
		bytes.NewBufferString(`{"username":"hackeradmin","password":"HackerPass123"}`)))
	if hackLogin.Code != http.StatusUnauthorized {
		t.Fatalf("expected hackeradmin login to fail with 401, got %d", hackLogin.Code)
	}

	// Confirm CLI `setup lock` also works
	if err := Run([]string{"setup", "lock", "--config", cfgPath, "--admin-sock", sockPath}); err != nil {
		t.Fatalf("cli setup lock failed: %v", err)
	}
}
