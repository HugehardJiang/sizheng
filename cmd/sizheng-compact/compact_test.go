package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func strPtr(s string) *string { return &s }
func boolPtr(b bool) *bool    { return &b }

func setupTestDataDir(t *testing.T) (string, string) {
	t.Helper()
	dir := t.TempDir()
	courseDir := filepath.Join(dir, "courses", "mayuan")
	if err := os.MkdirAll(courseDir, 0o755); err != nil {
		t.Fatal(err)
	}

	bundle := map[string]any{
		"courseId":    "mayuan",
		"curatedBank": "mayuan:1jikao",
		"meta": map[string]any{
			"totalQuestions": 2,
			"judgeCount":     0,
			"singleCount":    2,
			"multipleCount":  0,
		},
		"banks": []any{
			map[string]any{
				"id":            "mayuan:1jikao",
				"judgeCount":    0,
				"singleCount":   2,
				"multipleCount": 0,
				"totalCount":    2,
			},
		},
		"chapters": []any{
			map[string]any{
				"id": "mayuan:ch1",
				"sections": []any{
					map[string]any{"id": "mayuan:ch1-s1", "title": "第一节", "judgeCount": 0, "singleCount": 2, "multipleCount": 0, "totalCount": 2},
					map[string]any{"id": "mayuan:ch1-s2", "title": "第二节", "judgeCount": 0, "singleCount": 0, "multipleCount": 0, "totalCount": 0},
				},
			},
		},
		"curatedQuestionIds": []any{"mayuan:q1", "mayuan:q2"},
		"questions": []any{
			map[string]any{
				"id":           "mayuan:q1",
				"bankId":       "mayuan:1jikao",
				"chapterId":    "mayuan:ch1",
				"sectionId":    "mayuan:ch1-s1",
				"sectionTitle": "第一节",
				"type":         "single",
				"stem":         "旧题干",
				"options": []any{
					map[string]any{"key": "A", "text": "旧A"},
					map[string]any{"key": "B", "text": "旧B"},
				},
				"answer":      []any{"A"},
				"answerStr":   "A",
				"explanation": "旧解析",
			},
			map[string]any{
				"id":           "mayuan:q2",
				"bankId":       "mayuan:1jikao",
				"chapterId":    "mayuan:ch1",
				"sectionId":    "mayuan:ch1-s1",
				"sectionTitle": "第一节",
				"type":         "single",
				"stem":         "待下架题目",
				"options": []any{
					map[string]any{"key": "A", "text": "甲"},
					map[string]any{"key": "B", "text": "乙"},
				},
				"answer":      []any{"B"},
				"answerStr":   "B",
				"explanation": "解析2",
			},
		},
	}

	bBytes, err := json.Marshal(bundle)
	if err != nil {
		t.Fatal(err)
	}
	oldHash := sha256Prefix12(bBytes)
	if err := os.WriteFile(filepath.Join(courseDir, "bundle."+oldHash+".json"), bBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	vaultStub := []byte(`{"encrypted":true}`)
	if err := os.WriteFile(filepath.Join(courseDir, "vault.abcdef123456.enc.json"), vaultStub, 0o644); err != nil {
		t.Fatal(err)
	}

	manifest := map[string]any{
		"version": 1,
		"courses": []any{
			map[string]any{
				"id":                 "mayuan",
				"bundleHash":         oldHash,
				"bundleUrl":          "/data/courses/mayuan/bundle." + oldHash + ".json",
				"bundleBytes":        len(bBytes),
				"vaultHash":          "abcdef123456",
				"vaultUrl":           "/data/courses/mayuan/vault.abcdef123456.enc.json",
				"vaultBytes":         len(vaultStub),
				"vaultQuestionCount": 10,
				"questionCount":      2,
				"totalQuestions":     2,
				"curatedCount":       2,
			},
		},
	}
	mBytes, _ := json.MarshalIndent(manifest, "", "  ")
	if err := os.WriteFile(filepath.Join(dir, "manifest.json"), mBytes, 0o644); err != nil {
		t.Fatal(err)
	}

	catalog := map[string]any{
		"generatedAt": "2026-01-01T00:00:00Z",
		"courses": map[string]any{
			"mayuan": map[string]any{
				"questions": map[string]any{
					"mayuan:q1": map[string]any{"type": "single", "options": []any{"A", "B"}, "answer": []any{"A"}, "textLen": 7},
					"mayuan:q2": map[string]any{"type": "single", "options": []any{"A", "B"}, "answer": []any{"B"}, "textLen": 7},
				},
			},
		},
	}
	cBytes, _ := json.MarshalIndent(catalog, "", "  ")
	if err := os.WriteFile(filepath.Join(dir, "telemetry_catalog.json"), cBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	return dir, oldHash
}

func TestCompactPatchesAppliesAndPreservesVault(t *testing.T) {
	dir, oldHash := setupTestDataDir(t)

	patches := []PatchRecord{
		{
			PatchVersion: 1,
			CourseID:     "mayuan",
			QuestionID:   "mayuan:q1",
			Fields: PatchFields{
				Stem: strPtr("旧版本补丁不应生效"),
			},
		},
		{
			PatchVersion: 3,
			CourseID:     "mayuan",
			QuestionID:   "mayuan:q1",
			Fields: PatchFields{
				Stem:        strPtr("新题干"),
				Options:     []OptionItem{{Key: "A", Text: "新选项A"}, {Key: "B", Text: "新选项B"}, {Key: "C", Text: "新选项C"}},
				Answer:      []string{"C"},
				Explanation: strPtr("新解析"),
				SectionID:   strPtr("mayuan:ch1-s2"),
			},
		},
		{
			PatchVersion: 4,
			CourseID:     "mayuan",
			QuestionID:   "mayuan:q2",
			Fields: PatchFields{
				Hidden: boolPtr(true),
			},
		},
	}

	// Dry-run must leave disk completely untouched.
	dry, err := CompactPatches(dir, patches, true)
	if err != nil {
		t.Fatalf("dry run failed: %v", err)
	}
	if len(dry.Courses) != 1 || dry.Courses[0].PatchedCount != 1 || dry.Courses[0].RemovedCount != 1 {
		t.Fatalf("unexpected dry run summary: %+v", dry)
	}
	if _, err := os.Stat(filepath.Join(dir, "courses", "mayuan", "bundle."+oldHash+".json")); err != nil {
		t.Fatalf("dry run removed old bundle: %v", err)
	}

	// Real compaction.
	sum, err := CompactPatches(dir, patches, false)
	if err != nil {
		t.Fatalf("compact failed: %v", err)
	}
	res := sum.Courses[0]
	if res.NewHash == oldHash {
		t.Fatalf("expected hash to change")
	}
	if _, err := os.Stat(filepath.Join(dir, "courses", "mayuan", "bundle."+oldHash+".json")); !os.IsNotExist(err) {
		t.Fatalf("expected old bundle to be removed")
	}
	// Vault must remain untouched.
	vaultData, err := os.ReadFile(filepath.Join(dir, "courses", "mayuan", "vault.abcdef123456.enc.json"))
	if err != nil || string(vaultData) != `{"encrypted":true}` {
		t.Fatalf("vault file mutated or missing: %v %s", err, string(vaultData))
	}

	// Verify manifest updated and vault metadata preserved.
	var manifest map[string]any
	mRaw, _ := os.ReadFile(filepath.Join(dir, "manifest.json"))
	_ = json.Unmarshal(mRaw, &manifest)
	cm := manifest["courses"].([]any)[0].(map[string]any)
	if cm["bundleHash"] != res.NewHash {
		t.Fatalf("manifest bundleHash mismatch: %v != %s", cm["bundleHash"], res.NewHash)
	}
	if cm["vaultHash"] != "abcdef123456" || cm["vaultUrl"] != "/data/courses/mayuan/vault.abcdef123456.enc.json" {
		t.Fatalf("manifest vault fields changed: %+v", cm)
	}
	if int(cm["totalQuestions"].(float64)) != 1 || int(cm["curatedCount"].(float64)) != 1 {
		t.Fatalf("manifest counts mismatch: %+v", cm)
	}

	// Verify new bundle content & counts.
	var newBundle map[string]any
	bRaw, _ := os.ReadFile(filepath.Join(dir, "courses", "mayuan", "bundle."+res.NewHash+".json"))
	_ = json.Unmarshal(bRaw, &newBundle)
	qs := newBundle["questions"].([]any)
	if len(qs) != 1 {
		t.Fatalf("expected 1 question left, got %d", len(qs))
	}
	q1 := qs[0].(map[string]any)
	if q1["stem"] != "新题干" || q1["answerStr"] != "C" || q1["sectionId"] != "mayuan:ch1-s2" || q1["sectionTitle"] != "第二节" {
		t.Fatalf("patched question mismatch: %+v", q1)
	}
	chSecs := newBundle["chapters"].([]any)[0].(map[string]any)["sections"].([]any)
	s1 := chSecs[0].(map[string]any)
	s2 := chSecs[1].(map[string]any)
	if int(s1["totalCount"].(float64)) != 0 || int(s2["totalCount"].(float64)) != 1 {
		t.Fatalf("section counts not recomputed: s1=%+v s2=%+v", s1, s2)
	}

	// Verify telemetry catalog updated and removed hidden q2.
	var cat map[string]any
	cRaw, _ := os.ReadFile(filepath.Join(dir, "telemetry_catalog.json"))
	_ = json.Unmarshal(cRaw, &cat)
	catQs := cat["courses"].(map[string]any)["mayuan"].(map[string]any)["questions"].(map[string]any)
	if _, exists := catQs["mayuan:q2"]; exists {
		t.Fatalf("expected hidden question removed from telemetry_catalog")
	}
	q1Cat := catQs["mayuan:q1"].(map[string]any)
	if len(q1Cat["options"].([]any)) != 3 || q1Cat["answer"].([]any)[0] != "C" {
		t.Fatalf("telemetry catalog entry mismatch: %+v", q1Cat)
	}
}
