package vault

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"sizheng/internal/auth"
	"sizheng/internal/httpx"
	"sizheng/internal/store"
)

func TestVaultPasscodeLifecycleAndSecurityBounds(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "vault.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	svc, err := NewService(ctx, st, "")
	if err != nil {
		t.Fatalf("new vault service: %v", err)
	}
	if err := svc.UpsertKey(ctx, "mayuan", "KEY_MAYUAN_64B", "hash1"); err != nil {
		t.Fatalf("upsert mayuan key: %v", err)
	}
	if err := svc.UpsertKey(ctx, "xigai", "KEY_XIGAI_64B", "hash2"); err != nil {
		t.Fatalf("upsert xigai key: %v", err)
	}

	authSvc := auth.NewService(st, httpx.DefaultIPExtractor())
	u, err := authSvc.CreateUserCLI(ctx, "student1", "Password123", "S1", "", "user")
	if err != nil {
		t.Fatalf("create user: %v", err)
	}

	// Create passcode with maxUses=1 and scope=all
	p, err := svc.CreatePasscode(ctx, "BUGOO2026", "all", "Fall", 1, nil, nil)
	if err != nil {
		t.Fatalf("create passcode: %v", err)
	}

	// Invalid passcode must fail and never leak keys
	if res, err := svc.Unlock(ctx, "WRONGPASS", "", u.ID); err != ErrInvalidPasscode || res != nil {
		t.Fatalf("expected ErrInvalidPasscode, got %v %v", res, err)
	}

	// First valid unlock succeeds and records entitlements
	res, err := svc.Unlock(ctx, "BUGOO2026", "", u.ID)
	if err != nil {
		t.Fatalf("unlock failed: %v", err)
	}
	if res.RawKeys["mayuan"] != "KEY_MAYUAN_64B" || res.RawKeys["xigai"] != "KEY_XIGAI_64B" {
		t.Fatalf("unexpected rawKeys: %+v", res.RawKeys)
	}

	// Second unlock exceeds maxUses=1 and must fail!
	if res2, err := svc.Unlock(ctx, "BUGOO2026", "", 0); err != ErrInvalidPasscode || res2 != nil {
		t.Fatalf("expected ErrInvalidPasscode after maxUses exhausted, got %v %v", res2, err)
	}

	// Entitlements restore keys for authenticated user on new device
	keys, unlocked, err := svc.Entitlements(ctx, u.ID)
	if err != nil || len(unlocked) != 2 || keys["xigai"] != "KEY_XIGAI_64B" {
		t.Fatalf("unexpected entitlements: keys=%v unlocked=%v err=%v", keys, unlocked, err)
	}

	// Expired passcode fails
	past := time.Now().Add(-time.Hour).UnixMilli()
	if _, err := svc.CreatePasscode(ctx, "EXPIRED99", "xigai", "old", 0, &past, nil); err != nil {
		t.Fatalf("create expired: %v", err)
	}
	if _, err := svc.Unlock(ctx, "EXPIRED99", "xigai", 0); err != ErrInvalidPasscode {
		t.Fatalf("expected expired passcode to fail, got %v", err)
	}

	// Revoking a passcode disables it
	if err := svc.RevokePasscode(ctx, p.ID); err != nil {
		t.Fatalf("revoke failed: %v", err)
	}
	list, err := svc.ListPasscodes(ctx)
	if err != nil || len(list) != 2 {
		t.Fatalf("list passcodes: %v len=%d", err, len(list))
	}
}
