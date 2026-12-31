package leaderboard

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync"
	"testing"

	"sizheng/internal/auth"
	"sizheng/internal/httpx"
	"sizheng/internal/store"
	syncsvc "sizheng/internal/sync"
)

func seedRecords(t *testing.T, delta *syncsvc.DeltaService, userID int64, courseID string, count, correctCount int, mastered bool, examScore float64) {
	t.Helper()
	recs := make([]syncsvc.DeltaRecord, 0, count)
	for i := 0; i < count; i++ {
		corr := 0
		wrong := 1
		consec := 0
		inWrong := true
		lastRes := "wrong"
		if i < correctCount {
			corr = 1
			wrong = 0
			lastRes = "correct"
			if mastered {
				consec = 2
				inWrong = false
			} else {
				consec = 1
				inWrong = false
			}
		}
		recs = append(recs, syncsvc.DeltaRecord{
			CourseID:           courseID,
			QuestionID:         fmt.Sprintf("%s:q-%03d", courseID, i),
			Attempts:           1 + consec,
			CorrectCount:       corr,
			WrongCount:         wrong,
			ConsecutiveCorrect: consec,
			InWrongBook:        inWrong,
			LastAttemptAt:      1735600000000 + int64(i),
			LastResult:         lastRes,
		})
	}
	var exams []syncsvc.DeltaExam
	if examScore > 0 {
		exams = append(exams, syncsvc.DeltaExam{
			ExamID:    fmt.Sprintf("%s:ex-%d", courseID, userID),
			CourseID:  courseID,
			Score:     examScore,
			CreatedAt: 1735600005000,
			Payload:   json.RawMessage(`{"id":"ok"}`),
		})
	}
	if _, err := delta.SyncDelta(context.Background(), userID, syncsvc.DeltaRequest{
		Records: recs,
		Exams:   exams,
	}); err != nil {
		t.Fatalf("seed SyncDelta: %v", err)
	}
}

