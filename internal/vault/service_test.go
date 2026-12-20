package vault

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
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

func TestVaultMissingDEKsAndImportValidation(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "vault_empty.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	svc, err := NewService(ctx, st, "secret-test")
	if err != nil {
		t.Fatalf("new vault service: %v", err)
	}

	// Unconfigured server reports configured=false for known courses
	status, err := svc.ListKeyStatus(ctx)
	if err != nil || len(status) != 2 || status[0].Configured || status[1].Configured {
		t.Fatalf("unexpected initial key status: %+v err=%v", status, err)
	}

	// Unlock without DEKs must return ErrVaultKeysNotConfigured and NOT increment used_count
	p, err := svc.CreatePasscode(ctx, "NEEDDEK", "all", "test", 1, nil, nil)
	if err != nil {
		t.Fatalf("create passcode: %v", err)
	}
	if _, err := svc.Unlock(ctx, "NEEDDEK", "mayuan", 0); !errors.Is(err, ErrVaultKeysNotConfigured) {
		t.Fatalf("expected ErrVaultKeysNotConfigured, got %v", err)
	}
	list, err := svc.ListPasscodes(ctx)
	if err != nil || len(list) != 1 || list[0].UsedCount != 0 {
		t.Fatalf("expected used_count to stay 0, got list=%+v err=%v", list, err)
	}

	// Reject malformed / empty / wrong-length base64 DEK payloads
	for _, bad := range []string{
		`not-json`,
		`{"keys":{}}`,
		`{"keys":{"mayuan":{"courseId":"mayuan","rawKeyB64":"not-base64!!!"}}}`,
		`{"keys":{"mayuan":{"courseId":"mayuan","rawKeyB64":"` + base64.StdEncoding.EncodeToString([]byte("too-short")) + `"}}}`,
	} {
		if _, err := svc.ImportDEKsJSON(ctx, []byte(bad)); !errors.Is(err, ErrInvalidDEKPayload) {
			t.Fatalf("expected ErrInvalidDEKPayload for %q, got %v", bad, err)
		}
	}

	// Import valid 64-byte base64 DEKs for mayuan only
	myKey := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0x33}, 64))
	imported, err := svc.ImportDEKsJSON(ctx, []byte(`{"keys":{"mayuan":{"courseId":"mayuan","rawKeyB64":"`+myKey+`","vaultHash":"vh-my"}}}`))
	if err != nil || len(imported) != 1 || imported[0] != "mayuan" {
		t.Fatalf("import valid DEK failed: imported=%v err=%v", imported, err)
	}

	// ListKeyStatus must show mayuan=true, xigai=false and NEVER include rawKeyB64
	status, err = svc.ListKeyStatus(ctx)
	if err != nil {
		t.Fatalf("ListKeyStatus failed: %v", err)
	}
	rawJSON, _ := json.Marshal(status)
	if bytes.Contains(rawJSON, []byte(myKey)) {
		t.Fatalf("ListKeyStatus leaked raw_key_b64: %s", rawJSON)
	}
	if status[0].CourseID != "mayuan" || !status[0].Configured || status[1].CourseID != "xigai" || status[1].Configured {
		t.Fatalf("unexpected key status after partial import: %+v", status)
	}

	// Unlocking xigai still fails with ErrVaultKeysNotConfigured without burning used_count
	if _, err := svc.Unlock(ctx, "NEEDDEK", "xigai", 0); !errors.Is(err, ErrVaultKeysNotConfigured) {
		t.Fatalf("expected ErrVaultKeysNotConfigured for xigai, got %v", err)
	}
	// Unlocking mayuan succeeds and increments used_count to 1
	res, err := svc.Unlock(ctx, "NEEDDEK", "mayuan", 0)
	if err != nil || res.RawKeys["mayuan"] != myKey {
		t.Fatalf("unlock mayuan failed: res=%+v err=%v", res, err)
	}
	list, _ = svc.ListPasscodes(ctx)
	if list[0].ID != p.ID || list[0].UsedCount != 1 {
		t.Fatalf("expected used_count=1, got %+v", list)
	}
}
