package errata

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"sizheng/internal/auth"
	"sizheng/internal/httpx"
	"sizheng/internal/store"
)

func TestDisputedThresholdAndAtomicHotPatchSnapshot(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "errata.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	authSvc := auth.NewService(st, httpx.DefaultIPExtractor())
	u1, _ := authSvc.CreateUserCLI(ctx, "user1", "Password123", "U1", "", "user")
	u2, _ := authSvc.CreateUserCLI(ctx, "user2", "Password123", "U2", "", "user")
	u3, _ := authSvc.CreateUserCLI(ctx, "user3", "Password123", "U3", "", "user")
	adm, _ := authSvc.CreateUserCLI(ctx, "admin1", "Password123", "Adm", "", "admin")

	svc, err := NewService(ctx, st, []string{"mayuan", "xigai"})
	if err != nil {
		t.Fatalf("new errata service: %v", err)
	}

	mux := http.NewServeMux()
	svc.RegisterRoutes(mux, authSvc)

	// 3 distinct reporters trigger disputed status on xigai:q-99
	for _, u := range []*auth.UserDTO{u1, u2, u3} {
		if _, err := svc.SubmitReport(ctx, u.ID, "xigai", "xigai:q-99", "wrong_answer", "B", "教材新版改为 B"); err != nil {
			t.Fatalf("submit report: %v", err)
		}
	}

	req := httptest.NewRequest(http.MethodGet, "/api/v1/courses/xigai/patches", nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("patches status %d", rec.Code)
	}
	etag1 := rec.Header().Get("ETag")
	if etag1 == "" {
		t.Fatal("expected ETag header")
	}
	var payload struct {
		OK       bool                    `json:"ok"`
		Version  int64                   `json:"version"`
		Patches  map[string]PatchEntry   `json:"patches"`
		Disputed map[string]DisputedInfo `json:"disputed"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("unmarshal patches: %v", err)
	}
	if payload.Disputed["xigai:q-99"].ReportCount != 3 {
		t.Fatalf("expected disputed count 3, got %+v", payload.Disputed)
	}

	// Conditional GET returns 304 Not Modified
	req304 := httptest.NewRequest(http.MethodGet, "/api/v1/courses/xigai/patches", nil)
	req304.Header.Set("If-None-Match", etag1)
	rec304 := httptest.NewRecorder()
	mux.ServeHTTP(rec304, req304)
	if rec304.Code != http.StatusNotModified {
		t.Fatalf("expected 304, got %d", rec304.Code)
	}

	// Admin publishes live hot-patch and resolves open reports -> snapshot updates atomically!
	ansStr := "B"
	ver, err := svc.UpsertPatch(ctx, adm.ID, "xigai", "xigai:q-99", QuestionPatchFields{
		Answer:    []string{"B"},
		AnswerStr: &ansStr,
	}, nil, true, "已修正为 B")
	if err != nil || ver == 0 {
		t.Fatalf("upsert patch failed: ver=%d err=%v", ver, err)
	}

	req2 := httptest.NewRequest(http.MethodGet, "/api/v1/courses/xigai/patches", nil)
	req2.Header.Set("If-None-Match", etag1)
	rec2 := httptest.NewRecorder()
	mux.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("expected 200 after patch update, got %d", rec2.Code)
	}
	var payload2 struct {
		OK       bool                    `json:"ok"`
		Version  int64                   `json:"version"`
		Patches  map[string]PatchEntry   `json:"patches"`
		Disputed map[string]DisputedInfo `json:"disputed"`
	}
	if err := json.Unmarshal(rec2.Body.Bytes(), &payload2); err != nil {
		t.Fatalf("unmarshal patches 2: %v", err)
	}
	if payload2.Version != ver || len(payload2.Patches["xigai:q-99"].Fields.Answer) != 1 || payload2.Patches["xigai:q-99"].Fields.Answer[0] != "B" {
		t.Fatalf("unexpected patched payload: %+v", payload2)
	}
	if _, stillDisputed := payload2.Disputed["xigai:q-99"]; stillDisputed {
		t.Fatal("expected resolved question to leave disputed map")
	}

	// Unknown course returns 404 without allocating a new slot
	slotsBefore := len(svc.slots)
	reqBad := httptest.NewRequest(http.MethodGet, "/api/v1/courses/attacker-course-999/patches", nil)
	recBad := httptest.NewRecorder()
	mux.ServeHTTP(recBad, reqBad)
	if recBad.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for unknown course, got %d", recBad.Code)
	}
	if len(svc.slots) != slotsBefore {
		t.Fatalf("expected slots map not to grow on unknown course: before=%d after=%d", slotsBefore, len(svc.slots))
	}
}
