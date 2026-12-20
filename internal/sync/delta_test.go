package sync

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/klauspost/compress/zstd"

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

func makeSyntheticRecords(courseID string, n int) map[string]DeltaRecord {
	m := make(map[string]DeltaRecord, n)
	baseTS := int64(1_735_000_000_000)
	for i := 0; i < n; i++ {
		qid := courseID + ":q-" + string(rune('0'+(i/1000)%10)) + string(rune('0'+(i/100)%10)) + string(rune('0'+(i/10)%10)) + string(rune('0'+i%10))
		ts := baseTS + int64(i)*15000
		dur := 12.5
		res := "correct"
		wrong := 0
		if i%5 == 0 {
			res = "wrong"
			wrong = 1
		}
		m[qid] = DeltaRecord{
			CourseID:           courseID,
			QuestionID:         qid,
			Attempts:           2 + i%3,
			CorrectCount:       2 + i%3 - wrong,
			WrongCount:         wrong,
			ConsecutiveCorrect: 1,
			InWrongBook:        wrong > 0,
			Bookmarked:         i%17 == 0,
			EbbinghausStage:    i % 6,
			LastAttemptAt:      ts,
			BookmarkUpdatedAt:  ts,
			LastResult:         res,
			LastDurationSec:    &dur,
			SyncSeq:            int64(i + 1),
		}
	}
	return m
}

func TestZstdSnapshotCompressionAndLegacyMigration(t *testing.T) {
	// 1. Verify Zstd compression ratio & lossless round-trip for 1,000 records
	rec1k := makeSyntheticRecords("xigai", 1000)
	blob1k, err := EncodeCourseSnapshot(rec1k)
	if err != nil {
		t.Fatalf("encode 1k: %v", err)
	}
	t.Logf("1,000 records Zstd snapshot size: %d bytes (%.2f KiB)", len(blob1k), float64(len(blob1k))/1024)
	if len(blob1k) >= 15*1024 {
		t.Fatalf("expected 1,000 records Zstd snapshot < 15 KiB, got %d B", len(blob1k))
	}
	decoded, err := DecodeCourseSnapshot("xigai", blob1k)
	if err != nil || len(decoded) != 1000 {
		t.Fatalf("decode 1k failed: len=%d err=%v", len(decoded), err)
	}
	for qid, orig := range rec1k {
		got, ok := decoded[qid]
		if !ok || got.Attempts != orig.Attempts || got.Bookmarked != orig.Bookmarked || got.LastResult != orig.LastResult || got.SyncSeq != orig.SyncSeq {
			t.Fatalf("mismatch for %s: got=%+v want=%+v", qid, got, orig)
		}
	}

	// 2. Transparent v1.0.0 user_question_records auto-migration + HasAnswered
	st, err := store.Open(filepath.Join(t.TempDir(), "migrate_snap.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()
	ctx := context.Background()
	authSvc := auth.NewService(st, httpx.DefaultIPExtractor())
	u, err := authSvc.CreateUserCLI(ctx, "legacyuser", "Password123", "Legacy", "", "user")
	if err != nil {
		t.Fatalf("create user: %v", err)
	}

	// Seed legacy v1.0.0 row in user_question_records
	_, err = st.WriteDB.ExecContext(ctx, `
		INSERT INTO user_question_records (user_id, course_id, question_id, attempts, correct_count, wrong_count, in_wrong_book, bookmarked, last_attempt_at_ms, last_result, sync_seq)
		VALUES (?, 'mayuan', 'mayuan:q-legacy', 2, 2, 0, 0, 1, 1700000000000, 'correct', 5)
	`, u.ID)
	if err != nil {
		t.Fatalf("seed legacy row: %v", err)
	}
	_, _ = st.WriteDB.ExecContext(ctx, `UPDATE users SET sync_seq = 5 WHERE id = ?`, u.ID)

	delta := NewDeltaService(st)
	// HasAnswered works BEFORE migration via transparent fallback
	ok, err := delta.HasAnswered(ctx, u.ID, "mayuan", "mayuan:q-legacy")
	if err != nil || !ok {
		t.Fatalf("expected HasAnswered=true before migration, got ok=%v err=%v", ok, err)
	}

	// Sync a new question on mayuan -> transparently migrates mayuan:q-legacy into user_course_snapshots!
	resp, err := delta.SyncDelta(ctx, u.ID, DeltaRequest{
		LastSyncSeq: 0,
		Records: []DeltaRecord{{
			CourseID:      "mayuan",
			QuestionID:    "mayuan:q-new",
			Attempts:      1,
			CorrectCount:  1,
			LastAttemptAt: 1700000100000,
			LastResult:    "correct",
		}},
	})
	if err != nil {
		t.Fatalf("sync delta failed: %v", err)
	}
	if len(resp.Deltas.Records) != 1 || resp.Deltas.Records[0].QuestionID != "mayuan:q-legacy" {
		t.Fatalf("expected legacy record returned in delta, got %+v", resp.Deltas.Records)
	}
	// Verify legacy rows were cleaned up and snapshot now holds both questions
	var legacyRemaining int
	_ = st.ReadDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM user_question_records WHERE user_id = ?`, u.ID).Scan(&legacyRemaining)
	if legacyRemaining != 0 {
		t.Fatalf("expected legacy rows cleaned up after migration, got %d", legacyRemaining)
	}
	ok1, _ := delta.HasAnswered(ctx, u.ID, "mayuan", "mayuan:q-legacy")
	ok2, _ := delta.HasAnswered(ctx, u.ID, "mayuan", "mayuan:q-new")
	ok3, _ := delta.HasAnswered(ctx, u.ID, "mayuan", "mayuan:q-unanswered")
	if !ok1 || !ok2 || ok3 {
		t.Fatalf("unexpected HasAnswered after migration: legacy=%v new=%v unanswered=%v", ok1, ok2, ok3)
	}

	// 3. Crafted overflow qLen (>= 1<<63) returns error cleanly without panicking
	crafted := []byte{'S', 'Z', 'B', 1, 1, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01}
	enc := zstdEncPool.Get().(*zstd.Encoder)
	craftedZstd := enc.EncodeAll(crafted, nil)
	zstdEncPool.Put(enc)
	if _, err := DecodeCourseSnapshot("xigai", craftedZstd); err == nil {
		t.Fatal("expected corrupt snapshot error on overflowing qLen varint")
	}
}

func BenchmarkZstdSnapshot1000Decompress(b *testing.B) {
	rec := makeSyntheticRecords("xigai", 1000)
	blob, err := EncodeCourseSnapshot(rec)
	if err != nil {
		b.Fatal(err)
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, err := DecodeCourseSnapshot("xigai", blob); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkZstdSnapshot1000MergeRecompress(b *testing.B) {
	rec := makeSyntheticRecords("xigai", 1000)
	blob, err := EncodeCourseSnapshot(rec)
	if err != nil {
		b.Fatal(err)
	}
	incoming := DeltaRecord{
		CourseID:      "xigai",
		QuestionID:    "xigai:q-0001",
		Attempts:      5,
		CorrectCount:  4,
		WrongCount:    1,
		LastAttemptAt: 1_736_000_000_000,
		LastResult:    "correct",
		SyncSeq:       9999,
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		m, err := DecodeCourseSnapshot("xigai", blob)
		if err != nil {
			b.Fatal(err)
		}
		merged, _ := mergeQuestionRecord(m[incoming.QuestionID], incoming)
		m[incoming.QuestionID] = merged
		if _, err := EncodeCourseSnapshot(m); err != nil {
			b.Fatal(err)
		}
	}
}
