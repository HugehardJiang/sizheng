package telemetry

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/andybalholm/brotli"

	"sizheng/internal/httpx"
	"sizheng/internal/store"
)

func makeTestCatalog() map[string]map[string]*QuestionMeta {
	mayuan := make(map[string]*QuestionMeta)
	for i := 1; i <= 20; i++ {
		qid := fmt.Sprintf("mayuan:q-%02d", i)
		mayuan[qid] = NewQuestionMeta("mayuan", qid, "single", []string{"A", "B", "C", "D"}, []string{"C"}, 40)
	}
	mayuan["mayuan:m-01"] = NewQuestionMeta("mayuan", "mayuan:m-01", "multiple", []string{"A", "B", "C", "D"}, []string{"A", "B"}, 60)

	xigai := map[string]*QuestionMeta{
		"xigai:q-01": NewQuestionMeta("xigai", "xigai:q-01", "judge", []string{"T", "F"}, []string{"T"}, 30),
	}
	return map[string]map[string]*QuestionMeta{
		"mayuan": mayuan,
		"xigai":  xigai,
	}
}

func TestFiveStageAntiGamingAndEloIRT(t *testing.T) {
	cat := makeTestCatalog()
	meta := cat["mayuan"]["mayuan:q-01"]
	qState := NewQuestionState(meta)
	sess := newSessionState(time.Now().UnixMilli())

	// Stage 1: non_first_attempt rejected
	d := EvaluateEventInSession(meta, []string{"C"}, 8000, 2, "practice", false, false, qState, sess)
	if d.Accepted || d.Reason != "non_first_attempt" {
		t.Fatalf("expected non_first_attempt, got %+v", d)
	}
	// Stage 1: disallowed source rejected
	d = EvaluateEventInSession(meta, []string{"C"}, 8000, 1, "wrong_book", false, false, qState, sess)
	if d.Accepted || d.Reason != "non_first_attempt" {
		t.Fatalf("expected non_first_attempt for wrong_book, got %+v", d)
	}
	// Stage 1: invalid option rejected
	d = EvaluateEventInSession(meta, []string{"Z"}, 8000, 1, "practice", false, false, qState, sess)
	if d.Accepted || d.Reason != "invalid_payload" {
		t.Fatalf("expected invalid_payload, got %+v", d)
	}
	// Stage 1: repeat exposure rejected
	d = EvaluateEventInSession(meta, []string{"C"}, 8000, 1, "practice", false, true, qState, sess)
	if d.Accepted || d.Reason != "repeat_exposure" {
		t.Fatalf("expected repeat_exposure, got %+v", d)
	}

	// Stage 2: rapid_guess vs rapid_memorize
	d = EvaluateEventInSession(meta, []string{"A"}, 300, 1, "practice", false, false, qState, sess)
	if d.Accepted || d.Reason != "rapid_guess" {
		t.Fatalf("expected rapid_guess, got %+v", d)
	}
	d = EvaluateEventInSession(meta, []string{"C"}, 300, 1, "practice", false, false, qState, sess)
	if d.Accepted || d.Reason != "rapid_memorize" {
		t.Fatalf("expected rapid_memorize, got %+v", d)
	}

	// Fresh session: normal answer updates Elo theta & elo_b
	sess2 := newSessionState(time.Now().UnixMilli())
	d = EvaluateEventInSession(meta, []string{"C"}, 9000, 1, "practice", false, false, qState, sess2)
	if !d.Accepted || !d.IsCorrect || !d.HasWinsorRT || d.WinsorizedRTMs != 9000 {
		t.Fatalf("expected normal accepted event, got %+v", d)
	}
	// At theta=0, elo_b=0, prob=0.5: next_theta = 0 + 0.25*(1-0.5) = 0.125; next_elo_b = 0 + 0.12*(0.5-1)*1 = -0.06
	if math.Abs(d.NextTheta-0.125) > 1e-6 || math.Abs(d.NextEloB-(-0.06)) > 1e-6 {
		t.Fatalf("unexpected Elo update: theta=%v elo_b=%v", d.NextTheta, d.NextEloB)
	}

	// Stage 3: straightlining detection after 6 identical single-choice answers
	sessSL := newSessionState(time.Now().UnixMilli())
	for i := 1; i <= 6; i++ {
		m := cat["mayuan"][fmt.Sprintf("mayuan:q-%02d", i)]
		dec := EvaluateEventInSession(m, []string{"A"}, 8000, 1, "practice", false, false, NewQuestionState(m), sessSL)
		if i < 6 && !dec.Accepted {
			t.Fatalf("step %d should be accepted, got %+v", i, dec)
		}
		if i == 6 && (dec.Accepted || dec.Reason != "straightlining") {
			t.Fatalf("step 6 should detect straightlining, got %+v", dec)
		}
	}
}

