package community

import (
	"context"
	"path/filepath"
	"testing"

	"sizheng/internal/auth"
	"sizheng/internal/httpx"
	"sizheng/internal/store"
)

func TestAnswerGatingShadowPendingAndModeration(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "comm.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	authSvc := auth.NewService(st, httpx.DefaultIPExtractor())
	alice, err := authSvc.CreateUserCLI(ctx, "alice", "Password123", "Alice", "", "user")
	if err != nil {
		t.Fatalf("create alice: %v", err)
	}
	bob, err := authSvc.CreateUserCLI(ctx, "bob", "Password123", "Bob", "", "user")
	if err != nil {
		t.Fatalf("create bob: %v", err)
	}
	admin, err := authSvc.CreateUserCLI(ctx, "rootadmin", "Password123", "Admin", "", "admin")
	if err != nil {
		t.Fatalf("create admin: %v", err)
	}

	svc := NewService(st, NewDefaultFilter())

	// 1. Answer gating: Alice has NOT answered mayuan:q-1 -> must fail with ErrAnswerRequired!
	if _, _, err := svc.CreateComment(ctx, *alice, "mayuan", "mayuan:q-1", "mnemonic", "口诀：实践是检验真理的唯一标准", nil); err != ErrAnswerRequired {
		t.Fatalf("expected ErrAnswerRequired before answering, got %v", err)
	}

	// Mark mayuan:q-1 answered by Alice
	_, err = st.WriteDB.ExecContext(ctx, `
		INSERT INTO user_question_records (user_id, course_id, question_id, attempts, last_attempt_at_ms, last_result)
		VALUES (?, 'mayuan', 'mayuan:q-1', 1, 1700000000000, 'correct')
	`, alice.ID)
	if err != nil {
		t.Fatalf("insert record: %v", err)
	}

	// 2. Blocked word rejected
	if _, _, err := svc.CreateComment(ctx, *alice, "mayuan", "mayuan:q-1", "trap", "这里卖答案包过", nil); err == nil {
		t.Fatal("expected blocked word to be rejected")
	}

	// 3. New user (<30 questions) creates comment -> shadow pending!
	c, shadow, err := svc.CreateComment(ctx, *alice, "mayuan", "mayuan:q-1", "confusion", "易混点：区分感性认识和理性认识", nil)
	if err != nil {
		t.Fatalf("create comment failed: %v", err)
	}
	if !shadow || c.Status != "pending" || c.Tag != "distinction" {
		t.Fatalf("expected shadow pending + normalized distinction tag, got shadow=%v comment=%+v", shadow, c)
	}

	// Author (Alice) sees her own pending comment
	listAlice, _, err := svc.ListQuestionComments(ctx, "mayuan:q-1", "hot", 20, 0, alice)
	if err != nil || len(listAlice) != 1 {
		t.Fatalf("author should see own pending comment, got len=%d err=%v", len(listAlice), err)
	}

	// Another user (Bob) and Guest MUST NOT see Alice's pending comment,
	// MUST NOT be able to like/probe it, and MUST NOT be able to attach a reply to it!
	listBob, _, err := svc.ListQuestionComments(ctx, "mayuan:q-1", "hot", 20, 0, bob)
	if err != nil || len(listBob) != 0 {
		t.Fatalf("other user must NOT see pending comment, got len=%d", len(listBob))
	}
	if _, _, err := svc.ToggleLike(ctx, bob.ID, c.ID); err != ErrCommentNotFound {
		t.Fatalf("bob MUST NOT be able to like Alice's pending comment, got err=%v", err)
	}
	_, _ = st.WriteDB.ExecContext(ctx, `
		INSERT INTO user_question_records (user_id, course_id, question_id, attempts, last_attempt_at_ms, last_result)
		VALUES (?, 'mayuan', 'mayuan:q-1', 1, 1700000000000, 'correct')
	`, bob.ID)
	bobReply, _, err := svc.CreateComment(ctx, *bob, "mayuan", "mayuan:q-1", "mnemonic", "尝试挂载到别人的待审评论", &c.ID)
	if err != nil {
		t.Fatalf("bob comment failed: %v", err)
	}
	if bobReply.ParentID != nil {
		t.Fatalf("bob MUST NOT attach parentId to another user's pending comment, got parentId=%v", *bobReply.ParentID)
	}
	listGuest, _, err := svc.ListQuestionComments(ctx, "mayuan:q-1", "hot", 20, 0, nil)
	if err != nil || len(listGuest) != 0 {
		t.Fatalf("guest must NOT see pending comment, got len=%d", len(listGuest))
	}

	// Unknown course returns ErrUnknownCourse without growing countCache
	if _, _, err := svc.GetCourseCounts(ctx, "attacker-random-course"); err != ErrUnknownCourse {
		t.Fatalf("expected ErrUnknownCourse, got %v", err)
	}
	if len(svc.countCache) != 0 {
		t.Fatalf("expected countCache to remain empty on unknown course, got %d", len(svc.countCache))
	}

	// Admin sees both pending comments and approves Alice's
	listAdmin, _, err := svc.ListQuestionComments(ctx, "mayuan:q-1", "hot", 20, 0, admin)
	if err != nil || len(listAdmin) != 2 {
		t.Fatalf("admin should see both pending comments, got len=%d", len(listAdmin))
	}
	if n, err := svc.AdminModerateComments(ctx, []int64{c.ID}, "approve"); err != nil || n != 1 {
		t.Fatalf("approve failed: n=%d err=%v", n, err)
	}

	// Now Bob sees Alice's approved comment + his own pending comment and can like Alice's
	listBob2, _, err := svc.ListQuestionComments(ctx, "mayuan:q-1", "hot", 20, 0, bob)
	if err != nil || len(listBob2) != 2 {
		t.Fatalf("bob should now see approved comment + own pending, got len=%d", len(listBob2))
	}
	liked, cnt, err := svc.ToggleLike(ctx, bob.ID, c.ID)
	if err != nil || !liked || cnt != 1 {
		t.Fatalf("toggle like failed: liked=%v cnt=%d err=%v", liked, cnt, err)
	}
}

