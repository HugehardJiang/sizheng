package sync

import (
	"encoding/json"
	"testing"
	"time"
)

func TestWeakSyncCodes(t *testing.T) {
	for _, weak := range []string{"000000", "111111", "123456", "654321", "012345", "543210", "345678", "876543"} {
		if !IsWeakSyncCode(weak) {
			t.Errorf("expected %s to be weak", weak)
		}
	}
	if IsWeakSyncCode("482917") {
		t.Error("expected 482917 to be strong")
	}
}

func TestEphemeralUploadDownloadBurnOnRead(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	cfg := DefaultEphemeralConfig("test-salt")
	cfg.Clock = func() time.Time { return now }
	cfg.Sleep = func(time.Duration) {}

	svc := NewEphemeralService(cfg)
	raw := []byte(`{"app":"sizheng","version":1,"exportedAt":"2026-12-20T00:00:00Z","examDate":"2027-01-10","records":{"xigai:q1":{"questionId":"xigai:q1","attempts":1}},"examHistory":[],"customNotes":{}}`)

	res, err := svc.Upload(raw, "198.51.100.10")
	if err != nil {
		t.Fatalf("upload failed: %v", err)
	}
	if !codeRe.MatchString(res.Code) {
		t.Fatalf("invalid code: %s", res.Code)
	}
	if res.RecordCount != 1 {
		t.Fatalf("expected 1 record, got %d", res.RecordCount)
	}

	// Second immediate upload from same IP hits cooldown
	if _, err := svc.Upload(raw, "198.51.100.10"); err == nil || err.Status != 429 {
		t.Fatalf("expected 429 cooldown, got %v", err)
	}

	// First download succeeds
	payload, err := svc.Download(res.Code, "198.51.100.20")
	if err != nil {
		t.Fatalf("download failed: %v", err)
	}
	var obj map[string]any
	if uerr := json.Unmarshal(payload, &obj); uerr != nil || obj["app"] != "sizheng" {
		t.Fatalf("unexpected payload: %s", string(payload))
	}

	// Second download of same code fails (burn-on-read)
	if _, err := svc.Download(res.Code, "198.51.100.20"); err == nil || err.Status != 404 {
		t.Fatalf("expected 404 after burn-on-read, got %v", err)
	}
}

func TestEphemeralAntiBruteForceAndSprayBreaker(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	cfg := DefaultEphemeralConfig("test-salt")
	cfg.Clock = func() time.Time { return now }
	cfg.Sleep = func(time.Duration) {}
	cfg.GlobalSprayWarnMissPerMin = 5
	cfg.GlobalSprayHaltMissPerMin = 8

	svc := NewEphemeralService(cfg)

	// 4 misses from one IP trigger 30s lockout
	for i := 0; i < 3; i++ {
		if _, err := svc.Download("999991", "203.0.113.1"); err == nil || err.Status != 404 {
			t.Fatalf("miss %d: expected 404, got %v", i, err)
		}
	}
	if _, err := svc.Download("999991", "203.0.113.1"); err == nil || err.Status != 429 || err.RetryAfterSec != 30 {
		t.Fatalf("4th miss: expected 429 30s lock, got %v", err)
	}

	// Trigger global spray halt across other IPs
	for i := 0; i < 4; i++ {
		ip := "203.0.113." + string(rune('2'+i))
		_, _ = svc.Download("999992", ip)
	}
	if _, err := svc.Download("999993", "203.0.113.99"); err == nil || err.Status != 503 {
		t.Fatalf("expected 503 global spray halt, got %v", err)
	}
}

func TestNormalizeLegacyBackup(t *testing.T) {
	legacy := []byte(`{
		"app": "mayuan-exam-prep",
		"examDate": "2026-06-20",
		"records": {
			"q-001": {"questionId": "q-001", "attempts": 3, "correctCount": 2, "wrongCount": 1, "bookmarked": true, "lastAttemptAt": 1700000000000, "lastResult": "correct"}
		},
		"examHistory": [
			{"id": "exam-1", "score": 92.4, "createdAt": 1700000000000, "chapterStats": [{"chapterId": "ch1"}], "items": [{"questionId": "q-001"}]}
		],
		"customNotes": {
			"ch0-s1": {"sectionId": "ch0-s1", "title": "导论", "overview": "核心", "points": []}
		}
	}`)

	norm, err := NormalizeLegacyBackup("", legacy)
	if err != nil {
		t.Fatalf("normalize failed: %v", err)
	}
	if norm.Source != "mayuan" || len(norm.Records) != 1 || norm.Records[0].QuestionID != "mayuan:q-001" {
		t.Fatalf("unexpected records: %+v", norm)
	}
	if len(norm.Exams) != 1 || norm.Exams[0].ExamID != "mayuan:exam-1" {
		t.Fatalf("unexpected exams: %+v", norm.Exams)
	}
	if len(norm.Notes) != 1 || norm.Notes[0].SectionID != "mayuan:ch0-s1" {
		t.Fatalf("unexpected notes: %+v", norm.Notes)
	}
}