func TestFiveLayerVoteDebiasingAndValueScore(t *testing.T) {
	cat := makeTestCatalog()
	meta := cat["mayuan"]["mayuan:q-01"]
	sess := newSessionState(time.Now().UnixMilli())

	// Layer 1: unseen with short duration rejected
	vd := EvaluateVoteInSession(meta, "trash", false, false, false, true, 500, "none", sess)
	if vd.Accepted || vd.Reason != "vote_unseen" {
		t.Fatalf("expected vote_unseen, got %+v", vd)
	}

	// Layer 4: rage-trashing (wrong answer, low theta) heavily down-weighted (0.35x) vs correct answer (1.15x)
	vdWrong := EvaluateVoteInSession(meta, "trash", true, true, false, true, 5000, "none", newSessionState(1))
	vdRight := EvaluateVoteInSession(meta, "trash", true, true, true, true, 5000, "none", newSessionState(1))
	if !vdWrong.Accepted || !vdRight.Accepted {
		t.Fatalf("expected both votes accepted: wrong=%+v right=%+v", vdWrong, vdRight)
	}
	if vdWrong.NextWeight >= vdRight.NextWeight*0.4 {
		t.Fatalf("rage-trash should be heavily down-weighted: wrong=%v right=%v", vdWrong.NextWeight, vdRight.NextWeight)
	}

	// Layer 5: polarity spammer rejected at 12+ votes with >=92% same polarity
	spamSess := newSessionState(1)
	spamSess.VoteHist = bytes.Repeat([]byte{'t'}, 12)
	vdSpam := EvaluateVoteInSession(meta, "trash", true, true, true, true, 8000, "none", spamSess)
	if vdSpam.Accepted || vdSpam.Reason != "vote_low_trust" {
		t.Fatalf("expected polarity spammer rejected as vote_low_trust, got %+v", vdSpam)
	}

	// Idempotent vote switch gem -> trash -> none
	qState := NewQuestionState(meta)
	ApplyVoteToQuestion(qState, "none", 0, "gem", 0.9)
	if qState.GemRaw != 1 || math.Abs(qState.GemEff-0.9) > 1e-6 {
		t.Fatalf("gem apply mismatch: %+v", qState)
	}
	ApplyVoteToQuestion(qState, "gem", 0.9, "trash", 0.7)
	if qState.GemRaw != 0 || qState.GemEff != 0 || qState.TrashRaw != 1 || math.Abs(qState.TrashEff-0.7) > 1e-6 {
		t.Fatalf("switch gem->trash mismatch: %+v", qState)
	}
	ApplyVoteToQuestion(qState, "trash", 0.7, "none", 0)
	if qState.TrashRaw != 0 || qState.TrashEff != 0 {
		t.Fatalf("clear vote mismatch: %+v", qState)
	}

	// Value score & tier: strong positive discrimination + consensus gems -> "gem"
	qGem := NewQuestionState(meta)
	qGem.NRaw = 20
	qGem.NEff = 20
	qGem.CorrectEff = 12 // 60% accuracy (sweet spot)
	qGem.ThetaCSum = 12.0
	qGem.ThetaCN = 10.0
	qGem.ThetaWSum = -6.0
	qGem.ThetaWN = 10.0
	qGem.GemRaw = 5
	qGem.GemEff = 4.5
	score, tier, reason := ComputeQuestionValue(qGem, 0.60, &TopTrap{Key: "A", Kind: "wrong", Pct: 25})
	if tier != "gem" || score < 76 || reason != "consensus_gem" {
		t.Fatalf("expected gem/consensus_gem >=76, got score=%d tier=%q reason=%q", score, tier, reason)
	}
}

