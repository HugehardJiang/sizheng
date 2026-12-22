package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

// OptionItem matches the bundle and errata OptionItem JSON shape.
type OptionItem struct {
	Key  string `json:"key"`
	Text string `json:"text"`
}

// PatchFields mirrors internal/errata.QuestionPatchFields.
type PatchFields struct {
	Stem        *string      `json:"stem,omitempty"`
	Options     []OptionItem `json:"options,omitempty"`
	Answer      []string     `json:"answer,omitempty"`
	AnswerStr   *string      `json:"answerStr,omitempty"`
	Explanation *string      `json:"explanation,omitempty"`
	AnswerNote  *string      `json:"answerNote,omitempty"`
	SectionID   *string      `json:"sectionId,omitempty"`
	Hidden      *bool        `json:"hidden,omitempty"`
}

// PatchRecord mirrors internal/errata.AdminPatchDTO.
type PatchRecord struct {
	PatchVersion int64       `json:"patchVersion"`
	CourseID     string      `json:"courseId"`
	QuestionID   string      `json:"questionId"`
	Fields       PatchFields `json:"fields"`
	UpdatedAt    int64       `json:"updatedAt,omitempty"`
}

// PatchExportPack is the exported JSON wrapper produced by the Admin UI.
type PatchExportPack struct {
	Schema          string        `json:"schema"`
	ExportedAt      string        `json:"exportedAt,omitempty"`
	CourseFilter    string        `json:"courseFilter,omitempty"`
	MaxPatchVersion int64         `json:"maxPatchVersion,omitempty"`
	Count           int           `json:"count,omitempty"`
	Patches         []PatchRecord `json:"patches"`
}

// CourseCompactResult summarizes compaction for one course.
type CourseCompactResult struct {
	CourseID       string
	OldHash        string
	NewHash        string
	OldBytes       int
	NewBytes       int
	PatchedCount   int
	RemovedCount   int
	UnmatchedIDs   []string
	TotalQuestions int
}

// CompactSummary summarizes a full compaction run.
type CompactSummary struct {
	MaxPatchVersion int64
	DryRun          bool
	Courses         []CourseCompactResult
}

func parsePatchFile(raw []byte) ([]PatchRecord, int64, error) {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" {
		return nil, 0, fmt.Errorf("补丁文件为空")
	}
	if strings.HasPrefix(trimmed, "[") {
		var list []PatchRecord
		if err := json.Unmarshal(raw, &list); err != nil {
			return nil, 0, fmt.Errorf("解析补丁数组失败: %w", err)
		}
		var maxVer int64
		for _, p := range list {
			if p.PatchVersion > maxVer {
				maxVer = p.PatchVersion
			}
		}
		return list, maxVer, nil
	}
	var pack PatchExportPack
	if err := json.Unmarshal(raw, &pack); err != nil {
		return nil, 0, fmt.Errorf("解析补丁包失败: %w", err)
	}
	maxVer := pack.MaxPatchVersion
	for _, p := range pack.Patches {
		if p.PatchVersion > maxVer {
			maxVer = p.PatchVersion
		}
	}
	return pack.Patches, maxVer, nil
}

func atomicWriteFile(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".compact-*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
		return err
	}
	if err := tmp.Chmod(0o644); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
		return err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return err
	}
	if err := os.Rename(tmpName, path); err != nil {
		_ = os.Remove(tmpName)
		return err
	}
	return nil
}

func sha256Prefix12(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])[:12]
}

func optionKeysAndTextLen(q map[string]any) ([]string, int) {
	stem, _ := q["stem"].(string)
	textLen := utf8.RuneCountInString(stem)
	var keys []string
	if rawOpts, ok := q["options"].([]any); ok {
		keys = make([]string, 0, len(rawOpts))
		for _, it := range rawOpts {
			om, ok := it.(map[string]any)
			if !ok {
				continue
			}
			k, _ := om["key"].(string)
			t, _ := om["text"].(string)
			if k != "" {
				keys = append(keys, k)
			}
			textLen += utf8.RuneCountInString(t)
		}
	}
	sort.Strings(keys)
	return keys, textLen
}

