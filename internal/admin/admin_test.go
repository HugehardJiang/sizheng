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
	"time"

	"sizheng/internal/auth"
	"sizheng/internal/community"
	"sizheng/internal/errata"
	"sizheng/internal/httpx"
	"sizheng/internal/store"
	syncsvc "sizheng/internal/sync"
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

func TestAdminUserDetailAndVaultFilter(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "admin_users.db"))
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

	adminUser, err := authSvc.CreateUserCLI(ctx, "boss", "AdminPass123", "Boss", "", "admin")
	if err != nil {
		t.Fatalf("create admin: %v", err)
	}
	student, err := authSvc.CreateUserCLI(ctx, "alice", "StudentPass1", "Alice", "alice@example.com", "user")
	if err != nil {
		t.Fatalf("create student: %v", err)
	}
	if _, err := authSvc.CreateUserCLI(ctx, "bob", "StudentPass2", "Bob", "", "user"); err != nil {
		t.Fatalf("create bob: %v", err)
	}

	_, stuTok, err := authSvc.Login(ctx, "alice", "StudentPass1", "MobileSafari/18", "10.0.0.0/24")
	if err != nil {
		t.Fatalf("student login: %v", err)
	}
	_, admTok, err := authSvc.Login(ctx, "boss", "AdminPass123", "DesktopChrome", "127.0.0.0/24")
	if err != nil {
		t.Fatalf("admin login: %v", err)
	}
	admCookie := &http.Cookie{Name: auth.SessionCookieName, Value: admTok}

	// Student must get 403 on user detail stats endpoint.
	forbidReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/users/"+strconv.FormatInt(student.ID, 10)+"/stats", nil)
	forbidReq.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: stuTok})
	forbidRec := httptest.NewRecorder()
	mux.ServeHTTP(forbidRec, forbidReq)
	if forbidRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for student on user stats, got %d", forbidRec.Code)
	}

	// Non-existent user must return 404.
	notFoundReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/users/999999/stats", nil)
	notFoundReq.AddCookie(admCookie)
	notFoundRec := httptest.NewRecorder()
	mux.ServeHTTP(notFoundRec, notFoundReq)
	if notFoundRec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for missing user, got %d", notFoundRec.Code)
	}

	// Seed DEK, passcode, and unlock vault as alice.
	myKey := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0x11}, 64))
	if err := vaultSvc.UpsertKey(ctx, "mayuan", myKey, "h1"); err != nil {
		t.Fatalf("upsert key: %v", err)
	}
	rawCode := "SECRET2026"
	if _, err := vaultSvc.CreatePasscode(ctx, rawCode, "mayuan", "马原押题班", 10, nil, &adminUser.ID); err != nil {
		t.Fatalf("create passcode: %v", err)
	}
	if _, err := vaultSvc.Unlock(ctx, rawCode, "mayuan", student.ID); err != nil {
		t.Fatalf("unlock vault: %v", err)
	}

	// Seed Zstd course snapshot, exam record, comment, and errata report for alice.
	nowMs := time.Now().UnixMilli()
	blob, err := syncsvc.EncodeCourseSnapshot(map[string]syncsvc.DeltaRecord{
		"mayuan:q-1": {
			Attempts:           3,
			CorrectCount:       2,
			WrongCount:         1,
			ConsecutiveCorrect: 2,
			InWrongBook:        false,
			Bookmarked:         true,
			LastAttemptAt:      nowMs,
		},
		"mayuan:q-2": {
			Attempts:           1,
			CorrectCount:       0,
			WrongCount:         1,
			ConsecutiveCorrect: 0,
			InWrongBook:        true,
			LastAttemptAt:      nowMs - 1000,
		},
	})
	if err != nil {
		t.Fatalf("encode snapshot: %v", err)
	}
	if _, err := st.WriteDB.ExecContext(ctx, `
		INSERT INTO user_course_snapshots (user_id, course_id, records_zstd, record_count, sync_seq, updated_at_ms)
		VALUES (?, 'mayuan', ?, 2, 5, ?)
	`, student.ID, blob, nowMs); err != nil {
		t.Fatalf("insert snapshot: %v", err)
	}
	if _, err := st.WriteDB.ExecContext(ctx, `
		INSERT INTO user_exam_records (user_id, exam_id, course_id, payload_json, score, created_at_ms, sync_seq)
		VALUES (?, 'exam-1', 'mayuan', '{}', 86.5, ?, 6)
	`, student.ID, nowMs); err != nil {
		t.Fatalf("insert exam: %v", err)
	}
	if _, err := st.WriteDB.ExecContext(ctx, `
		INSERT INTO question_comments (course_id, question_id, user_id, tag, content, status, like_count, created_at_ms, updated_at_ms)
		VALUES ('mayuan', 'mayuan:q-1', ?, 'mnemonic', '好记', 'approved', 4, ?, ?)
	`, student.ID, nowMs, nowMs); err != nil {
		t.Fatalf("insert comment: %v", err)
	}
	if _, err := st.WriteDB.ExecContext(ctx, `
		INSERT INTO question_reports (course_id, question_id, user_id, category, detail, status, created_at_ms)
		VALUES ('mayuan', 'mayuan:q-2', ?, 'wrong_answer', '答案有误', 'open', ?)
	`, student.ID, nowMs); err != nil {
		t.Fatalf("insert report: %v", err)
	}

	// Filter=vault must return ONLY alice with vault metadata and accurate summary.
	vaultListReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/users?filter=vault", nil)
	vaultListReq.AddCookie(admCookie)
	vaultListRec := httptest.NewRecorder()
	mux.ServeHTTP(vaultListRec, vaultListReq)
	if vaultListRec.Code != http.StatusOK || vaultListRec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("expected 200 no-store on filter=vault, got %d %q %s", vaultListRec.Code, vaultListRec.Header().Get("Cache-Control"), vaultListRec.Body.String())
	}
	if bytes.Contains(vaultListRec.Body.Bytes(), []byte(rawCode)) || bytes.Contains(vaultListRec.Body.Bytes(), []byte(myKey)) {
		t.Fatalf("user list leaked raw passcode or DEK: %s", vaultListRec.Body.String())
	}
	var listResp struct {
		OK      bool                   `json:"ok"`
		Total   int                    `json:"total"`
		Summary AdminUsersSummaryDTO   `json:"summary"`
		Users   []AdminUserListItemDTO `json:"users"`
	}
	if err := json.Unmarshal(vaultListRec.Body.Bytes(), &listResp); err != nil {
		t.Fatalf("unmarshal user list: %v", err)
	}
	if listResp.Total != 1 || len(listResp.Users) != 1 || listResp.Users[0].Username != "alice" {
		t.Fatalf("unexpected vault-filtered users: %+v", listResp)
	}
	if listResp.Summary.TotalUsers != 3 || listResp.Summary.VaultUnlockedUsers != 1 {
		t.Fatalf("unexpected summary: %+v", listResp.Summary)
	}
	if len(listResp.Users[0].VaultUnlocks) != 1 || listResp.Users[0].VaultUnlocks[0].PasscodeLabel != "马原押题班" {
		t.Fatalf("unexpected vault unlocks: %+v", listResp.Users[0].VaultUnlocks)
	}
	if listResp.Users[0].CloudQuestionRecords != 2 || listResp.Users[0].MockExamCount != 1 {
		t.Fatalf("unexpected study summary on list: %+v", listResp.Users[0])
	}

	// Detail stats endpoint must decode Zstd snapshot & return exact aggregates without leaking secrets.
	detailReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/users/"+strconv.FormatInt(student.ID, 10)+"/stats", nil)
	detailReq.AddCookie(admCookie)
	detailRec := httptest.NewRecorder()
	mux.ServeHTTP(detailRec, detailReq)
	if detailRec.Code != http.StatusOK || detailRec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("expected 200 no-store on user stats, got %d %q %s", detailRec.Code, detailRec.Header().Get("Cache-Control"), detailRec.Body.String())
	}
	body := detailRec.Body.Bytes()
	if bytes.Contains(body, []byte(rawCode)) || bytes.Contains(body, []byte(myKey)) || bytes.Contains(body, []byte("password_hash")) || bytes.Contains(body, []byte("argon2id")) {
		t.Fatalf("user detail leaked secret material: %s", string(body))
	}
	var detResp struct {
		OK     bool               `json:"ok"`
		Detail AdminUserDetailDTO `json:"detail"`
	}
	if err := json.Unmarshal(body, &detResp); err != nil {
		t.Fatalf("unmarshal detail: %v", err)
	}
	d := detResp.Detail
	if d.Study.AttemptedQuestions != 2 || d.Study.TotalAttempts != 4 || d.Study.AccuracyPct != 50.0 {
		t.Fatalf("unexpected study totals: %+v", d.Study)
	}
	if d.Study.MasteredCount != 1 || d.Study.WrongBookCount != 1 || d.Study.BookmarkedCount != 1 || d.Study.MockExamCount != 1 {
		t.Fatalf("unexpected study counters: %+v", d.Study)
	}
	if len(d.VaultUnlocks) != 1 || d.VaultUnlocks[0].CourseID != "mayuan" || d.VaultUnlocks[0].CodePreview == "" {
		t.Fatalf("unexpected detail vault unlocks: %+v", d.VaultUnlocks)
	}
	if d.Community.CommentsApproved != 1 || d.Community.CommentLikesReceived != 4 || d.Community.ErrataOpen != 1 {
		t.Fatalf("unexpected community stats: %+v", d.Community)
	}
	if len(d.Activity.RecentSessions) != 1 || !d.Activity.RecentSessions[0].Active {
		t.Fatalf("unexpected sessions: %+v", d.Activity)
	}
}