func TestEngineShardsHTTPAndSQLitePersistence(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "telemetry.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	cfg := DefaultConfig()
	cfg.MinSamples = 5
	cfg.SnapshotInterval = 50 * time.Millisecond
	cfg.FlushInterval = 50 * time.Millisecond

	cat := makeTestCatalog()
	eng := NewEngine(cfg, st, cat)
	ctx := context.Background()
	eng.Start(ctx)

	// Concurrently ingest answers from 10 distinct clients across multiple goroutines
	var wg sync.WaitGroup
	for i := 0; i < 10; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			cid := fmt.Sprintf("client-%d", idx)
			ip := fmt.Sprintf("198.51.100.%d", idx+1)
			sel := []string{"C"}
			if idx%3 == 0 {
				sel = []string{"A"}
			}
			one := 1
			eng.IngestEvents("mayuan", cid, ip, []AnswerEvent{
				{QuestionID: "mayuan:q-01", Selected: sel, DurationMs: 9000, AttemptNumber: &one, Source: "practice"},
				// Omitted AttemptNumber (nil) must default to 1 (matching telemetry_engine.py)
				{QuestionID: "mayuan:m-01", Selected: []string{"A"}, DurationMs: 11000, Source: "multi_drill"},
			})
			eng.IngestVotes("mayuan", cid, ip, []VoteEvent{
				{QuestionID: "mayuan:q-01", Vote: "gem"},
			})
		}(i)
	}
	wg.Wait()

	// Force snapshot + verify lock-free HTTP GET Brotli + ETag 304
	eng.ForceRebuildSnapshots()
	mux := http.NewServeMux()
	eng.RegisterRoutes(mux, httpx.DefaultIPExtractor())

	req := httptest.NewRequest(http.MethodGet, "/api/v1/courses/mayuan/telemetry/stats", nil)
	req.Header.Set("Accept-Encoding", "br")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Encoding") != "br" {
		t.Fatalf("expected 200 br, got code=%d enc=%q", rec.Code, rec.Header().Get("Content-Encoding"))
	}
	raw, err := io.ReadAll(brotli.NewReader(bytes.NewReader(rec.Body.Bytes())))
	if err != nil {
		t.Fatalf("brotli decode: %v", err)
	}
	var payload StatsPayload
	if err := json.Unmarshal(raw, &payload); err != nil {
		t.Fatalf("unmarshal stats: %v", err)
	}
	q1, ok := payload.Questions["mayuan:q-01"]
	if !ok || q1.N != 10 {
		t.Fatalf("expected mayuan:q-01 n=10, got %+v", q1)
	}
	m1, ok := payload.Questions["mayuan:m-01"]
	if !ok || m1.TopTrap == nil || m1.TopTrap.Key != "B" || m1.TopTrap.Kind != "missed" {
		t.Fatalf("expected mayuan:m-01 missed trap B, got %+v", m1)
	}

	// ETag 304 check
	req304 := httptest.NewRequest(http.MethodGet, "/api/v1/courses/mayuan/telemetry/stats", nil)
	req304.Header.Set("If-None-Match", rec.Header().Get("ETag"))
	rec304 := httptest.NewRecorder()
	mux.ServeHTTP(rec304, req304)
	if rec304.Code != http.StatusNotModified {
		t.Fatalf("expected 304, got %d", rec304.Code)
	}

	// Explicit attemptNumber: 0 or 2 via JSON must still be rejected as non_first_attempt
	zero := 0
	two := 2
	if acc := eng.IngestEvents("mayuan", "client-zero", "198.51.100.99", []AnswerEvent{
		{QuestionID: "mayuan:q-02", Selected: []string{"C"}, DurationMs: 9000, AttemptNumber: &zero, Source: "practice"},
		{QuestionID: "mayuan:q-03", Selected: []string{"C"}, DurationMs: 9000, AttemptNumber: &two, Source: "practice"},
	}); acc != 0 {
		t.Fatalf("expected explicit attemptNumber 0/2 rejected, got accepted=%d", acc)
	}

	// Stop triggers final SQLite group-commit flush
	if err := eng.Stop(ctx); err != nil {
		t.Fatalf("Stop: %v", err)
	}

	// Reload into a brand-new Engine instance from SQLite and verify state survived!
	eng2 := NewEngine(cfg, st, cat)
	if err := eng2.LoadFromStore(ctx); err != nil {
		t.Fatalf("LoadFromStore: %v", err)
	}
	if eng2.PublishedCount("mayuan") != 2 {
		t.Fatalf("expected 2 restored published questions, got %d", eng2.PublishedCount("mayuan"))
	}
}

