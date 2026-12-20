package sync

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

func TestDeltaSyncCommutativeMergeAndIndependentBookmarkLWW(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "sync.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	authSvc := auth.NewService(st, httpx.DefaultIPExtractor())
	ctx := context.Background()
	u, err := authSvc.CreateUserCLI(ctx, "bob", "Password123", "Bob", "", "user")
	if err != nil {
		t.Fatalf("create user: %v", err)
	}

	delta := NewDeltaService(st)

	// Device A practices question at t=1000, bookmarked=false (bmAt=1000)
	respA, err := delta.SyncDelta(ctx, u.ID, DeltaRequest{
		LastSyncSeq: 0,
		Records: []DeltaRecord{{
			CourseID:          "xigai",
			QuestionID:        "xigai:q-1",
			Attempts:          3,
			CorrectCount:      2,
			WrongCount:        1,
			InWrongBook:       true,
			Bookmarked:        false,
			LastAttemptAt:     1000,
			BookmarkUpdatedAt: 1000,
			LastResult:        "wrong",
		}},
		Exams: []DeltaExam{{
			ExamID:    "xigai:exam-1",
			CourseID:  "xigai",
			Score:     88.5,
			CreatedAt: 1000,
			Payload:   json.RawMessage(`{"id":"xigai:exam-1","score":88.5}`),
		}},
		Notes: []DeltaNote{{
			CourseID:  "xigai",
			SectionID: "xigai:ch0-s1",
			Note:      json.RawMessage(`{"title":"v1"}`),
			UpdatedAt: 1000,
		}},
	})
	if err != nil {
		t.Fatalf("device A sync failed: %v", err)
	}
	if respA.AckSeq == 0 {
		t.Fatalf("expected non-zero ackSeq")
	}

	// Device B had an older attempt (t=900) but a NEWER bookmark toggle (bmAt=2000)!
	respB, err := delta.SyncDelta(ctx, u.ID, DeltaRequest{
		LastSyncSeq: 0,
		Records: []DeltaRecord{{
			CourseID:          "xigai",
			QuestionID:        "xigai:q-1",
			Attempts:          1,
			CorrectCount:      1,
			WrongCount:        0,
			InWrongBook:       false,
			Bookmarked:        true,
			LastAttemptAt:     900,
			BookmarkUpdatedAt: 2000,
			LastResult:        "correct",
		}},
	})
	if err != nil {
		t.Fatalf("device B sync failed: %v", err)
	}
	// Device B should receive merged record (attempts=3, lastResult=wrong from A, bookmarked=true from B) + exam + note!
	if len(respB.Deltas.Records) != 1 {
		t.Fatalf("expected 1 merged record back to B, got %d", len(respB.Deltas.Records))
	}
	got := respB.Deltas.Records[0]
	if got.Attempts != 3 || got.LastResult != "wrong" || !got.InWrongBook || !got.Bookmarked || got.BookmarkUpdatedAt != 2000 {
		t.Fatalf("unexpected merged record: %+v", got)
	}
	if len(respB.Deltas.Exams) != 1 || respB.Deltas.Exams[0].Score != 88.5 {
		t.Fatalf("expected exam delta, got %+v", respB.Deltas.Exams)
	}
	if len(respB.Deltas.Notes) != 1 {
		t.Fatalf("expected note delta, got %+v", respB.Deltas.Notes)
	}

	// Device A syncs again with lastSyncSeq = respA.AckSeq -> receives Device B's bookmark update!
	respA2, err := delta.SyncDelta(ctx, u.ID, DeltaRequest{LastSyncSeq: respA.AckSeq})
	if err != nil {
		t.Fatalf("device A second sync failed: %v", err)
	}
	if len(respA2.Deltas.Records) != 1 || !respA2.Deltas.Records[0].Bookmarked {
		t.Fatalf("expected device A to receive bookmark=true delta, got %+v", respA2.Deltas.Records)
	}
}

func TestLegacyCodeProxyAllowlistAndForwarding(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "legacy.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	var gotXFF string
	fakeLegacy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/sync/download" {
			http.NotFound(w, r)
			return
		}
		gotXFF = r.Header.Get("X-Forwarded-For")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true,"payload":{"app":"mayuan-exam-prep","examDate":"2026-06-30","records":{"q-10":{"questionId":"q-10","attempts":2,"correctCount":2,"wrongCount":0,"lastAttemptAt":1700000000000,"lastResult":"correct"}},"examHistory":[],"customNotes":{}}}`))
	}))
	defer fakeLegacy.Close()

	ctx := context.Background()
	migrator := NewLegacyMigrator(st, NewDeltaService(st))

	// Without configured origin -> 503
	if _, status, code, err := migrator.PullLegacyCode(ctx, "mayuan", "482917", "203.0.113.7", 0); err == nil || status != http.StatusServiceUnavailable || code != "legacy_origin_not_configured" {
		t.Fatalf("expected 503 unconfigured, got %d %s %v", status, code, err)
	}

	// Configure allowlisted loopback legacy origin
	if err := st.SetSetting(ctx, "legacy_mayuan_origin", fakeLegacy.URL); err != nil {
		t.Fatalf("set setting: %v", err)
	}
	res, status, _, err := migrator.PullLegacyCode(ctx, "mayuan", "482917", "203.0.113.7", 0)
	if err != nil || status != http.StatusOK {
		t.Fatalf("pull legacy code failed: status=%d err=%v", status, err)
	}
	if gotXFF != "203.0.113.7" {
		t.Fatalf("expected X-Forwarded-For to be forwarded to loopback legacy origin, got %q", gotXFF)
	}
	if res.Source != "mayuan" || res.Summary.RecordCount != 1 || res.Normalized.Records[0].QuestionID != "mayuan:q-10" {
		t.Fatalf("unexpected migration result: %+v", res)
	}

	// ValidateLegacyOrigin rejects paths/queries/non-http schemes
	for _, bad := range []string{"file:///etc/passwd", "http://127.0.0.1:8080/api", "ftp://example.com", "https://user:pass@example.com"} {
		if _, err := ValidateLegacyOrigin(bad); err == nil {
			t.Errorf("expected ValidateLegacyOrigin(%q) to fail", bad)
		}
	}
}