func toStringSlice(v any) []string {
	raw, ok := v.([]any)
	if !ok {
		return nil
	}
	out := make([]string, 0, len(raw))
	for _, it := range raw {
		if s, ok := it.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

func recomputeBundleCounts(bundle map[string]any, keptQuestions []map[string]any, hiddenIDs map[string]bool) {
	type countTriplet struct {
		judge, single, multiple, total int
	}
	bankCounts := make(map[string]*countTriplet)
	secCounts := make(map[string]*countTriplet)
	var totalJudge, totalSingle, totalMultiple int

	add := func(m map[string]*countTriplet, id, qType string) {
		if id == "" {
			return
		}
		c := m[id]
		if c == nil {
			c = &countTriplet{}
			m[id] = c
		}
		c.total++
		switch qType {
		case "judge":
			c.judge++
		case "single":
			c.single++
		case "multiple":
			c.multiple++
		}
	}

	for _, q := range keptQuestions {
		qType, _ := q["type"].(string)
		bankID, _ := q["bankId"].(string)
		secID, _ := q["sectionId"].(string)
		add(bankCounts, bankID, qType)
		add(secCounts, secID, qType)
		switch qType {
		case "judge":
			totalJudge++
		case "single":
			totalSingle++
		case "multiple":
			totalMultiple++
		}
	}

	if banks, ok := bundle["banks"].([]any); ok {
		for _, item := range banks {
			bm, ok := item.(map[string]any)
			if !ok {
				continue
			}
			id, _ := bm["id"].(string)
			c := bankCounts[id]
			if c == nil {
				c = &countTriplet{}
			}
			bm["judgeCount"] = c.judge
			bm["singleCount"] = c.single
			bm["multipleCount"] = c.multiple
			bm["totalCount"] = c.total
		}
	}

	if chapters, ok := bundle["chapters"].([]any); ok {
		for _, chItem := range chapters {
			ch, ok := chItem.(map[string]any)
			if !ok {
				continue
			}
			secs, ok := ch["sections"].([]any)
			if !ok {
				continue
			}
			for _, secItem := range secs {
				sm, ok := secItem.(map[string]any)
				if !ok {
					continue
				}
				id, _ := sm["id"].(string)
				c := secCounts[id]
				if c == nil {
					c = &countTriplet{}
				}
				sm["judgeCount"] = c.judge
				sm["singleCount"] = c.single
				sm["multipleCount"] = c.multiple
				sm["totalCount"] = c.total
			}
		}
	}

	if meta, ok := bundle["meta"].(map[string]any); ok {
		meta["totalQuestions"] = len(keptQuestions)
		meta["judgeCount"] = totalJudge
		meta["singleCount"] = totalSingle
		meta["multipleCount"] = totalMultiple
		meta["generatedAt"] = time.Now().UTC().Format(time.RFC3339)
	}

	if len(hiddenIDs) > 0 {
		if rawCurated, ok := bundle["curatedQuestionIds"].([]any); ok {
			filtered := make([]any, 0, len(rawCurated))
			for _, item := range rawCurated {
				if id, ok := item.(string); ok && hiddenIDs[id] {
					continue
				}
				filtered = append(filtered, item)
			}
			bundle["curatedQuestionIds"] = filtered
		}
	}
}

func buildSectionIndex(bundle map[string]any) map[string]struct {
	title     string
	chapterID string
} {
	idx := make(map[string]struct {
		title     string
		chapterID string
	})
	chapters, ok := bundle["chapters"].([]any)
	if !ok {
		return idx
	}
	for _, chItem := range chapters {
		ch, ok := chItem.(map[string]any)
		if !ok {
			continue
		}
		chID, _ := ch["id"].(string)
		secs, ok := ch["sections"].([]any)
		if !ok {
			continue
		}
		for _, secItem := range secs {
			sm, ok := secItem.(map[string]any)
			if !ok {
				continue
			}
			id, _ := sm["id"].(string)
			title, _ := sm["title"].(string)
			if id != "" {
				idx[id] = struct {
					title     string
					chapterID string
				}{title: title, chapterID: chID}
			}
		}
	}
	return idx
}

func countCurated(bundle map[string]any, keptQuestions []map[string]any) int {
	if rawCurated, ok := bundle["curatedQuestionIds"].([]any); ok {
		return len(rawCurated)
	}
	curatedBank, _ := bundle["curatedBank"].(string)
	if curatedBank == "" {
		return 0
	}
	n := 0
	for _, q := range keptQuestions {
		if b, _ := q["bankId"].(string); b == curatedBank {
			n++
		}
	}
	return n
}

// CompactPatches merges exported hot-patches into base course bundles, manifest.json, and telemetry_catalog.json.
// Vault encrypted bundles (vault.*.enc.json) and vault_deks.json are NEVER read or modified.
func CompactPatches(dataDir string, patches []PatchRecord, dryRun bool) (*CompactSummary, error) {
	if len(patches) == 0 {
		return &CompactSummary{DryRun: dryRun}, nil
	}

	// Deduplicate by (courseId, questionId), keeping highest patchVersion.
	byCourse := make(map[string]map[string]PatchRecord)
	var maxVer int64
	for _, p := range patches {
		cid := strings.ToLower(strings.TrimSpace(p.CourseID))
		qid := strings.TrimSpace(p.QuestionID)
		if cid == "" || qid == "" {
			continue
		}
		if p.PatchVersion > maxVer {
			maxVer = p.PatchVersion
		}
		cm := byCourse[cid]
		if cm == nil {
			cm = make(map[string]PatchRecord)
			byCourse[cid] = cm
		}
		if existing, ok := cm[qid]; !ok || p.PatchVersion >= existing.PatchVersion {
			cm[qid] = p
		}
	}

	manifestPath := filepath.Join(dataDir, "manifest.json")
	manifestRaw, err := os.ReadFile(manifestPath)
	if err != nil {
		return nil, fmt.Errorf("读取 manifest.json 失败: %w", err)
	}
	var manifest map[string]any
	if err := json.Unmarshal(manifestRaw, &manifest); err != nil {
		return nil, fmt.Errorf("解析 manifest.json 失败: %w", err)
	}

	catalogPath := filepath.Join(dataDir, "telemetry_catalog.json")
	var catalog map[string]any
	hasCatalog := false
	if catRaw, err := os.ReadFile(catalogPath); err == nil {
		if err := json.Unmarshal(catRaw, &catalog); err != nil {
			return nil, fmt.Errorf("解析 telemetry_catalog.json 失败: %w", err)
		}
		hasCatalog = true
	}

	coursesRaw, ok := manifest["courses"].([]any)
	if !ok {
		return nil, fmt.Errorf("manifest.json 缺少 courses 数组")
	}

	nowRFC := time.Now().UTC().Format(time.RFC3339)
	summary := &CompactSummary{
		MaxPatchVersion: maxVer,
		DryRun:          dryRun,
	}
	anyChanged := false

	for _, item := range coursesRaw {
		cm, ok := item.(map[string]any)
		if !ok {
			continue
		}
		cid, _ := cm["id"].(string)
		coursePatches := byCourse[strings.ToLower(cid)]
		if len(coursePatches) == 0 {
			continue
		}

		oldHash, _ := cm["bundleHash"].(string)
		if oldHash == "" {
			return nil, fmt.Errorf("课程 %s 在 manifest.json 中缺少 bundleHash", cid)
		}
		oldBundlePath := filepath.Join(dataDir, "courses", cid, fmt.Sprintf("bundle.%s.json", oldHash))
		bundleRaw, err := os.ReadFile(oldBundlePath)
		if err != nil {
			return nil, fmt.Errorf("读取课程包 %s 失败: %w", oldBundlePath, err)
		}

		var bundle map[string]any
		if err := json.Unmarshal(bundleRaw, &bundle); err != nil {
			return nil, fmt.Errorf("解析课程包 %s 失败: %w", oldBundlePath, err)
		}

		rawQuestions, ok := bundle["questions"].([]any)
		if !ok {
			return nil, fmt.Errorf("课程包 %s 缺少 questions 数组", cid)
		}

		secIdx := buildSectionIndex(bundle)
		var catQuestions map[string]any
		if hasCatalog {
			if coursesMap, ok := catalog["courses"].(map[string]any); ok {
				if cObj, ok := coursesMap[cid].(map[string]any); ok {
					catQuestions, _ = cObj["questions"].(map[string]any)
				}
			}
		}

		seen := make(map[string]bool, len(coursePatches))
		hiddenIDs := make(map[string]bool)
		keptAny := make([]any, 0, len(rawQuestions))
		keptMaps := make([]map[string]any, 0, len(rawQuestions))
		patchedCount := 0
		removedCount := 0
		structuralChanged := false

		for _, qItem := range rawQuestions {
			qm, ok := qItem.(map[string]any)
			if !ok {
				continue
			}
			qid, _ := qm["id"].(string)
			patch, hasPatch := coursePatches[qid]
			if !hasPatch {
				keptAny = append(keptAny, qm)
				keptMaps = append(keptMaps, qm)
				continue
			}
			seen[qid] = true

			if patch.Fields.Hidden != nil && *patch.Fields.Hidden {
				removedCount++
				structuralChanged = true
				hiddenIDs[qid] = true
				if catQuestions != nil {
					delete(catQuestions, qid)
				}
				continue
			}

			if patch.Fields.Stem != nil {
				qm["stem"] = *patch.Fields.Stem
			}
			if len(patch.Fields.Options) > 0 {
				optsAny := make([]any, 0, len(patch.Fields.Options))
				for _, opt := range patch.Fields.Options {
					optsAny = append(optsAny, map[string]any{
						"key":  opt.Key,
						"text": opt.Text,
					})
				}
				qm["options"] = optsAny
			}
			if len(patch.Fields.Answer) > 0 {
				ansAny := make([]any, 0, len(patch.Fields.Answer))
				for _, a := range patch.Fields.Answer {
					ansAny = append(ansAny, a)
				}
				qm["answer"] = ansAny
				if patch.Fields.AnswerStr != nil {
					qm["answerStr"] = *patch.Fields.AnswerStr
				} else {
					qm["answerStr"] = strings.Join(patch.Fields.Answer, "")
				}
			} else if patch.Fields.AnswerStr != nil {
				qm["answerStr"] = *patch.Fields.AnswerStr
			}
			if patch.Fields.Explanation != nil {
				qm["explanation"] = *patch.Fields.Explanation
			}
			if patch.Fields.AnswerNote != nil {
				if *patch.Fields.AnswerNote == "" {
					delete(qm, "answerNote")
				} else {
					qm["answerNote"] = *patch.Fields.AnswerNote
				}
			}
			if patch.Fields.SectionID != nil && *patch.Fields.SectionID != "" {
				oldSec, _ := qm["sectionId"].(string)
				newSec := *patch.Fields.SectionID
				if newSec != oldSec {
					qm["sectionId"] = newSec
					if meta, ok := secIdx[newSec]; ok {
						if meta.title != "" {
							qm["sectionTitle"] = meta.title
						}
						if meta.chapterID != "" {
							qm["chapterId"] = meta.chapterID
						}
					}
					structuralChanged = true
				}
			}

			if catQuestions != nil {
				optKeys, textLen := optionKeysAndTextLen(qm)
				entry, _ := catQuestions[qid].(map[string]any)
				if entry == nil {
					qType, _ := qm["type"].(string)
					entry = map[string]any{"type": qType}
					catQuestions[qid] = entry
				}
				entry["options"] = optKeys
				entry["answer"] = toStringSlice(qm["answer"])
				entry["textLen"] = textLen
			}

			patchedCount++
			keptAny = append(keptAny, qm)
			keptMaps = append(keptMaps, qm)
		}

		var unmatched []string
		for qid := range coursePatches {
			if !seen[qid] {
				unmatched = append(unmatched, qid)
			}
		}
		sort.Strings(unmatched)

		bundle["questions"] = keptAny
		bundle["generatedAt"] = nowRFC
		if structuralChanged {
			recomputeBundleCounts(bundle, keptMaps, hiddenIDs)
		}

		newBytes, err := json.Marshal(bundle)
		if err != nil {
			return nil, fmt.Errorf("序列化课程包 %s 失败: %w", cid, err)
		}
		newHash := sha256Prefix12(newBytes)

		res := CourseCompactResult{
			CourseID:       cid,
			OldHash:        oldHash,
			NewHash:        newHash,
			OldBytes:       len(bundleRaw),
			NewBytes:       len(newBytes),
			PatchedCount:   patchedCount,
			RemovedCount:   removedCount,
			UnmatchedIDs:   unmatched,
			TotalQuestions: len(keptMaps),
		}
		summary.Courses = append(summary.Courses, res)

		if patchedCount == 0 && removedCount == 0 {
			continue
		}
		anyChanged = true

		if !dryRun {
			newBundlePath := filepath.Join(dataDir, "courses", cid, fmt.Sprintf("bundle.%s.json", newHash))
			if err := atomicWriteFile(newBundlePath, newBytes); err != nil {
				return nil, fmt.Errorf("写入新课程包 %s 失败: %w", newBundlePath, err)
			}
			if newHash != oldHash {
				_ = os.Remove(oldBundlePath)
			}

			// Update manifest course entry; strictly preserve vaultHash/vaultUrl/vaultBytes/vaultQuestionCount.
			cm["bundleHash"] = newHash
			cm["bundleUrl"] = fmt.Sprintf("/data/courses/%s/bundle.%s.json", cid, newHash)
			cm["bundleBytes"] = len(newBytes)
			cm["questionCount"] = len(keptMaps)
			cm["totalQuestions"] = len(keptMaps)
			if structuralChanged {
				cm["curatedCount"] = countCurated(bundle, keptMaps)
			}
		}
	}

	if anyChanged && !dryRun {
		manifest["generatedAt"] = nowRFC
		manifestOut, err := json.MarshalIndent(manifest, "", "  ")
		if err != nil {
			return nil, fmt.Errorf("序列化 manifest.json 失败: %w", err)
		}
		if err := atomicWriteFile(manifestPath, manifestOut); err != nil {
			return nil, fmt.Errorf("写入 manifest.json 失败: %w", err)
		}
		if hasCatalog {
			catalog["generatedAt"] = nowRFC
			catOut, err := json.MarshalIndent(catalog, "", "  ")
			if err != nil {
				return nil, fmt.Errorf("序列化 telemetry_catalog.json 失败: %w", err)
			}
			if err := atomicWriteFile(catalogPath, catOut); err != nil {
				return nil, fmt.Errorf("写入 telemetry_catalog.json 失败: %w", err)
			}
		}
	}

	return summary, nil
}

func main() {
	patchesPath := flag.String("patches", "", "exported hot-patches JSON path (required)")
	dataDir := flag.String("data-dir", filepath.Join("data", "built"), "built data directory")
	dryRun := flag.Bool("dry-run", false, "preview compaction changes without writing files")
	flag.Parse()

	if strings.TrimSpace(*patchesPath) == "" {
		fmt.Fprintln(os.Stderr, "用法: go run ./cmd/sizheng-compact --patches <sizheng-patches-vN.json> [--data-dir data/built] [--dry-run]")
		os.Exit(1)
	}

	raw, err := os.ReadFile(*patchesPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "读取补丁文件失败: %v\n", err)
		os.Exit(1)
	}
	patches, maxVer, err := parsePatchFile(raw)
	if err != nil {
		fmt.Fprintf(os.Stderr, "%v\n", err)
		os.Exit(1)
	}
	if len(patches) == 0 {
		fmt.Println("补丁文件不包含任何补丁记录，无需压实。")
		return
	}

	summary, err := CompactPatches(*dataDir, patches, *dryRun)
	if err != nil {
		fmt.Fprintf(os.Stderr, "压实失败: %v\n", err)
		os.Exit(1)
	}
	if summary.MaxPatchVersion == 0 {
		summary.MaxPatchVersion = maxVer
	}

	modeLabel := "已写入"
	if *dryRun {
		modeLabel = "预览模式 (未写入磁盘)"
	}
	fmt.Printf("=== 热补丁压实结果 [%s] (maxPatchVersion=%d) ===\n", modeLabel, summary.MaxPatchVersion)
	for _, c := range summary.Courses {
		fmt.Printf("- %s: 更新 %d 题, 下架移除 %d 题, 剩余 %d 题, hash %s -> %s (%d -> %d bytes)\n",
			c.CourseID, c.PatchedCount, c.RemovedCount, c.TotalQuestions, c.OldHash, c.NewHash, c.OldBytes, c.NewBytes)
		if len(c.UnmatchedIDs) > 0 {
			fmt.Printf("  [提示] 未在基线中找到的题目 (%d): %s\n", len(c.UnmatchedIDs), strings.Join(c.UnmatchedIDs, ", "))
		}
	}
	if !*dryRun {
		fmt.Println("\n下一步:")
		fmt.Println("1. 提交更新后的 data/built/ (勿提交 vault_deks.json) 并发布新版本")
		fmt.Println("2. 服务器执行 `sizheng update`")
		fmt.Printf("3. 回到管理工作台「已生效热补丁」，点击「清理已合入补丁」并填写 <= v%d 执行安全清理\n", summary.MaxPatchVersion)
	}
}
