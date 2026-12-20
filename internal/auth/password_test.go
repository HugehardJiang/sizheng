package auth

import (
	"context"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestHashAndVerifyPassword(t *testing.T) {
	// Default OWASP 2024 19 MiB hash
	h19, err := HashPassword("Str0ngP@ssword!")
	if err != nil {
		t.Fatalf("hash 19 MiB failed: %v", err)
	}
	if !strings.HasPrefix(h19, "$argon2id$v=19$m=19456,t=2,p=1$") {
		t.Fatalf("unexpected OWASP 19 MiB PHC format: %s", h19)
	}
	if !VerifyPassword("Str0ngP@ssword!", h19) {
		t.Fatal("expected valid 19 MiB password to verify")
	}

	// Legacy v1.0.0 64 MiB hash remains 100% compatible
	h64, err := hashPasswordWithParams("LegacyP@ss64!", 64*1024, 2, 2, 32)
	if err != nil {
		t.Fatalf("hash 64 MiB failed: %v", err)
	}
	if !strings.HasPrefix(h64, "$argon2id$v=19$m=65536,t=2,p=2$") {
		t.Fatalf("unexpected 64 MiB PHC format: %s", h64)
	}
	if !VerifyPassword("LegacyP@ss64!", h64) {
		t.Fatal("expected legacy 64 MiB password hash to verify")
	}
	if VerifyPassword("wrong-password", h64) {
		t.Fatal("expected wrong password to fail verification")
	}
	if VerifyPassword("Str0ngP@ssword!", "invalid-hash") {
		t.Fatal("expected malformed hash to fail verification")
	}
}

func TestArgon2AntiOOMSemaphoreAndTimeout(t *testing.T) {
	// Temporarily tighten semaphore to 2 slots so 50 concurrent goroutines saturate it deterministically.
	argonSemMu.Lock()
	origSem := argonSem
	origWait := argonWaitLimit
	argonSem = make(chan struct{}, 2)
	argonWaitLimit = 15 * time.Second
	argonSemMu.Unlock()
	defer func() {
		argonSemMu.Lock()
		argonSem = origSem
		argonWaitLimit = origWait
		argonSemMu.Unlock()
	}()

	// Use lightweight 64 KiB PHC hash so 50 concurrent goroutines exercise the real semaphore
	// cleanly in <100ms even on 2-vCPU CI runners with -race instrumentation.
	hash, err := hashPasswordWithParams("BurstPass123", 64, 1, 1, 32)
	if err != nil {
		t.Fatalf("hash failed: %v", err)
	}

	var maxObserved atomic.Int32
	var wg sync.WaitGroup
	const workers = 50
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			// Sample active count during execution
			done := make(chan struct{})
			go func() {
				for {
					select {
					case <-done:
						return
					default:
						cur := ActiveArgonCount()
						for {
							prev := maxObserved.Load()
							if cur <= prev || maxObserved.CompareAndSwap(prev, cur) {
								break
							}
						}
					}
				}
			}()
			ok, err := VerifyPasswordContext(context.Background(), "BurstPass123", hash)
			close(done)
			if err != nil || !ok {
				t.Errorf("verify failed: ok=%v err=%v", ok, err)
			}
		}()
	}
	wg.Wait()
	if maxObserved.Load() > 2 {
		t.Fatalf("argon2 concurrency exceeded semaphore limit 2: max=%d", maxObserved.Load())
	}

	// Verify timeout returns ErrAuthBusy when all slots are held
	rel1, err := acquireArgonSlot(context.Background())
	if err != nil {
		t.Fatalf("acquire 1: %v", err)
	}
	defer rel1()
	rel2, err := acquireArgonSlot(context.Background())
	if err != nil {
		t.Fatalf("acquire 2: %v", err)
	}
	defer rel2()

	shortCtx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	_, err = VerifyPasswordContext(shortCtx, "BurstPass123", hash)
	if !errors.Is(err, ErrAuthBusy) {
		t.Fatalf("expected ErrAuthBusy when semaphore saturated, got %v", err)
	}
}

func TestGenerateSessionToken(t *testing.T) {
	tok1, hash1, err := GenerateSessionToken()
	if err != nil {
		t.Fatalf("generate token: %v", err)
	}
	tok2, hash2, err := GenerateSessionToken()
	if err != nil {
		t.Fatalf("generate token 2: %v", err)
	}
	if tok1 == tok2 || hash1 == hash2 {
		t.Fatal("tokens should be unique")
	}
	if HashSessionToken(tok1) != hash1 {
		t.Fatal("hash mismatch")
	}
	if len(hash1) != 64 {
		t.Fatalf("expected 64 hex chars, got %d", len(hash1))
	}
}

func TestValidators(t *testing.T) {
	if err := ValidateUsername("alice_01"); err != nil {
		t.Fatalf("expected valid username: %v", err)
	}
	if err := ValidateUsername("ab"); err == nil {
		t.Fatal("expected short username rejected")
	}
	if err := ValidateUsername("bad name!"); err == nil {
		t.Fatal("expected invalid chars rejected")
	}
	if err := ValidatePassword("1234567"); err == nil {
		t.Fatal("expected short password rejected")
	}
	if err := ValidatePassword("12345678"); err != nil {
		t.Fatalf("expected valid password: %v", err)
	}
	if err := ValidateEmail(""); err != nil {
		t.Fatalf("expected empty optional email allowed: %v", err)
	}
	if err := ValidateEmail("test@example.com"); err != nil {
		t.Fatalf("expected valid email: %v", err)
	}
	if err := ValidateEmail("not-an-email"); err == nil {
		t.Fatal("expected invalid email rejected")
	}
}

func TestIPPrefix(t *testing.T) {
	if got := IPPrefix("203.0.113.42"); got != "203.0.113.0/24" {
		t.Fatalf("got %q", got)
	}
	if got := IPPrefix("2001:db8:abcd:1::5"); got != "2001:db8:abcd::/48" {
		t.Fatalf("got %q", got)
	}
}
