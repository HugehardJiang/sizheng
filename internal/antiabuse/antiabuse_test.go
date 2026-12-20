package antiabuse

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"sizheng/internal/store"
)

func TestCheckContentQuality(t *testing.T) {
	cases := []struct {
		text string
		ok   bool
	}{
		{"", false},
		{"   !!!？？？  ", false},
		{"哈哈哈哈哈哈哈哈哈哈哈哈哈哈哈哈", false},
		{"！！！！！！！！！！！！！！！！！！", false},
		{"11111111111111111", false},
		{"选A，排除C因为表述绝对", true},
		{"教材P45明确指出实践是检验真理的唯一标准", true},
		{"好记", true},
	}
	for _, tc := range cases {
		got, _ := CheckContentQuality(tc.text)
		if got != tc.ok {
			t.Errorf("CheckContentQuality(%q) = %v, want %v", tc.text, got, tc.ok)
		}
	}
}

func TestCheckDuplicateAndRaid(t *testing.T) {
	g := NewGuard(nil)
	ctx := context.Background()
	norm := NormalizeText("这是一条重复测试内容用于检测灌水")

	if dup, raid := g.CheckDuplicateOrRaid(ctx, "comment", 1, norm); dup || raid {
		t.Fatalf("first post should pass, got dup=%v raid=%v", dup, raid)
	}
	if dup, _ := g.CheckDuplicateOrRaid(ctx, "comment", 1, norm); !dup {
		t.Fatalf("same user repeat should be flagged as duplicate")
	}
	// Different users posting identical text -> raid triggers at 4th distinct user
	if _, raid := g.CheckDuplicateOrRaid(ctx, "comment", 2, norm); raid {
		t.Fatalf("2nd user should not trigger raid")
	}
	if _, raid := g.CheckDuplicateOrRaid(ctx, "comment", 3, norm); raid {
		t.Fatalf("3rd user should not trigger raid")
	}
	if _, raid := g.CheckDuplicateOrRaid(ctx, "comment", 4, norm); !raid {
		t.Fatalf("4th distinct user should trigger raid")
	}
}

func TestTrustWeightBrigadeAndPolarity(t *testing.T) {
	now := time.Now().UnixMilli()
	oldAcct := now - int64(48*time.Hour/time.Millisecond)

	if w := ComputeTrustWeight("admin", 0, now, 0, 10, now); w != 2.0 {
		t.Fatalf("admin weight = %v, want 2.0", w)
	}
	newUser := ComputeTrustWeight("user", 0, now, 0, 0, now)
	if newUser != 0.50 {
		t.Fatalf("new user weight = %v, want 0.50", newUser)
	}
	veteran := ComputeTrustWeight("user", 2, oldAcct, 150, 0, now)
	if veteran != 1.50 {
		t.Fatalf("veteran weight = %v, want 1.50", veteran)
	}
	penalized := ComputeTrustWeight("user", 0, now, 0, 5, now)
	if penalized != 0.15 {
		t.Fatalf("penalized weight = %v, want floor 0.15", penalized)
	}

	if d := ApplyIPBrigadeDiscount(1.0, 0); d != 1.0 {
		t.Fatalf("0 same IP = %v, want 1.0", d)
	}
	if d := ApplyIPBrigadeDiscount(1.0, 1); d != 0.5 {
		t.Fatalf("1 same IP = %v, want 0.5", d)
	}
	if d := ApplyIPBrigadeDiscount(1.0, 2); d != 0.2 {
		t.Fatalf("2 same IP = %v, want 0.2", d)
	}
	if d := ApplyIPBrigadeDiscount(1.0, 5); d != 0.05 {
		t.Fatalf("5 same IP = %v, want 0.05", d)
	}

	if p := ApplyPolarityAttenuation(1.0, "ADADADAD"); p != 1.0 {
		t.Fatalf("balanced polarity = %v, want 1.0", p)
	}
	if p := ApplyPolarityAttenuation(1.0, "AAAAAAAAAD"); p != 0.25 {
		t.Fatalf("90%% polarity = %v, want 0.25", p)
	}
	if p := ApplyPolarityAttenuation(1.0, "DDDDDDDDDDDD"); p != 0.10 {
		t.Fatalf("100%% 12-vote polarity = %v, want 0.10", p)
	}
}

func TestUserMetaPledgeStrikesCooldownAndVoteHistory(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "aa.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()
	ctx := context.Background()

	res, err := st.WriteDB.ExecContext(ctx, `INSERT INTO users (username, display_name, password_hash, role, created_at_ms) VALUES ('u1', 'U1', 'h', 'user', ?)`, time.Now().UnixMilli())
	if err != nil {
		t.Fatalf("insert user: %v", err)
	}
	uid, _ := res.LastInsertId()

	g := NewGuard(st)
	ts, err := g.AcceptPledge(ctx, uid)
	if err != nil || ts <= 0 {
		t.Fatalf("AcceptPledge failed: ts=%d err=%v", ts, err)
	}
	meta, err := g.GetUserMeta(ctx, uid)
	if err != nil || meta.PledgeAcceptedAt != ts {
		t.Fatalf("GetUserMeta mismatch: %+v err=%v", meta, err)
	}

	// 3 strikes trigger 5m cooldown
	meta, err = g.RecordStrike(ctx, uid, 3)
	if err != nil {
		t.Fatalf("RecordStrike: %v", err)
	}
	if blocked, rem := CheckCooldown(meta, time.Now().UnixMilli()); !blocked || rem <= 0 {
		t.Fatalf("expected active cooldown after 3 strikes, blocked=%v rem=%d", blocked, rem)
	}

	// Append 20 vote history items -> capped to last 15
	for i := 0; i < 20; i++ {
		ch := byte('A')
		if i%2 == 0 {
			ch = 'D'
		}
		if err := g.AppendVoteHistory(ctx, uid, ch); err != nil {
			t.Fatalf("AppendVoteHistory: %v", err)
		}
	}
	meta, err = g.GetUserMeta(ctx, uid)
	if err != nil {
		t.Fatalf("GetUserMeta: %v", err)
	}
	if len(meta.VoteHistory) != maxVoteHist {
		t.Fatalf("expected vote history capped at %d, got %d (%q)", maxVoteHist, len(meta.VoteHistory), meta.VoteHistory)
	}
}
