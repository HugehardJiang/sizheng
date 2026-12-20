package auth

import (
	"strings"
	"testing"
)

func TestHashAndVerifyPassword(t *testing.T) {
	hash, err := hashPasswordWithParams("Str0ngP@ssword!", 16*1024, 1, 1, 32)
	if err != nil {
		t.Fatalf("hash failed: %v", err)
	}
	if !strings.HasPrefix(hash, "$argon2id$v=19$") {
		t.Fatalf("unexpected PHC format: %s", hash)
	}
	if !VerifyPassword("Str0ngP@ssword!", hash) {
		t.Fatal("expected valid password to verify")
	}
	if VerifyPassword("wrong-password", hash) {
		t.Fatal("expected wrong password to fail verification")
	}
	if VerifyPassword("Str0ngP@ssword!", "invalid-hash") {
		t.Fatal("expected malformed hash to fail verification")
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
