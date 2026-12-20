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