func TestPledgeAntiAbuseCommentReportAndWeightedAutoHide(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "comm_v14.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	authSvc := auth.NewService(st, httpx.DefaultIPExtractor())
	mkUser := func(name string, trust int) *auth.UserDTO {
		u, err := authSvc.CreateUserCLI(ctx, name, "Password123", name, "", "user")
		if err != nil {
			t.Fatalf("create %s: %v", name, err)
		}
		if trust > 0 {
			_, _ = st.WriteDB.ExecContext(ctx, `UPDATE users SET trust_level = ? WHERE id = ?`, trust, u.ID)
			u.TrustLevel = trust
		}
		_, _ = st.WriteDB.ExecContext(ctx, `
			INSERT INTO user_question_records (user_id, course_id, question_id, attempts, last_attempt_at_ms, last_result)
			VALUES (?, 'mayuan', 'mayuan:q-10', 1, 1700000000000, 'correct')
		`, u.ID)
		return u
	}

	author := mkUser("author", 1)
	r1 := mkUser("rep1", 2)
	r2 := mkUser("rep2", 2)
	r3 := mkUser("rep3", 2)
	rSameIP := mkUser("repsameip", 0)

	svc := NewService(st, NewDefaultFilter())

	// 1. First comment without accepting pledge fails with ErrPledgeRequired
	_, _, err = svc.CreateCommentWithOptions(ctx, *author, CreateCommentOptions{
		CourseID:   "mayuan",
		QuestionID: "mayuan:q-10",
		Tag:        "mnemonic",
		Content:    "首次评论未签公约应该被拦截",
	})
	if err != ErrPledgeRequired {
		t.Fatalf("expected ErrPledgeRequired, got %v", err)
	}

	// 2. Submitting with PledgeAccepted: true persists pledge and succeeds
	c, shadow, err := svc.CreateCommentWithOptions(ctx, *author, CreateCommentOptions{
		CourseID:       "mayuan",
		QuestionID:     "mayuan:q-10",
		Tag:            "mnemonic",
		Content:        "实践是检验真理的唯一标准，牢记唯一二字",
		PledgeAccepted: true,
	})
	if err != nil || shadow || c.Status != "approved" {
		t.Fatalf("expected approved comment with pledge, got c=%+v shadow=%v err=%v", c, shadow, err)
	}

	// 3. Gibberish / repetition flood blocked
	if _, _, err := svc.CreateCommentWithOptions(ctx, *author, CreateCommentOptions{
		CourseID:   "mayuan",
		QuestionID: "mayuan:q-10",
		Tag:        "trap",
		Content:    "！！！！！！！！！！！！！！！！",
	}); err == nil {
		t.Fatal("expected gibberish/symbol flood to be blocked")
	}

	// 4. Duplicate content blocked
	if _, _, err := svc.CreateCommentWithOptions(ctx, *author, CreateCommentOptions{
		CourseID:   "mayuan",
		QuestionID: "mayuan:q-10",
		Tag:        "mnemonic",
		Content:    "实践是检验真理的唯一标准，牢记唯一二字",
	}); err != ErrDuplicateContent {
		t.Fatalf("expected ErrDuplicateContent, got %v", err)
	}

	// 5. Self-report forbidden
	if _, _, err := svc.ReportComment(ctx, *author, c.ID, "spam_ad", "test", "1.1.1.0/24"); err != ErrSelfReportForbidden {
		t.Fatalf("expected ErrSelfReportForbidden, got %v", err)
	}

	// 6. First valid report + duplicate report conflict
	autoHidden, cnt, err := svc.ReportComment(ctx, *r1, c.ID, "misleading", "解释有误", "10.0.1.0/24")
	if err != nil || autoHidden || cnt != 1 {
		t.Fatalf("rep1 report unexpected: hidden=%v cnt=%d err=%v", autoHidden, cnt, err)
	}
	if _, _, err := svc.ReportComment(ctx, *r1, c.ID, "spam_ad", "again", "10.0.1.0/24"); err != ErrAlreadyReported {
		t.Fatalf("expected ErrAlreadyReported, got %v", err)
	}

	// 7. Same IP-prefix report gets brigading discount (still only 2 reporters, not hidden)
	autoHidden, cnt, err = svc.ReportComment(ctx, *rSameIP, c.ID, "spam_ad", "same ip", "10.0.1.0/24")
	if err != nil || autoHidden || cnt != 2 {
		t.Fatalf("same-ip report unexpected: hidden=%v cnt=%d err=%v", autoHidden, cnt, err)
	}
	var wSameIP float64
	_ = st.ReadDB.QueryRowContext(ctx, `SELECT weight FROM comment_reports WHERE comment_id = ? AND reporter_id = ?`, c.ID, rSameIP.ID).Scan(&wSameIP)
	if wSameIP >= 0.5 {
		t.Fatalf("expected IP brigading discount to lower weight < 0.5, got %v", wSameIP)
	}

	// 8. Because rSameIP was IP-brigade discounted (0.25), r1(0.90) + rSameIP(0.25) + r2(0.90) = 2.05 < 2.20 -> NOT hidden yet!
	autoHidden, cnt, err = svc.ReportComment(ctx, *r2, c.ID, "misleading", "确实容易误导", "10.0.2.0/24")
	if err != nil || autoHidden || cnt != 3 {
		t.Fatalf("expected IP-discounted total (2.05) not to hide yet, hidden=%v cnt=%d err=%v", autoHidden, cnt, err)
	}

	// 9. 4th reporter (3rd independent IP) pushes weighted sum to 2.95 >= 2.20 -> auto-hidden to pending!
	autoHidden, cnt, err = svc.ReportComment(ctx, *r3, c.ID, "misleading", "确实有误", "10.0.3.0/24")
	if err != nil || !autoHidden || cnt != 4 {
		t.Fatalf("expected auto-hide on 3rd independent IP report, hidden=%v cnt=%d err=%v", autoHidden, cnt, err)
	}

	// Admin reported queue surfaces the comment with reportCount = 4
	repList, total, err := svc.AdminListComments(ctx, "reported", "mayuan", "", 20, 0)
	if err != nil || total != 1 || len(repList) != 1 || repList[0].ReportCount != 4 {
		t.Fatalf("expected 1 reported comment with count 4, got total=%d list=%+v err=%v", total, repList, err)
	}

	// Admin rejects -> marks reports actioned and records strike on author
	if n, err := svc.AdminModerateComments(ctx, []int64{c.ID}, "reject"); err != nil || n != 1 {
		t.Fatalf("admin reject failed: n=%d err=%v", n, err)
	}
	var strikes int
	_ = st.ReadDB.QueryRowContext(ctx, `SELECT abuse_strikes FROM user_community_meta WHERE user_id = ?`, author.ID).Scan(&strikes)
	if strikes != 1 {
		t.Fatalf("expected author to receive 1 strike after reject, got %d", strikes)
	}
	var openReports int
	_ = st.ReadDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM comment_reports WHERE comment_id = ? AND status = 'open'`, c.ID).Scan(&openReports)
	if openReports != 0 {
		t.Fatalf("expected open reports resolved after reject, got %d", openReports)
	}
}
