package admin

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"testing"

	"sizheng/internal/auth"
	"sizheng/internal/community"
	"sizheng/internal/errata"
	"sizheng/internal/httpx"
	"sizheng/internal/store"
	"sizheng/internal/vault"
)

func TestAdminWorkbenchSecurityAndEndpoints(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "admin.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	ipEx := httpx.DefaultIPExtractor()
	authSvc := auth.NewService(st, ipEx)
	commSvc := community.NewService(st, community.NewDefaultFilter())
	errSvc, err := errata.NewService(ctx, st, []string{"mayuan", "xigai"})
	if err != nil {
		t.Fatalf("new errata: %v", err)
	}
	vaultSvc, err := vault.NewService(ctx, st, "test-secret")
	if err != nil {
		t.Fatalf("new vault: %v", err)
	}

	mux := http.NewServeMux()
	authSvc.RegisterRoutes(mux)
	errSvc.RegisterRoutes(mux, authSvc)
	NewHandler(st, authSvc, commSvc, errSvc, vaultSvc).RegisterRoutes(mux)

	// Seed admin via CLI and regular student via CLI
	if _, err := authSvc.CreateUserCLI(ctx, "boss", "AdminPass123", "Boss", "", "admin"); err != nil {
		t.Fatalf("create admin: %v", err)
	}
	student, err := authSvc.CreateUserCLI(ctx, "stu01", "StudentPass1", "Stu", "", "user")
	if err != nil {
		t.Fatalf("create student: %v", err)
	}

	// Login as student -> admin route must 403
	_, stuTok, err := authSvc.Login(ctx, "stu01", "StudentPass1", "ua", "127.0.0.1")
	if err != nil {
		t.Fatalf("student login: %v", err)
	}
	reqForbidden := httptest.NewRequest(http.MethodGet, "/api/v1/admin/settings", nil)
	reqForbidden.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: stuTok})
	recForbidden := httptest.NewRecorder()
	mux.ServeHTTP(recForbidden, reqForbidden)
	if recForbidden.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for student on /admin/settings, got %d", recForbidden.Code)
	}

	vkStuReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/vault/keys", nil)
	vkStuReq.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: stuTok})
	vkStuRec := httptest.NewRecorder()
	mux.ServeHTTP(vkStuRec, vkStuReq)
	if vkStuRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for student on /admin/vault/keys, got %d", vkStuRec.Code)
	}

	stuStatsReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/stats", nil)
	stuStatsReq.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: stuTok})
	stuStatsRec := httptest.NewRecorder()
	mux.ServeHTTP(stuStatsRec, stuStatsReq)
	if stuStatsRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for student on /admin/stats, got %d", stuStatsRec.Code)
	}

	// Login as admin -> update settings, create passcode, upsert patch, ban student
	_, admTok, err := authSvc.Login(ctx, "boss", "AdminPass123", "ua", "127.0.0.1")
	if err != nil {
		t.Fatalf("admin login: %v", err)
	}
	admCookie := &http.Cookie{Name: auth.SessionCookieName, Value: admTok}

	// Update settings
	setReq := httptest.NewRequest(http.MethodPatch, "/api/v1/admin/settings", bytes.NewBufferString(`{"auditMode":"strict","legacyXigaiUrl":"http://127.0.0.1:17891"}`))
	setReq.AddCookie(admCookie)
	setRec := httptest.NewRecorder()
	mux.ServeHTTP(setRec, setReq)
	if setRec.Code != http.StatusOK {
		t.Fatalf("update settings failed: %d %s", setRec.Code, setRec.Body.String())
	}

	// Create vault passcode
	vpReq := httptest.NewRequest(http.MethodPost, "/api/v1/admin/vault/passcodes", bytes.NewBufferString(`{"code":"SPRINT2026","scope":"all","label":"期末冲刺"}`))
	vpReq.AddCookie(admCookie)
	vpRec := httptest.NewRecorder()
	mux.ServeHTTP(vpRec, vpReq)
	if vpRec.Code != http.StatusCreated {
		t.Fatalf("create passcode failed: %d %s", vpRec.Code, vpRec.Body.String())
	}

	// Upsert live patch
	pReq := httptest.NewRequest(http.MethodPost, "/api/v1/admin/patches", bytes.NewBufferString(`{"courseId":"mayuan","questionId":"mayuan:q-5","fields":{"explanation":"修正后的权威解析"}}`))
	pReq.AddCookie(admCookie)
	pRec := httptest.NewRecorder()
	mux.ServeHTTP(pRec, pReq)
	if pRec.Code != http.StatusOK {
		t.Fatalf("upsert patch failed: %d %s", pRec.Code, pRec.Body.String())
	}

	// Ban regular student succeeds
	banReq := httptest.NewRequest(http.MethodPost, "/api/v1/admin/users/"+strconv.FormatInt(student.ID, 10)+"/ban", bytes.NewBufferString(`{"banned":true}`))
	banReq.AddCookie(admCookie)
	banRec := httptest.NewRecorder()
	mux.ServeHTTP(banRec, banReq)
	if banRec.Code != http.StatusOK {
		t.Fatalf("ban student failed: %d %s", banRec.Code, banRec.Body.String())
	}

	// Verify there is NO role elevation route (404/405)
	elevReq := httptest.NewRequest(http.MethodPost, "/api/v1/admin/users/"+strconv.FormatInt(student.ID, 10)+"/role", bytes.NewBufferString(`{"role":"admin"}`))
	elevReq.AddCookie(admCookie)
	elevRec := httptest.NewRecorder()
	mux.ServeHTTP(elevRec, elevReq)
	if elevRec.Code != http.StatusNotFound && elevRec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("role promotion route MUST NOT exist, got %d", elevRec.Code)
	}

	// Verify settings persisted
	getSetReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/settings", nil)
	getSetReq.AddCookie(admCookie)
	getSetRec := httptest.NewRecorder()
	mux.ServeHTTP(getSetRec, getSetReq)
	var sResp struct {
		Settings struct {
			AuditMode      string `json:"auditMode"`
			LegacyXigaiURL string `json:"legacyXigaiUrl"`
		} `json:"settings"`
	}
	_ = json.Unmarshal(getSetRec.Body.Bytes(), &sResp)
	if sResp.Settings.AuditMode != "strict" || sResp.Settings.LegacyXigaiURL != "http://127.0.0.1:17891" {
		t.Fatalf("unexpected settings: %+v", sResp)
	}

	// Vault DEK key status & import endpoints (admin only)
	vkGetReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/vault/keys", nil)
	vkGetReq.AddCookie(admCookie)
	vkGetRec := httptest.NewRecorder()
	mux.ServeHTTP(vkGetRec, vkGetReq)
	if vkGetRec.Code != http.StatusOK || vkGetRec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("unexpected GET /admin/vault/keys: code=%d cc=%q body=%s", vkGetRec.Code, vkGetRec.Header().Get("Cache-Control"), vkGetRec.Body.String())
	}

	badImpReq := httptest.NewRequest(http.MethodPost, "/api/v1/admin/vault/keys/import", bytes.NewBufferString(`{"keys":{"mayuan":{"rawKeyB64":"bad"}}}`))
	badImpReq.AddCookie(admCookie)
	badImpRec := httptest.NewRecorder()
	mux.ServeHTTP(badImpRec, badImpReq)
	if badImpRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on invalid DEK import, got %d %s", badImpRec.Code, badImpRec.Body.String())
	}

	myKey := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0x44}, 64))
	xgKey := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0x55}, 64))
	goodBody := `{"keys":{"mayuan":{"courseId":"mayuan","rawKeyB64":"` + myKey + `","vaultHash":"h1"},"xigai":{"courseId":"xigai","rawKeyB64":"` + xgKey + `","vaultHash":"h2"}}}`
	goodImpReq := httptest.NewRequest(http.MethodPost, "/api/v1/admin/vault/keys/import", bytes.NewBufferString(goodBody))
	goodImpReq.AddCookie(admCookie)
	goodImpRec := httptest.NewRecorder()
	mux.ServeHTTP(goodImpRec, goodImpReq)
	if goodImpRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on valid DEK import, got %d %s", goodImpRec.Code, goodImpRec.Body.String())
	}
	if bytes.Contains(goodImpRec.Body.Bytes(), []byte(myKey)) || bytes.Contains(goodImpRec.Body.Bytes(), []byte(xgKey)) {
		t.Fatalf("import response leaked raw DEK: %s", goodImpRec.Body.String())
	}

	// Analytics stats endpoint: admin 200 with KPIs + 14-day trend + courses
	admStatsReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/stats?refresh=1", nil)
	admStatsReq.AddCookie(admCookie)
	admStatsRec := httptest.NewRecorder()
	mux.ServeHTTP(admStatsRec, admStatsReq)
	if admStatsRec.Code != http.StatusOK || admStatsRec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("expected 200 no-store on /admin/stats, got code=%d cc=%q body=%s", admStatsRec.Code, admStatsRec.Header().Get("Cache-Control"), admStatsRec.Body.String())
	}
	var stResp struct {
		OK    bool              `json:"ok"`
		Stats DashboardStatsDTO `json:"stats"`
	}
	if err := json.Unmarshal(admStatsRec.Body.Bytes(), &stResp); err != nil {
		t.Fatalf("unmarshal stats: %v", err)
	}
	if !stResp.OK || stResp.Stats.Users.Total != 2 || len(stResp.Stats.DailyTrend) != 14 || len(stResp.Stats.Courses) < 2 {
		t.Fatalf("unexpected stats payload: %+v", stResp.Stats)
	}
}