func TestReciprocalLeaderboardPrivacyAndRankings(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "lb.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	authSvc := auth.NewService(st, httpx.DefaultIPExtractor())
	deltaSvc := syncsvc.NewDeltaService(st)
	lbSvc := NewService(st)
	deltaSvc.SetOnStatsUpdated(func(int64) { lbSvc.InvalidateLocalCache() })

	mux := http.NewServeMux()
	authSvc.RegisterRoutes(mux)
	lbSvc.RegisterRoutes(mux, authSvc)

	alice, _ := authSvc.CreateUserCLI(ctx, "alice", "Password123", "Alice", "", "user")
	bob, _ := authSvc.CreateUserCLI(ctx, "bob", "Password123", "Bob", "", "user")
	carol, _ := authSvc.CreateUserCLI(ctx, "carol", "Password123", "Carol", "", "user")
	hidden, _ := authSvc.CreateUserCLI(ctx, "hidden_one", "Password123", "Hidden", "", "user")
	bannedUser, _ := authSvc.CreateUserCLI(ctx, "bad_user", "Password123", "Bad", "", "user")
	if err := authSvc.AdminSetBanned(ctx, bannedUser.ID, true); err != nil {
		t.Fatalf("ban user: %v", err)
	}

	_, aliceTok, _ := authSvc.Login(ctx, "alice", "Password123", "test", "127.0.0.0/24")
	_, bobTok, _ := authSvc.Login(ctx, "bob", "Password123", "test", "127.0.0.0/24")
	_, hiddenTok, _ := authSvc.Login(ctx, "hidden_one", "Password123", "test", "127.0.0.0/24")

	// Seed pre-existing progress BEFORE opting in to test automatic backfill on opt-in.
	seedRecords(t, deltaSvc, alice.ID, "mayuan", 60, 54, true, 92)  // 90% acc, 60 q, 54 mastered, 92 exam
	seedRecords(t, deltaSvc, bob.ID, "mayuan", 55, 55, false, 84)   // 100% acc, 55 q, 0 mastered, 84 exam
	seedRecords(t, deltaSvc, carol.ID, "mayuan", 10, 10, true, 0)   // 100% acc but <50 Q (unqualified for accuracy!)
	seedRecords(t, deltaSvc, hidden.ID, "mayuan", 120, 120, true, 100) // MUST stay invisible
	seedRecords(t, deltaSvc, bannedUser.ID, "mayuan", 200, 200, true, 100)
	// Also seed xigai for alice only
	seedRecords(t, deltaSvc, alice.ID, "xigai", 20, 15, true, 75)

	fetchBoard := func(token, query string) BoardResponse {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/leaderboard"+query, nil)
		if token != "" {
			req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: token})
		}
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET leaderboard status %d: %s", rec.Code, rec.Body.String())
		}
		if cc := rec.Header().Get("Cache-Control"); cc != "private, no-store" {
			t.Fatalf("expected Cache-Control private, no-store, got %q", cc)
		}
		var out BoardResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatalf("unmarshal board: %v", err)
		}
		return out
	}

	postOptIn := func(token string, opted bool) {
		body := fmt.Sprintf(`{"optedIn":%v}`, opted)
		req := httptest.NewRequest(http.MethodPost, "/api/v1/leaderboard/opt-in", bytes.NewBufferString(body))
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: token})
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("POST opt-in status %d: %s", rec.Code, rec.Body.String())
		}
	}

	// 1. Anonymous user sees zero entries and no me
	anon := fetchBoard("", "?course=all&sort=attempted")
	if anon.Authenticated || anon.OptedIn || len(anon.Entries) != 0 || anon.Me != nil {
		t.Fatalf("anonymous leaked data: %+v", anon)
	}

	// 2. Non-opted-in user sees zero entries and no me
	unopted := fetchBoard(hiddenTok, "?course=all&sort=attempted")
	if !unopted.Authenticated || unopted.OptedIn || len(unopted.Entries) != 0 || unopted.Me != nil {
		t.Fatalf("non-opted user leaked data: %+v", unopted)
	}

	// 3. Opt in alice, bob, carol, and even banned user (banned must stay excluded!)
	postOptIn(aliceTok, true)
	postOptIn(bobTok, true)
	if _, err := lbSvc.SetOptIn(ctx, carol.ID, true); err != nil {
		t.Fatal(err)
	}
	if _, err := lbSvc.SetOptIn(ctx, bannedUser.ID, true); err != nil {
		t.Fatal(err)
	}

	// Hidden and banned must NEVER appear; participantCount must be 3.
	bAtt := fetchBoard(aliceTok, "?course=mayuan&sort=attempted")
	if !bAtt.OptedIn || bAtt.ParticipantCount != 3 || bAtt.QualifiedCount != 3 {
		t.Fatalf("unexpected attempted board meta: %+v", bAtt)
	}
	if len(bAtt.Entries) != 3 || bAtt.Entries[0].Username != "alice" || !bAtt.Entries[0].IsMe ||
		bAtt.Entries[1].Username != "bob" || bAtt.Entries[2].Username != "carol" {
		t.Fatalf("unexpected attempted order: %+v", bAtt.Entries)
	}
	if bAtt.Me == nil || bAtt.Me.Rank != 1 || !bAtt.Me.Qualified {
		t.Fatalf("unexpected alice Me: %+v", bAtt.Me)
	}

	// Mastered board excludes bob (0 mastered)
	bMaster := fetchBoard(bobTok, "?course=mayuan&sort=mastered")
	if len(bMaster.Entries) != 2 || bMaster.Entries[0].Username != "alice" || bMaster.Entries[1].Username != "carol" {
		t.Fatalf("unexpected mastered order: %+v", bMaster.Entries)
	}
	if bMaster.Me == nil || bMaster.Me.Qualified || bMaster.Me.Rank != 0 {
		t.Fatalf("expected bob unqualified on mastered board, got %+v", bMaster.Me)
	}

	// Accuracy board enforces >= 50 attempted threshold (carol excluded; bob 100% beats alice 90%)
	bAcc := fetchBoard(aliceTok, "?course=mayuan&sort=accuracy")
	if len(bAcc.Entries) != 2 || bAcc.Entries[0].Username != "bob" || bAcc.Entries[1].Username != "alice" {
		t.Fatalf("unexpected accuracy order: %+v", bAcc.Entries)
	}

	// Exams board excludes carol (0 exams); alice 92 beats bob 84
	bExam := fetchBoard(aliceTok, "?course=mayuan&sort=exams")
	if len(bExam.Entries) != 2 || bExam.Entries[0].Username != "alice" || bExam.Entries[1].Username != "bob" {
		t.Fatalf("unexpected exams order: %+v", bExam.Entries)
	}

	// Cross-course "all" sums alice (60+20=80)
	bAll := fetchBoard(aliceTok, "?course=all&sort=attempted")
	if bAll.Entries[0].AttemptedQuestions != 80 {
		t.Fatalf("expected alice all-course attempted=80, got %d", bAll.Entries[0].AttemptedQuestions)
	}

	// Concurrent reads by alice and bob must never leak IsMe flag across responses
	var wg sync.WaitGroup
	for i := 0; i < 16; i++ {
		wg.Add(2)
		go func() {
			defer wg.Done()
			res := fetchBoard(aliceTok, "?course=mayuan&sort=attempted")
			for _, e := range res.Entries {
				if e.IsMe != (e.Username == "alice") {
					t.Errorf("IsMe race leak for alice: %+v", e)
				}
			}
		}()
		go func() {
			defer wg.Done()
			res := fetchBoard(bobTok, "?course=mayuan&sort=attempted")
			for _, e := range res.Entries {
				if e.IsMe != (e.Username == "bob") {
					t.Errorf("IsMe race leak for bob: %+v", e)
				}
			}
		}()
	}
	wg.Wait()

	// Opt-out immediately removes alice from bob's view AND blocks alice from viewing
	postOptIn(aliceTok, false)
	aliceAfter := fetchBoard(aliceTok, "?course=mayuan&sort=attempted")
	if aliceAfter.OptedIn || len(aliceAfter.Entries) != 0 || aliceAfter.Me != nil {
		t.Fatalf("expected opted-out alice to see nothing, got %+v", aliceAfter)
	}
	bobAfter := fetchBoard(bobTok, "?course=mayuan&sort=attempted")
	if bobAfter.ParticipantCount != 2 || bobAfter.Entries[0].Username != "bob" {
		t.Fatalf("expected alice removed from bob's board, got %+v", bobAfter)
	}
}

