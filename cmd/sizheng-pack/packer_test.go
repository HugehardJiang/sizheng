package main

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestVaultDEKRoundTripAndTamperRejection(t *testing.T) {
	dek, err := generateVaultDEK()
	if err != nil {
		t.Fatalf("generateVaultDEK: %v", err)
	}
	payload := &VaultPayload{
		Version:     1,
		GeneratedAt: "2026-12-20T00:00:00Z",
		Guide:       VaultGuide{Title: "冲刺指南", Blocks: []VaultGuideBlock{{Heading: "说明", Lines: []string{"测试"}}}},
		PredictedQuestions: []VaultQuestion{
			{
				ID:        "mayuan:vault-pred-001",
				BankID:    "mayuan:vault_pred",
				ChapterID: "mayuan:pred-ch-1",
				SectionID: "mayuan:pred-ch-1-item-1",
				Type:      "single",
				Stem:      "测试题干",
				Options:   []OptionItem{{Key: "A", Text: "选项A"}},
				Answer:    []string{"A"},
				AnswerStr: "A",
			},
		},
	}

	env, err := encryptVaultWithDEK(payload, dek)
	if err != nil {
		t.Fatalf("encryptVaultWithDEK: %v", err)
	}
	if env.Salt != "" || env.Iter != 0 || env.V != 1 || env.Enc != "gzip" {
		t.Fatalf("unexpected envelope metadata: %+v", env)
	}

	dec, err := decryptVaultWithDEK(env, dek)
	if err != nil {
		t.Fatalf("decryptVaultWithDEK: %v", err)
	}
	if len(dec.PredictedQuestions) != 1 || dec.PredictedQuestions[0].ID != "mayuan:vault-pred-001" {
		t.Fatalf("decrypted mismatch: %+v", dec)
	}

	// Wrong DEK must fail MAC verification
	badDEK := append([]byte(nil), dek...)
	badDEK[40] ^= 0xff
	if _, err := decryptVaultWithDEK(env, badDEK); err == nil {
		t.Fatalf("expected MAC failure on wrong DEK")
	}
}

func TestPackRealMayuanAndXigaiZeroCollisions(t *testing.T) {
	mayuanDir := `F:\Projects\mayuan`
	xigaiDir := `F:\Projects\xigai`
	if _, err := os.Stat(mayuanDir); err != nil {
		t.Skip("mayuan source repo not present")
	}
	if _, err := os.Stat(xigaiDir); err != nil {
		t.Skip("xigai source repo not present")
	}

	outDir := t.TempDir()
	res, err := PackAll(PackOptions{
		MayuanDir: mayuanDir,
		XigaiDir:  xigaiDir,
		OutDir:    outDir,
	})
	if err != nil {
		t.Fatalf("PackAll failed: %v", err)
	}

	if len(res.Manifest.Courses) != 2 {
		t.Fatalf("expected 2 courses, got %d", len(res.Manifest.Courses))
	}

	byID := make(map[string]ManifestCourseEntry)
	for _, c := range res.Manifest.Courses {
		byID[c.ID] = c
	}

	my := byID["mayuan"]
	if my.TotalQuestions != 1826 || my.CuratedCount != 296 || my.VaultQuestionCount != 120 {
		t.Fatalf("unexpected mayuan counts: %+v", my)
	}
	xg := byID["xigai"]
	if xg.TotalQuestions != 4727 || xg.CuratedCount != 560 || xg.VaultQuestionCount != 250 {
		t.Fatalf("unexpected xigai counts: %+v", xg)
	}

	// Verify both vault files decrypt with their DEKs from vault_deks.json
	for _, cid := range []string{"mayuan", "xigai"} {
		entry := byID[cid]
		dekEntry, ok := res.DEKs.Keys[cid]
		if !ok {
			t.Fatalf("missing DEK for %s", cid)
		}
		rawKey, err := base64.StdEncoding.DecodeString(dekEntry.RawKeyB64)
		if err != nil || len(rawKey) != 64 {
			t.Fatalf("invalid DEK for %s: len=%d err=%v", cid, len(rawKey), err)
		}
		vaultPath := filepath.Join(outDir, "courses", cid, "vault."+entry.VaultHash+".enc.json")
		rawEnv, err := os.ReadFile(vaultPath)
		if err != nil {
			t.Fatalf("read vault %s: %v", cid, err)
		}
		var env VaultEnvelope
		if err := json.Unmarshal(rawEnv, &env); err != nil {
			t.Fatalf("unmarshal vault %s: %v", cid, err)
		}
		vp, err := decryptVaultWithDEK(&env, rawKey)
		if err != nil {
			t.Fatalf("decrypt vault %s: %v", cid, err)
		}
		// Assert all array fields in decrypted VaultPayload serialize as JSON arrays ([]), never null.
		reEncoded, err := json.Marshal(vp)
		if err != nil {
			t.Fatalf("remarshal vault %s: %v", cid, err)
		}
		var rawMap map[string]json.RawMessage
		if err := json.Unmarshal(reEncoded, &rawMap); err != nil {
			t.Fatalf("unmarshal rawMap %s: %v", cid, err)
		}
		for _, arrField := range []string{"comprehensive", "predicted", "sprint", "predictedQuestions", "sprintQuestions"} {
			val := strings.TrimSpace(string(rawMap[arrField]))
			if !strings.HasPrefix(val, "[") {
				t.Fatalf("vault %s field %q must be JSON array, got %q", cid, arrField, val)
			}
		}
		for _, ch := range vp.Predicted {
			for _, it := range ch.Items {
				if it.Tips == nil || it.Paragraphs == nil {
					t.Fatalf("vault %s predicted item %q has nil slice", cid, it.ID)
				}
			}
		}
		for _, ch := range vp.Sprint {
			for _, pt := range ch.Points {
				if pt.Lines == nil {
					t.Fatalf("vault %s sprint point %q has nil lines", cid, pt.ID)
				}
			}
		}
		for _, q := range vp.PredictedQuestions {
			if !strings.HasPrefix(q.ID, cid+":") {
				t.Fatalf("vault question %q missing %s: prefix", q.ID, cid)
			}
		}
	}

	// Verify telemetry catalog covers base + synthesized + vault questions
	if got := len(res.TelemetryCatalog.Courses["mayuan"].Questions); got != 1826+54+120 {
		t.Fatalf("expected 2000 mayuan telemetry catalog entries, got %d", got)
	}
	if got := len(res.TelemetryCatalog.Courses["xigai"].Questions); got != 4727+250 {
		t.Fatalf("expected 4977 xigai telemetry catalog entries, got %d", got)
	}
}
