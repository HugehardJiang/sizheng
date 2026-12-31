package auth

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"sizheng/internal/httpx"
	"sizheng/internal/store"
)

func newTestAuthService(t *testing.T) (*Service, *store.Store) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	svc := NewService(st, httpx.DefaultIPExtractor())
	svc.fastHashForTest = true
	return svc, st
}

func TestAuthLifecycleAndSecurityInvariants(t *testing.T) {
	svc, _ := newTestAuthService(t)
	mux := http.NewServeMux()
	svc.RegisterRoutes(mux)

	// 1. Register regular user (even if request tries to inject "role":"admin", must ignore!)
	regBody := `{"username":"alice","password":"Password123","displayName":"Alice","role":"admin"}`
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/register", bytes.NewBufferString(regBody))
	req.RemoteAddr = "198.51.100.5:1234"
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("register status %d: %s", rec.Code, rec.Body.String())
	}
	var regResp struct {
		OK   bool    `json:"ok"`
		User UserDTO `json:"user"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &regResp); err != nil {
		t.Fatalf("unmarshal register: %v", err)
	}
	if !regResp.OK || regResp.User.Role != "user" {
		t.Fatalf("expected role='user', got %+v", regResp.User)
	}

	cookies := rec.Result().Cookies()
	var sessCookie *http.Cookie
	for _, c := range cookies {
		if c.Name == SessionCookieName {
			sessCookie = c
		}
	}
	if sessCookie == nil || !sessCookie.HttpOnly || sessCookie.SameSite != http.SameSiteLaxMode {
		t.Fatalf("expected HttpOnly SameSite=Lax session cookie, got %+v", sessCookie)
	}

	// 2. GET /api/v1/auth/me with cookie
	meReq := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil)
	meReq.AddCookie(sessCookie)
	meRec := httptest.NewRecorder()
	mux.ServeHTTP(meRec, meReq)
	if meRec.Code != http.StatusOK {
		t.Fatalf("me status %d", meRec.Code)
	}
	var meResp struct {
		Authenticated bool     `json:"authenticated"`
		User          *UserDTO `json:"user"`
	}
	_ = json.Unmarshal(meRec.Body.Bytes(), &meResp)
	if !meResp.Authenticated || meResp.User == nil || meResp.User.Username != "alice" {
		t.Fatalf("unexpected /me: %+v", meResp)
	}

	// 3. RequireAdmin rejects regular user
	adminHit := false
	adminH := svc.RequireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		adminHit = true
		w.WriteHeader(http.StatusOK)
	}))
	aReq := httptest.NewRequest(http.MethodGet, "/admin-test", nil)
	aReq.AddCookie(sessCookie)
	aRec := httptest.NewRecorder()
	adminH.ServeHTTP(aRec, aReq)
	if aRec.Code != http.StatusForbidden || adminHit {
		t.Fatalf("expected 403 for regular user on RequireAdmin, got %d", aRec.Code)
	}

	// 4. Change password revokes old session immediately
	pwReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/password", bytes.NewBufferString(`{"currentPassword":"Password123","newPassword":"NewPassword456"}`))
	pwReq.AddCookie(sessCookie)
	pwRec := httptest.NewRecorder()
	mux.ServeHTTP(pwRec, pwReq)
	if pwRec.Code != http.StatusOK {
		t.Fatalf("change password failed %d: %s", pwRec.Code, pwRec.Body.String())
	}

	// Old cookie must now be rejected (cache invalidated!)
	oldMeReq := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil)
	oldMeReq.AddCookie(sessCookie)
	oldMeRec := httptest.NewRecorder()
	mux.ServeHTTP(oldMeRec, oldMeReq)
	_ = json.Unmarshal(oldMeRec.Body.Bytes(), &meResp)
	if meResp.Authenticated {
		t.Fatal("expected old session cookie to be invalidated after password change")
	}

	// 5. CLI-only role elevation works and immediately invalidates cache
	ctx := context.Background()
	if _, err := svc.SetRoleCLI(ctx, "alice", "admin"); err != nil {
		t.Fatalf("SetRoleCLI failed: %v", err)
	}

	// New cookie from password change should now see role == "admin"
	var newCookie *http.Cookie
	for _, c := range pwRec.Result().Cookies() {
		if c.Name == SessionCookieName {
			newCookie = c
		}
	}
	aReq2 := httptest.NewRequest(http.MethodGet, "/admin-test", nil)
	aReq2.AddCookie(newCookie)
	aRec2 := httptest.NewRecorder()
	adminH.ServeHTTP(aRec2, aReq2)
	if aRec2.Code != http.StatusOK || !adminHit {
		t.Fatalf("expected 200 after CLI role elevation, got %d", aRec2.Code)
	}

	// 6. Web AdminSetBanned refuses to ban an admin account
	if err := svc.AdminSetBanned(ctx, regResp.User.ID, true); err != ErrForbiddenAdminOp {
		t.Fatalf("expected ErrForbiddenAdminOp banning admin via web API, got %v", err)
	}

	// 7. CLI ban immediately kicks session out
	if _, err := svc.SetBannedByUsernameCLI(ctx, "alice", true); err != nil {
		t.Fatalf("CLI ban failed: %v", err)
	}
	bannedReq := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil)
	bannedReq.AddCookie(newCookie)
	bannedRec := httptest.NewRecorder()
	mux.ServeHTTP(bannedRec, bannedReq)
	_ = json.Unmarshal(bannedRec.Body.Bytes(), &meResp)
	if meResp.Authenticated {
		t.Fatal("expected banned user's session to be revoked immediately")
	}
}

func TestInvalidateLocalCachesEvictOnlyL1(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "local_cache.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	svc := NewService(st, httpx.DefaultIPExtractor())
	sess := AuthSession{
		TokenHash: "hash-a",
		ExpiresAt: time.Now().Add(time.Hour).UnixMilli(),
		User:      UserDTO{ID: 42, Username: "alice", Role: "user"},
	}
	svc.cache.Set(sess.TokenHash, sess)
	if _, ok := svc.cache.Get("hash-a"); !ok {
		t.Fatal("expected cached session before local eviction")
	}
	svc.InvalidateLocalTokenCache("hash-a")
	if _, ok := svc.cache.Get("hash-a"); ok {
		t.Fatal("expected token evicted by InvalidateLocalTokenCache")
	}

	svc.cache.Set(sess.TokenHash, sess)
	svc.InvalidateLocalUserCache(42)
	if _, ok := svc.cache.Get("hash-a"); ok {
		t.Fatal("expected user session evicted by InvalidateLocalUserCache")
	}
}

func TestLookupSessionFreshAndRequireAdminBypassStaleCache(t *testing.T) {
	ctx := context.Background()
	svc, st := newTestAuthService(t)
	adm, err := svc.CreateUserCLI(ctx, "freshadm", "Password123", "Adm", "", "admin")
	if err != nil {
		t.Fatal(err)
	}
	_, rawTok, err := svc.Login(ctx, "freshadm", "Password123", "test", "127.0.0.0/24")
	if err != nil {
		t.Fatal(err)
	}

	// Warm L1 cache with role=admin
	if s, err := svc.LookupSession(ctx, rawTok); err != nil || s == nil || s.User.Role != "admin" {
		t.Fatalf("expected cached admin session, got s=%+v err=%v", s, err)
	}

	// Simulate stale cache after DB demotion (bypassing cache invalidation as if Redis DEL failed).
	if _, err := st.WriteDB.ExecContext(ctx, `UPDATE users SET role = 'user' WHERE id = ?`, adm.ID); err != nil {
		t.Fatal(err)
	}

	handler := svc.RequireAdmin(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	req := httptest.NewRequest(http.MethodGet, "/admin", nil)
	req.AddCookie(&http.Cookie{Name: SessionCookieName, Value: rawTok})
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected RequireAdmin to reject demoted admin via DB lookup (403), got %d", rec.Code)
	}

	// Simulate DB ban bypassing cache invalidation: LookupSessionFresh returns nil.
	if _, err := st.WriteDB.ExecContext(ctx, `UPDATE users SET banned = 1 WHERE id = ?`, adm.ID); err != nil {
		t.Fatal(err)
	}
	fresh, err := svc.LookupSessionFresh(ctx, rawTok)
	if err != nil || fresh != nil {
		t.Fatalf("expected LookupSessionFresh to return nil for banned user, got fresh=%+v err=%v", fresh, err)
	}
}