func TestLeaderboardNormalizesExamScoresAndFiltersMiniPapers(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "lb_norm.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	authSvc := auth.NewService(st, httpx.DefaultIPExtractor())
	deltaSvc := syncsvc.NewDeltaService(st)
	lbSvc := NewService(st)
	deltaSvc.SetOnStatsUpdated(func(int64) { lbSvc.InvalidateLocalCache() })

	stdUser, _ := authSvc.CreateUserCLI(ctx, "std_user", "Password123", "Std", "", "user")
	bigUser, _ := authSvc.CreateUserCLI(ctx, "big_user", "Password123", "Big", "", "user")
	miniUser, _ := authSvc.CreateUserCLI(ctx, "mini_user", "Password123", "Mini", "", "user")

	// Standard 100/100 (50Q) -> 100.0
	_, _ = deltaSvc.SyncDelta(ctx, stdUser.ID, syncsvc.DeltaRequest{
		Exams: []syncsvc.DeltaExam{{
			ExamID: "e-std", CourseID: "mayuan", Score: 100, CreatedAt: 1735600000000,
			Payload: json.RawMessage(`{"maxScore":100,"singleTotal":40,"multipleTotal":10}`),
		}},
	})
	// Custom 110/200 (100Q) -> 55.0 (must rank BELOW 100/100!)
	_, _ = deltaSvc.SyncDelta(ctx, bigUser.ID, syncsvc.DeltaRequest{
		Exams: []syncsvc.DeltaExam{{
			ExamID: "e-big", CourseID: "mayuan", Score: 110, CreatedAt: 1735600000000,
			Payload: json.RawMessage(`{"maxScore":200,"singleTotal":100,"multipleTotal":0}`),
		}},
	})
	// Mini 10/10 (5Q < 30 threshold) -> excluded from exam leaderboard!
	_, _ = deltaSvc.SyncDelta(ctx, miniUser.ID, syncsvc.DeltaRequest{
		Exams: []syncsvc.DeltaExam{{
			ExamID: "e-mini", CourseID: "mayuan", Score: 10, CreatedAt: 1735600000000,
			Payload: json.RawMessage(`{"maxScore":10,"singleTotal":5,"multipleTotal":0}`),
		}},
	})

	for _, u := range []*auth.UserDTO{stdUser, bigUser, miniUser} {
		if _, err := lbSvc.SetOptIn(ctx, u.ID, true); err != nil {
			t.Fatal(err)
		}
	}

	board, err := lbSvc.GetBoard(ctx, stdUser, "mayuan", "exams", 50)
	if err != nil {
		t.Fatal(err)
	}
	if len(board.Entries) != 2 {
		t.Fatalf("expected 2 qualifying entries (mini excluded), got %+v", board.Entries)
	}
	if board.Entries[0].Username != "std_user" || board.Entries[0].BestExamScore != 100.0 ||
		board.Entries[1].Username != "big_user" || board.Entries[1].BestExamScore != 55.0 {
		t.Fatalf("unexpected normalized exam ranking: %+v", board.Entries)
	}
}