func BenchmarkEvaluateEvent(b *testing.B) {
	cat := makeTestCatalog()
	meta := cat["mayuan"]["mayuan:q-01"]
	qState := NewQuestionState(meta)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		sess := newSessionState(1)
		dec := EvaluateEventInSession(meta, []string{"C"}, 9000, 1, "practice", false, false, qState, sess)
		if dec.Accepted {
			ApplyAcceptedToQuestion(meta, []string{"C"}, dec, qState)
		}
	}
}

func BenchmarkServeStatsSnapshot(b *testing.B) {
	cat := makeTestCatalog()
	eng := NewEngine(DefaultConfig(), nil, cat)
	for i := 0; i < 10; i++ {
		eng.IngestEvents("mayuan", fmt.Sprintf("c-%d", i), fmt.Sprintf("10.0.0.%d", i+1), []AnswerEvent{
			{QuestionID: "mayuan:q-01", Selected: []string{"C"}, DurationMs: 9000, Source: "practice"},
		})
	}
	eng.ForceRebuildSnapshots()
	mux := http.NewServeMux()
	eng.RegisterRoutes(mux, httpx.DefaultIPExtractor())

	req := httptest.NewRequest(http.MethodGet, "/api/v1/courses/mayuan/telemetry/stats", nil)
	req.Header.Set("Accept-Encoding", "br")
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
	}
}

func TestMySQLUpsertSQLDialectAndIntegration(t *testing.T) {
	qSQL := questionStatsUpsertSQL(true)
	rSQL := rejectionStatsUpsertSQL(true)
	if strings.Contains(strings.ToUpper(qSQL), "ON CONFLICT") || !strings.Contains(strings.ToUpper(qSQL), "ON DUPLICATE KEY UPDATE") {
		t.Fatalf("invalid MySQL question upsert SQL: %s", qSQL)
	}
	if strings.Contains(strings.ToUpper(rSQL), "ON CONFLICT") || !strings.Contains(strings.ToUpper(rSQL), "ON DUPLICATE KEY UPDATE") {
		t.Fatalf("invalid MySQL rejection upsert SQL: %s", rSQL)
	}

	dsn := os.Getenv("TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("TEST_MYSQL_DSN not set; skipping live MySQL telemetry integration test")
	}
	st, err := store.OpenConfig(store.Config{MySQLDSN: dsn})
	if err != nil {
		t.Fatalf("open mysql store: %v", err)
	}
	defer st.Close()

	cfg := DefaultConfig()
	cfg.MinSamples = 5
	cat := makeTestCatalog()
	eng := NewEngine(cfg, st, cat)

	for i := 0; i < 6; i++ {
		eng.IngestEvents("mayuan", fmt.Sprintf("my-it-%d", i), fmt.Sprintf("10.1.0.%d", i+1), []AnswerEvent{
			{QuestionID: "mayuan:q-01", Selected: []string{"C"}, DurationMs: 9000, Source: "practice"},
		})
	}
	// Trigger a rejection too so rejection_stats MySQL UPSERT is exercised
	eng.IngestEvents("mayuan", "my-it-bad", "10.1.0.99", []AnswerEvent{
		{QuestionID: "mayuan:does-not-exist", Selected: []string{"A"}, DurationMs: 9000, Source: "practice"},
	})

	ctx := context.Background()
	if err := eng.FlushNow(ctx); err != nil {
		t.Fatalf("MySQL FlushNow 1: %v", err)
	}
	// Second flush exercises ON DUPLICATE KEY UPDATE path
	eng.IngestEvents("mayuan", "my-it-extra", "10.1.0.77", []AnswerEvent{
		{QuestionID: "mayuan:q-01", Selected: []string{"A"}, DurationMs: 9000, Source: "practice"},
	})
	if err := eng.FlushNow(ctx); err != nil {
		t.Fatalf("MySQL FlushNow 2: %v", err)
	}

	eng2 := NewEngine(cfg, st, cat)
	if err := eng2.LoadFromStore(ctx); err != nil {
		t.Fatalf("MySQL LoadFromStore: %v", err)
	}
	if eng2.PublishedCount("mayuan") < 1 {
		t.Fatalf("expected >=1 published question after MySQL reload, got %d", eng2.PublishedCount("mayuan"))
	}
}
