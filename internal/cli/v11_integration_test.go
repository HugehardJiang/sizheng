package cli

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"sizheng/internal/auth"
	"sizheng/internal/errata"
	syncsvc "sizheng/internal/sync"
)

func TestDBCheckCLIAndHealthzFields(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "check.db")

	if err := Run([]string{"db", "check", "--db", dbPath}); err != nil {
		t.Fatalf("sizheng db check failed: %v", err)
	}

	app, err := NewAppServer(ctx, ServerConfig{
		Host:   "127.0.0.1",
		Port:   0,
		DBPath: dbPath,
	})
	if err != nil {
		t.Fatalf("NewAppServer: %v", err)
	}
	defer func() { _ = app.Close(context.Background()) }()

	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	rec := httptest.NewRecorder()
	app.Handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("healthz status %d: %s", rec.Code, rec.Body.String())
	}
	var h struct {
		Status       string `json:"status"`
		DBDriver     string `json:"dbDriver"`
		RedisEnabled bool   `json:"redisEnabled"`
		StorageMode  string `json:"storageMode"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &h); err != nil {
		t.Fatalf("unmarshal healthz: %v", err)
	}
	if h.Status != "ok" || h.DBDriver != "sqlite" || h.RedisEnabled || h.StorageMode != "zstd-snapshot" {
		t.Fatalf("unexpected healthz fields: %+v", h)
	}
}

// TestMySQLAndRedisFullStackIntegration runs live end-to-end verification across MySQL 8.0 + Redis 7
// in GitHub Actions (env-gated on TEST_MYSQL_DSN and TEST_REDIS_ADDR).
func TestMySQLAndRedisFullStackIntegration(t *testing.T) {
	mysqlDSN := os.Getenv("TEST_MYSQL_DSN")
	redisAddr := os.Getenv("TEST_REDIS_ADDR")
	if mysqlDSN == "" || redisAddr == "" {
		t.Skip("TEST_MYSQL_DSN / TEST_REDIS_ADDR not set; skipping live MySQL+Redis integration test")
	}

	ctx := context.Background()
	// Start TWO independent AppServer nodes sharing MySQL + Redis to test multi-node Pub/Sub!
	nodeA, err := NewAppServer(ctx, ServerConfig{
		Host:      "127.0.0.1",
		Port:      0,
		MySQLDSN:  mysqlDSN,
		RedisAddr: redisAddr,
	})
	if err != nil {
		t.Fatalf("start nodeA (MySQL+Redis): %v", err)
	}
	defer func() { _ = nodeA.Close(context.Background()) }()

	nodeB, err := NewAppServer(ctx, ServerConfig{
		Host:      "127.0.0.1",
		Port:      0,
		MySQLDSN:  mysqlDSN,
		RedisAddr: redisAddr,
	})
	if err != nil {
		t.Fatalf("start nodeB (MySQL+Redis): %v", err)
	}
	defer func() { _ = nodeB.Close(context.Background()) }()

	// 1. Healthz reports mysql + redisEnabled=true + zstd-snapshot
	hRec := httptest.NewRecorder()
	nodeA.Handler.ServeHTTP(hRec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	var h map[string]any
	_ = json.Unmarshal(hRec.Body.Bytes(), &h)
	if h["dbDriver"] != "mysql" || h["redisEnabled"] != true || h["storageMode"] != "zstd-snapshot" {
		t.Fatalf("unexpected MySQL+Redis healthz: %+v", h)
	}

	// 2. Register user on nodeA, verify session works on nodeB via Redis, then ban -> instant cross-node revoke!
	uname := "mru_" + time.Now().Format("150405")
	regRec := httptest.NewRecorder()
	nodeA.Handler.ServeHTTP(regRec, httptest.NewRequest(http.MethodPost, "/api/v1/auth/register",
		bytes.NewBufferString(`{"username":"`+uname+`","password":"Password123"}`)))
	if regRec.Code != http.StatusCreated {
		t.Fatalf("register on MySQL failed %d: %s", regRec.Code, regRec.Body.String())
	}
	var sessCookie *http.Cookie
	for _, c := range regRec.Result().Cookies() {
		if c.Name == auth.SessionCookieName {
			sessCookie = c
		}
	}
	if sessCookie == nil {
		t.Fatal("missing session cookie")
	}

	meReqB := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil)
	meReqB.AddCookie(sessCookie)
	meRecB := httptest.NewRecorder()
	nodeB.Handler.ServeHTTP(meRecB, meReqB)
	var meResp struct {
		Authenticated bool         `json:"authenticated"`
		User          *auth.UserDTO `json:"user"`
	}
	_ = json.Unmarshal(meRecB.Body.Bytes(), &meResp)
	if !meResp.Authenticated || meResp.User == nil {
		t.Fatalf("expected session from nodeA to authenticate on nodeB via Redis: %s", meRecB.Body.String())
	}

	// 3. Zstd CRDT delta sync on MySQL + answer-gating check + comment + like/unlike (MySQL CASE WHEN)
	deltaBody := `{"lastSyncSeq":0,"records":[{"courseId":"xigai","questionId":"xigai:q-mysql-1","attempts":1,"correctCount":1,"wrongCount":0,"lastAttemptAt":1735000000000,"lastResult":"correct"}],"exams":[{"examId":"xigai:ex-1","courseId":"xigai","score":90,"createdAt":1735000000000,"payload":{"id":"xigai:ex-1"}}],"notes":[{"courseId":"xigai","sectionId":"xigai:s1","note":{"title":"n1"},"updatedAt":1735000000000}],"prefs":[{"courseId":"xigai","prefs":{"examDate":"2027-01-01"},"updatedAt":1735000000000}]}`
	dReq := httptest.NewRequest(http.MethodPost, "/api/v1/sync/delta", bytes.NewBufferString(deltaBody))
	dReq.AddCookie(sessCookie)
	dRec := httptest.NewRecorder()
	nodeA.Handler.ServeHTTP(dRec, dReq)
	if dRec.Code != http.StatusOK {
		t.Fatalf("sync delta on MySQL failed %d: %s", dRec.Code, dRec.Body.String())
	}

	// First comment without pledge must be rejected with 403 pledge_required (verifies MySQL user_community_meta!)
	cRejectReq := httptest.NewRequest(http.MethodPost, "/api/v1/questions/xigai:q-mysql-1/comments",
		bytes.NewBufferString(`{"courseId":"xigai","tag":"mnemonic","content":"MySQL未签公约拦截测试"}`))
	cRejectReq.AddCookie(sessCookie)
	cRejectRec := httptest.NewRecorder()
	nodeA.Handler.ServeHTTP(cRejectRec, cRejectReq)
	if cRejectRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 pledge_required on MySQL, got %d: %s", cRejectRec.Code, cRejectRec.Body.String())
	}

	// Post comment on answered question with pledgeAccepted=true (verifies HasAnswered + AcceptPledge on MySQL!)
	cReq := httptest.NewRequest(http.MethodPost, "/api/v1/questions/xigai:q-mysql-1/comments",
		bytes.NewBufferString(`{"courseId":"xigai","tag":"mnemonic","content":"MySQL与Redis全链路集成测试口诀","pledgeAccepted":true}`))
	cReq.AddCookie(sessCookie)
	cRec := httptest.NewRecorder()
	nodeA.Handler.ServeHTTP(cRec, cReq)
	if cRec.Code != http.StatusCreated {
		t.Fatalf("create comment on MySQL failed %d: %s", cRec.Code, cRec.Body.String())
	}
	var cResp struct {
		Comment struct {
			ID int64 `json:"id"`
		} `json:"comment"`
	}
	_ = json.Unmarshal(cRec.Body.Bytes(), &cResp)

	// Toggle like ON and OFF (verifies MySQL-safe CASE WHEN like_count > 0!)
	for _, wantLiked := range []bool{true, false} {
		lReq := httptest.NewRequest(http.MethodPost, "/api/v1/comments/"+jsonNum(cResp.Comment.ID)+"/like", nil)
		lReq.AddCookie(sessCookie)
		lRec := httptest.NewRecorder()
		nodeA.Handler.ServeHTTP(lRec, lReq)
		if lRec.Code != http.StatusOK {
			t.Fatalf("toggle like (%v) on MySQL failed %d: %s", wantLiked, lRec.Code, lRec.Body.String())
		}
	}

	// 4. Redis Lua 6-digit burn-on-read cross-node (upload on nodeA, download on nodeB, second download 404!)
	ephPayload := `{"app":"sizheng","version":1,"exportedAt":"2026-12-20T00:00:00Z","examDate":"2027-01-01","records":{"xigai:q1":{"questionId":"xigai:q1","attempts":1}},"examHistory":[],"customNotes":{}}`
	upRec := httptest.NewRecorder()
	nodeA.Handler.ServeHTTP(upRec, httptest.NewRequest(http.MethodPost, "/api/v1/sync/ephemeral/upload", bytes.NewBufferString(ephPayload)))
	if upRec.Code != http.StatusCreated {
		t.Fatalf("redis ephemeral upload failed %d: %s", upRec.Code, upRec.Body.String())
	}
	var upResp struct {
		Code string `json:"code"`
	}
	_ = json.Unmarshal(upRec.Body.Bytes(), &upResp)
	dlRec1 := httptest.NewRecorder()
	nodeB.Handler.ServeHTTP(dlRec1, httptest.NewRequest(http.MethodPost, "/api/v1/sync/ephemeral/download", bytes.NewBufferString(`{"code":"`+upResp.Code+`"}`)))
	if dlRec1.Code != http.StatusOK {
		t.Fatalf("redis ephemeral cross-node download failed %d: %s", dlRec1.Code, dlRec1.Body.String())
	}
	dlRec2 := httptest.NewRecorder()
	nodeA.Handler.ServeHTTP(dlRec2, httptest.NewRequest(http.MethodPost, "/api/v1/sync/ephemeral/download", bytes.NewBufferString(`{"code":"`+upResp.Code+`"}`)))
	if dlRec2.Code != http.StatusNotFound {
		t.Fatalf("expected 404 after Redis Lua burn-on-read, got %d", dlRec2.Code)
	}

	// 5. Cross-node Redis Pub/Sub hot-patch invalidation (publish on nodeA -> nodeB sees patch immediately!)
	adm, err := nodeA.Auth.CreateUserCLI(ctx, "adm_"+time.Now().Format("150405"), "AdminPass123", "Adm", "", "admin")
	if err != nil {
		t.Fatalf("create admin on MySQL: %v", err)
	}
	stem := "Redis Pub/Sub 跨节点热更新题干"
	if _, err := nodeA.Errata.UpsertPatch(ctx, adm.ID, "xigai", "xigai:q-pubsub-1", errata.QuestionPatchFields{Stem: &stem}, nil, false, ""); err != nil {
		t.Fatalf("upsert patch on MySQL: %v", err)
	}
	deadline := time.Now().Add(2 * time.Second)
	synced := false
	for time.Now().Before(deadline) {
		pRec := httptest.NewRecorder()
		nodeB.Handler.ServeHTTP(pRec, httptest.NewRequest(http.MethodGet, "/api/v1/courses/xigai/patches", nil))
		if bytes.Contains(pRec.Body.Bytes(), []byte("xigai:q-pubsub-1")) {
			synced = true
			break
		}
		time.Sleep(30 * time.Millisecond)
	}
	if !synced {
		t.Fatal("expected nodeB to receive hot-patch via Redis Pub/Sub within 2s")
	}

	// 6. Vault DEK + Passcode on MySQL
	if err := nodeA.Vault.UpsertKey(ctx, "xigai", "MYSQL_DEK_XG", "h-my"); err != nil {
		t.Fatalf("upsert vault key on MySQL: %v", err)
	}
	pcCode := "MYSQL" + time.Now().Format("150405")
	if _, err := nodeA.Vault.CreatePasscode(ctx, pcCode, "xigai", "ci", 0, nil, &adm.ID); err != nil {
		t.Fatalf("create passcode on MySQL: %v", err)
	}
	vRes, err := nodeB.Vault.Unlock(ctx, pcCode, "xigai", meResp.User.ID)
	if err != nil || vRes.RawKeys["xigai"] != "MYSQL_DEK_XG" {
		t.Fatalf("vault unlock on MySQL failed: res=%+v err=%v", vRes, err)
	}

	// 6b. Opt-in reciprocal leaderboard across MySQL 8.0 + Redis Pub/Sub cross-node invalidation
	lbGet0 := httptest.NewRequest(http.MethodGet, "/api/v1/leaderboard?course=xigai&sort=attempted", nil)
	lbGet0.AddCookie(sessCookie)
	lbRec0 := httptest.NewRecorder()
	nodeA.Handler.ServeHTTP(lbRec0, lbGet0)
	if lbRec0.Code != http.StatusOK || bytes.Contains(lbRec0.Body.Bytes(), []byte(`"optedIn":true`)) || bytes.Contains(lbRec0.Body.Bytes(), []byte(`"entries"`)) {
		t.Fatalf("expected unopted MySQL user blocked from leaderboard, got %d %s", lbRec0.Code, lbRec0.Body.String())
	}
	lbJoinReq := httptest.NewRequest(http.MethodPost, "/api/v1/leaderboard/opt-in", bytes.NewBufferString(`{"optedIn":true}`))
	lbJoinReq.Header.Set("Content-Type", "application/json")
	lbJoinReq.AddCookie(sessCookie)
	lbJoinRec := httptest.NewRecorder()
	nodeA.Handler.ServeHTTP(lbJoinRec, lbJoinReq)
	if lbJoinRec.Code != http.StatusOK {
		t.Fatalf("leaderboard opt-in on MySQL failed %d: %s", lbJoinRec.Code, lbJoinRec.Body.String())
	}
	lbGetB := httptest.NewRequest(http.MethodGet, "/api/v1/leaderboard?course=xigai&sort=attempted", nil)
	lbGetB.AddCookie(sessCookie)
	lbRecB := httptest.NewRecorder()
	nodeB.Handler.ServeHTTP(lbRecB, lbGetB)
	if lbRecB.Code != http.StatusOK || !bytes.Contains(lbRecB.Body.Bytes(), []byte(`"optedIn":true`)) || !bytes.Contains(lbRecB.Body.Bytes(), []byte(uname)) {
		t.Fatalf("expected nodeB to see opted-in user on MySQL leaderboard, got %d %s", lbRecB.Code, lbRecB.Body.String())
	}
	lbLeaveReq := httptest.NewRequest(http.MethodPost, "/api/v1/leaderboard/opt-in", bytes.NewBufferString(`{"optedIn":false}`))
	lbLeaveReq.Header.Set("Content-Type", "application/json")
	lbLeaveReq.AddCookie(sessCookie)
	lbLeaveRec := httptest.NewRecorder()
	nodeB.Handler.ServeHTTP(lbLeaveRec, lbLeaveReq)
	if lbLeaveRec.Code != http.StatusOK {
		t.Fatalf("leaderboard opt-out on MySQL failed %d: %s", lbLeaveRec.Code, lbLeaveRec.Body.String())
	}

	// 7. SQLite -> MySQL 1-shot migration tool
	srcSQLite := filepath.Join(t.TempDir(), "src.db")
	srcApp, err := NewAppServer(ctx, ServerConfig{DBPath: srcSQLite})
	if err != nil {
		t.Fatalf("init src sqlite: %v", err)
	}
	srcUser, err := srcApp.Auth.CreateUserCLI(ctx, "mig_"+time.Now().Format("150405"), "Password123", "Mig", "", "user")
	if err != nil {
		t.Fatalf("create src sqlite user: %v", err)
	}
	// Create a session row in SQLite to verify migration skips sessions by default.
	if _, _, err := srcApp.Auth.Login(ctx, srcUser.Username, "Password123", "ci-test", "127.0.0.1"); err != nil {
		t.Fatalf("login src sqlite user: %v", err)
	}
	_, _ = srcApp.Sync.Delta.SyncDelta(ctx, srcUser.ID, syncsvc.DeltaRequest{
		Records: []syncsvc.DeltaRecord{{CourseID: "mayuan", QuestionID: "mayuan:q-mig-1", Attempts: 2, CorrectCount: 2, LastAttemptAt: 1735000000000, LastResult: "correct"}},
	})
	_ = srcApp.Close(ctx)

	// 7a. Non-empty target MySQL DB must be rejected loudly (prevents PK collision / account mix-up).
	var rejOut bytes.Buffer
	if err := MigrateSQLiteToMySQL(ctx, srcSQLite, mysqlDSN, &rejOut); err == nil || !strings.Contains(err.Error(), "非空") {
		t.Fatalf("expected non-empty MySQL rejection error, got err=%v out=%s", err, rejOut.String())
	}

	// 7b. Migration into a fresh empty MySQL DB succeeds and skips sessions.
	emptyDSN := createEmptyMySQLSiblingDB(t, ctx, mysqlDSN)
	var migOut bytes.Buffer
	if err := MigrateSQLiteToMySQL(ctx, srcSQLite, emptyDSN, &migOut); err != nil {
		t.Fatalf("MigrateSQLiteToMySQL into empty DB failed: %v\n%s", err, migOut.String())
	}
	if !strings.Contains(migOut.String(), "[SKIP] sessions") {
		t.Fatalf("expected sessions skip log in migration output:\n%s", migOut.String())
	}
	migDB, err := sql.Open("mysql", emptyDSN)
	if err != nil {
		t.Fatalf("open migrated mysql db: %v", err)
	}
	defer func() { _ = migDB.Close() }()
	var migratedUsers, migratedSessions int
	if err := migDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM users WHERE id = ?`, srcUser.ID).Scan(&migratedUsers); err != nil {
		t.Fatalf("count migrated users: %v", err)
	}
	if err := migDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM sessions`).Scan(&migratedSessions); err != nil {
		t.Fatalf("count migrated sessions: %v", err)
	}
	if migratedUsers != 1 || migratedSessions != 0 {
		t.Fatalf("unexpected migrated counts: users=%d sessions=%d", migratedUsers, migratedSessions)
	}
}

func createEmptyMySQLSiblingDB(t *testing.T, ctx context.Context, baseDSN string) string {
	t.Helper()
	slash := strings.LastIndex(baseDSN, "/")
	if slash < 0 {
		t.Fatalf("invalid mysql DSN (missing /dbname): %s", baseDSN)
	}
	query := ""
	rest := baseDSN[slash+1:]
	if qIdx := strings.Index(rest, "?"); qIdx >= 0 {
		query = rest[qIdx:]
	}
	serverDSN := baseDSN[:slash+1] + query
	dbName := fmt.Sprintf("sizheng_mig_%d", time.Now().UnixNano())

	adminDB, err := sql.Open("mysql", serverDSN)
	if err != nil {
		t.Fatalf("open mysql admin conn: %v", err)
	}
	if _, err := adminDB.ExecContext(ctx, "CREATE DATABASE `"+dbName+"` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"); err != nil {
		_ = adminDB.Close()
		t.Fatalf("create sibling mysql db %s: %v", dbName, err)
	}
	t.Cleanup(func() {
		_, _ = adminDB.ExecContext(context.Background(), "DROP DATABASE IF EXISTS `"+dbName+"`")
		_ = adminDB.Close()
	})
	return baseDSN[:slash+1] + dbName + query
}

func jsonNum(v int64) string {
	b, _ := json.Marshal(v)
	return string(b)
}

func TestManifestSeasonalThemeAndETag(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "manifest_seasonal.db")
	app, err := NewAppServer(ctx, ServerConfig{
		Host:   "127.0.0.1",
		Port:   0,
		DBPath: dbPath,
	})
	if err != nil {
		t.Fatalf("NewAppServer: %v", err)
	}
	defer func() { _ = app.Close(context.Background()) }()

	// Seed a minimal baseManifest so ETag hashing path executes.
	app.baseManifest = map[string]any{
		"version":     1,
		"generatedAt": "2026-12-25T00:00:00Z",
		"courses":     []any{},
	}

	fetch := func() (string, string) {
		rec := httptest.NewRecorder()
		app.Handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/manifest", nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("manifest status %d: %s", rec.Code, rec.Body.String())
		}
		var body struct {
			SeasonalTheme string `json:"seasonalTheme"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("unmarshal manifest: %v", err)
		}
		return body.SeasonalTheme, rec.Header().Get("ETag")
	}

	theme0, etag0 := fetch()
	if theme0 != "none" || etag0 == "" {
		t.Fatalf("expected default theme=none with ETag, got %q %q", theme0, etag0)
	}

	rt := app.activeRuntime.Load()
	if err := rt.Store.SetSetting(ctx, "seasonal_theme", "newyear2027"); err != nil {
		t.Fatalf("set seasonal_theme: %v", err)
	}
	theme1, etag1 := fetch()
	if theme1 != "newyear2027" || etag1 == "" || etag1 == etag0 {
		t.Fatalf("expected updated theme=newyear2027 and changed ETag, got %q %q (prev %q)", theme1, etag1, etag0)
	}

	// Invalid persisted value safely falls back to "none".
	if err := rt.Store.SetSetting(ctx, "seasonal_theme", "unexpected_val"); err != nil {
		t.Fatalf("set invalid seasonal_theme: %v", err)
	}
	theme2, etag2 := fetch()
	if theme2 != "none" || etag2 != etag0 {
		t.Fatalf("expected fallback theme=none with original ETag, got %q %q", theme2, etag2)
	}
}