func TestAdminSeasonalThemeSettings(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "admin_settings.db"))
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
	NewHandler(st, authSvc, commSvc, errSvc, vaultSvc).RegisterRoutes(mux)

	if _, err := authSvc.CreateUserCLI(ctx, "boss", "AdminPass123", "Boss", "", "admin"); err != nil {
		t.Fatalf("create admin: %v", err)
	}
	_, admTok, err := authSvc.Login(ctx, "boss", "AdminPass123", "DesktopChrome", "127.0.0.0/24")
	if err != nil {
		t.Fatalf("admin login: %v", err)
	}
	admCookie := &http.Cookie{Name: auth.SessionCookieName, Value: admTok}

	// Default seasonalTheme must be "none".
	getReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/settings", nil)
	getReq.AddCookie(admCookie)
	getRec := httptest.NewRecorder()
	mux.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("GET settings status %d: %s", getRec.Code, getRec.Body.String())
	}
	var getResp struct {
		Settings struct {
			SeasonalTheme string `json:"seasonalTheme"`
		} `json:"settings"`
	}
	if err := json.Unmarshal(getRec.Body.Bytes(), &getResp); err != nil {
		t.Fatalf("unmarshal GET settings: %v", err)
	}
	if getResp.Settings.SeasonalTheme != "none" {
		t.Fatalf("expected default seasonalTheme=none, got %q", getResp.Settings.SeasonalTheme)
	}

	// Valid theme transitions: christmas -> newyear2027 -> none
	for _, theme := range []string{"christmas", "newyear2027", "none"} {
		patchReq := httptest.NewRequest(http.MethodPatch, "/api/v1/admin/settings", bytes.NewBufferString(`{"seasonalTheme":"`+theme+`"}`))
		patchReq.Header.Set("Content-Type", "application/json")
		patchReq.AddCookie(admCookie)
		patchRec := httptest.NewRecorder()
		mux.ServeHTTP(patchRec, patchReq)
		if patchRec.Code != http.StatusOK {
			t.Fatalf("PATCH seasonalTheme=%s status %d: %s", theme, patchRec.Code, patchRec.Body.String())
		}
		var patchResp struct {
			Settings struct {
				SeasonalTheme string `json:"seasonalTheme"`
			} `json:"settings"`
		}
		if err := json.Unmarshal(patchRec.Body.Bytes(), &patchResp); err != nil {
			t.Fatalf("unmarshal PATCH settings: %v", err)
		}
		if patchResp.Settings.SeasonalTheme != theme {
			t.Fatalf("expected seasonalTheme=%q, got %q", theme, patchResp.Settings.SeasonalTheme)
		}
	}

	// Invalid theme must be rejected with 400.
	badReq := httptest.NewRequest(http.MethodPatch, "/api/v1/admin/settings", bytes.NewBufferString(`{"seasonalTheme":"invalid"}`))
	badReq.Header.Set("Content-Type", "application/json")
	badReq.AddCookie(admCookie)
	badRec := httptest.NewRecorder()
	mux.ServeHTTP(badRec, badReq)
	if badRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid seasonalTheme, got %d: %s", badRec.Code, badRec.Body.String())
	}
}
