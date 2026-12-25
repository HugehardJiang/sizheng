package errata

import (
	"context"
	"encoding/json"
	"errors"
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

func TestErrataAntiAbuseVotingAndWeightedDisputed(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "errata_v14.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	authSvc := auth.NewService(st, httpx.DefaultIPExtractor())
	mkUser := func(name string, answered bool) *auth.UserDTO {
		u, err := authSvc.CreateUserCLI(ctx, name, "Password123", name, "", "user")
		if err != nil {
			t.Fatalf("create %s: %v", name, err)
		}
		if answered {
			_, _ = st.WriteDB.ExecContext(ctx, `
				INSERT INTO user_question_records (user_id, course_id, question_id, attempts, last_attempt_at_ms, last_result)
				VALUES (?, 'mayuan', 'mayuan:q-50', 1, 1700000000000, 'wrong')
			`, u.ID)
		}
		return u
	}

	unanswered := mkUser("unans", false)
	reporter := mkUser("reporter", true)
	v1 := mkUser("voter1", true)
	v2 := mkUser("voter2", true)
	v3 := mkUser("voter3", true)
	v4 := mkUser("voter4", true)
	vSameIP := mkUser("vsameip", true)

	svc, err := NewService(ctx, st, []string{"mayuan", "xigai"})
	if err != nil {
		t.Fatalf("new errata service: %v", err)
	}

	// 1. Answer-gating on report submission
	if _, err := svc.SubmitReportWithOptions(ctx, *unanswered, SubmitReportOptions{
		CourseID:   "mayuan",
		QuestionID: "mayuan:q-50",
		Category:   "wrong_answer",
		Detail:     "我还没做过这题就来报错",
	}); err != ErrAnswerRequired {
		t.Fatalf("expected ErrAnswerRequired on report, got %v", err)
	}

	// 2. Reporter submits valid report; duplicate open report rejected
	rep, err := svc.SubmitReportWithOptions(ctx, *reporter, SubmitReportOptions{
		CourseID:        "mayuan",
		QuestionID:      "mayuan:q-50",
		Category:        "wrong_answer",
		SuggestedAnswer: "C",
		Detail:          "教材新版第 88 页明确选项 C 才是正确答案",
		IPPrefix:        "20.0.1.0/24",
	})
	if err != nil {
		t.Fatalf("submit report: %v", err)
	}
	if _, err := svc.SubmitReportWithOptions(ctx, *reporter, SubmitReportOptions{
		CourseID:   "mayuan",
		QuestionID: "mayuan:q-50",
		Category:   "typo",
		Detail:     "重复提交第二条 open 报错",
	}); err != ErrDuplicateOpenReport {
		t.Fatalf("expected ErrDuplicateOpenReport, got %v", err)
	}

	// 3. Self-vote & unanswered vote blocked
	if _, err := svc.VoteReport(ctx, *reporter, rep.ID, "agree", "20.0.1.0/24"); err != ErrSelfVoteForbidden {
		t.Fatalf("expected ErrSelfVoteForbidden, got %v", err)
	}
	if _, err := svc.VoteReport(ctx, *unanswered, rep.ID, "agree", "20.0.9.0/24"); err != ErrAnswerRequired {
		t.Fatalf("expected ErrAnswerRequired on vote, got %v", err)
	}

	// 4. Boost trust on voters to trigger weighted disputed via 4 agree votes (even with only 1 report!)
	for _, u := range []*auth.UserDTO{v1, v2, v3, v4} {
		_, _ = st.WriteDB.ExecContext(ctx, `UPDATE users SET trust_level = 2 WHERE id = ?`, u.ID)
		u.TrustLevel = 2
	}
	if _, err := svc.VoteReport(ctx, *v1, rep.ID, "agree", "20.0.2.0/24"); err != nil {
		t.Fatalf("v1 vote: %v", err)
	}
	if _, err := svc.VoteReport(ctx, *vSameIP, rep.ID, "agree", "20.0.2.0/24"); err != nil {
		t.Fatalf("vSameIP vote: %v", err)
	}
	var sameIPW float64
	_ = st.ReadDB.QueryRowContext(ctx, `SELECT weight FROM errata_report_votes WHERE report_id = ? AND user_id = ?`, rep.ID, vSameIP.ID).Scan(&sameIPW)
	if sameIPW >= 0.5 {
		t.Fatalf("expected IP brigade discount on errata vote, got %v", sameIPW)
	}

	_, _ = svc.VoteReport(ctx, *v2, rep.ID, "agree", "20.0.3.0/24")
	_, _ = svc.VoteReport(ctx, *v3, rep.ID, "agree", "20.0.4.0/24")
	vres, err := svc.VoteReport(ctx, *v4, rep.ID, "agree", "20.0.5.0/24")
	if err != nil {
		t.Fatalf("v4 vote: %v", err)
	}
	if vres.AgreeCount != 5 || vres.WeightedScore < 3.0 {
		t.Fatalf("expected 5 agrees & weightedScore >= 3.0, got %+v", vres)
	}

	// Verify openCounts and disputed in snapshot JSON
	snap, err := svc.Snapshot(ctx, "mayuan")
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	var body struct {
		OpenCounts map[string]int          `json:"openCounts"`
		Disputed   map[string]DisputedInfo `json:"disputed"`
	}
	if err := json.Unmarshal(snap.Raw, &body); err != nil {
		t.Fatalf("unmarshal snapshot: %v", err)
	}
	if body.OpenCounts["mayuan:q-50"] != 1 {
		t.Fatalf("expected openCounts[mayuan:q-50]=1, got %+v", body.OpenCounts)
	}
	if _, ok := body.Disputed["mayuan:q-50"]; !ok {
		t.Fatalf("expected weighted community endorsement to mark mayuan:q-50 disputed, got %+v", body.Disputed)
	}

	// Verify ListQuestionErrata returns viewer's vote state
	list, hasPatch, err := svc.ListQuestionErrata(ctx, "mayuan:q-50", v1)
	if err != nil || hasPatch || len(list) != 1 || list[0].MyVote != "agree" || list[0].AgreeCount != 5 {
		t.Fatalf("unexpected ListQuestionErrata: len=%d hasPatch=%v list=%+v err=%v", len(list), hasPatch, list, err)
	}

	// Verify ListMyReports includes peer vote counts so reporter sees community endorsement
	myReps, err := svc.ListMyReports(ctx, reporter.ID)
	if err != nil || len(myReps) != 1 || myReps[0].AgreeCount != 5 || myReps[0].WeightedScore < 3.0 {
		t.Fatalf("expected ListMyReports to include AgreeCount=5, got list=%+v err=%v", myReps, err)
	}
}

func TestPrunePatchesUpToPreservesNewerVersions(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "prune.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	authSvc := auth.NewService(st, httpx.DefaultIPExtractor())
	adm, err := authSvc.CreateUserCLI(ctx, "adminp", "Password123", "Adm", "", "admin")
	if err != nil {
		t.Fatal(err)
	}
	svc, err := NewService(ctx, st, []string{"mayuan", "xigai"})
	if err != nil {
		t.Fatal(err)
	}

	s1 := "stem1"
	s2 := "stem2"
	s3 := "stem3"
	v1, err := svc.UpsertPatch(ctx, adm.ID, "mayuan", "mayuan:q1", QuestionPatchFields{Stem: &s1}, nil, false, "")
	if err != nil {
		t.Fatal(err)
	}
	v2, err := svc.UpsertPatch(ctx, adm.ID, "mayuan", "mayuan:q2", QuestionPatchFields{Stem: &s2}, nil, false, "")
	if err != nil {
		t.Fatal(err)
	}
	v3, err := svc.UpsertPatch(ctx, adm.ID, "xigai", "xigai:q3", QuestionPatchFields{Stem: &s3}, nil, false, "")
	if err != nil {
		t.Fatal(err)
	}
	if !(v1 < v2 && v2 < v3) {
		t.Fatalf("expected strictly increasing versions: %d, %d, %d", v1, v2, v3)
	}

	deleted, err := svc.PrunePatchesUpTo(ctx, v2, "")
	if err != nil {
		t.Fatalf("PrunePatchesUpTo failed: %v", err)
	}
	if deleted != 2 {
		t.Fatalf("expected 2 deleted patches, got %d", deleted)
	}

	remaining, err := svc.ListPatches(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(remaining) != 1 || remaining[0].QuestionID != "xigai:q3" {
		t.Fatalf("expected only xigai:q3 (v%d) to remain, got %+v", v3, remaining)
	}
}

type staticAnswerChecker bool

func (s staticAnswerChecker) HasAnswered(_ context.Context, _ int64, _, _ string) (bool, error) {
	return bool(s), nil
}

func TestAdminSubmitErrataFromCommentBypassesGuards(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "admin_errata.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	authSvc := auth.NewService(st, httpx.DefaultIPExtractor())
	adm, err := authSvc.CreateUserCLI(ctx, "adm_comment", "Password123", "Adm", "", "admin")
	if err != nil {
		t.Fatal(err)
	}
	stu, err := authSvc.CreateUserCLI(ctx, "stu_comment", "Password123", "Stu", "", "user")
	if err != nil {
		t.Fatal(err)
	}

	svc, err := NewService(ctx, st, []string{"mayuan", "xigai"})
	if err != nil {
		t.Fatal(err)
	}
	svc.SetAnswerChecker(staticAnswerChecker(false))

	// Normal user who has not answered must still be blocked by answer-gating.
	_, err = svc.SubmitReportWithOptions(ctx, *stu, SubmitReportOptions{
		CourseID:        "mayuan",
		QuestionID:      "mayuan:q-comment-1",
		Category:        "wrong_answer",
		SuggestedAnswer: "B",
		Detail:          "这题答案好像应该是B",
	})
	if !errors.Is(err, ErrAnswerRequired) {
		t.Fatalf("expected ErrAnswerRequired for unanswered student, got %v", err)
	}

	// Admin quoting a noisy/repetitive comment succeeds even without answering.
	rep, err := svc.SubmitReportWithOptions(ctx, *adm, SubmitReportOptions{
		CourseID:        "mayuan",
		QuestionID:      "mayuan:q-comment-1",
		Category:        "wrong_answer",
		SuggestedAnswer: "B",
		Detail:          "[评论转报错 @stu] 答案错了啊啊啊啊选B",
	})
	if err != nil {
		t.Fatalf("expected admin report from comment to succeed, got %v", err)
	}
	if rep.Status != "open" || rep.QuestionID != "mayuan:q-comment-1" {
		t.Fatalf("unexpected admin report: %+v", rep)
	}

	groups, err := svc.AdminListReportGroups(ctx, "open", "mayuan")
	if err != nil {
		t.Fatalf("AdminListReportGroups: %v", err)
	}
	if len(groups) != 1 || groups[0].QuestionID != "mayuan:q-comment-1" || groups[0].OpenCount != 1 {
		t.Fatalf("expected admin report group to appear, got %+v", groups)
	}
}
