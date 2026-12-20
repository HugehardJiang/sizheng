package sync

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

// DeltaRecord matches the unified user_question_records wire format.
type DeltaRecord struct {
	CourseID           string   `json:"courseId"`
	QuestionID         string   `json:"questionId"`
	Attempts           int      `json:"attempts"`
	CorrectCount       int      `json:"correctCount"`
	WrongCount         int      `json:"wrongCount"`
	ConsecutiveCorrect int      `json:"consecutiveCorrect"`
	InWrongBook        bool     `json:"inWrongBook"`
	Bookmarked         bool     `json:"bookmarked"`
	EbbinghausStage    int      `json:"ebbinghausStage"`
	NextReviewAt       *int64   `json:"nextReviewAt"`
	LastAttemptAt      int64    `json:"lastAttemptAt"`
	LastCorrectAt      *int64   `json:"lastCorrectAt,omitempty"`
	LastWrongAt        *int64   `json:"lastWrongAt"`
	BookmarkUpdatedAt  int64    `json:"bookmarkUpdatedAt"`
	LastResult         string   `json:"lastResult"`
	LastDurationSec    *float64 `json:"lastDurationSec,omitempty"`
	SyncSeq            int64    `json:"syncSeq,omitempty"`
}

// DeltaExam matches the unified user_exam_records wire format.
type DeltaExam struct {
	ExamID    string          `json:"examId"`
	CourseID  string          `json:"courseId"`
	Score     float64         `json:"score"`
	CreatedAt int64           `json:"createdAt"`
	Payload   json.RawMessage `json:"payload"`
	SyncSeq   int64           `json:"syncSeq,omitempty"`
}

// DeltaNote matches the unified user_custom_notes wire format.
type DeltaNote struct {
	CourseID  string          `json:"courseId"`
	SectionID string          `json:"sectionId"`
	Note      json.RawMessage `json:"note"`
	Deleted   bool            `json:"deleted"`
	UpdatedAt int64           `json:"updatedAt"`
	SyncSeq   int64           `json:"syncSeq,omitempty"`
}

// DeltaPref matches the unified user_course_prefs wire format.
type DeltaPref struct {
	CourseID  string          `json:"courseId"`
	Prefs     json.RawMessage `json:"prefs"`
	UpdatedAt int64           `json:"updatedAt"`
	SyncSeq   int64           `json:"syncSeq,omitempty"`
}

// NormalizedLegacyBundle is the output of normalizing a legacy mayuan/xigai backup.
type NormalizedLegacyBundle struct {
	Source   string        `json:"source"`
	ExamDate string        `json:"examDate"`
	Records  []DeltaRecord `json:"records"`
	Exams    []DeltaExam   `json:"exams"`
	Notes    []DeltaNote   `json:"notes"`
}

// CanonicalizeID prepends "{courseID}:" if not already prefixed.
func CanonicalizeID(courseID, rawID string) string {
	rawID = strings.TrimSpace(rawID)
	if rawID == "" {
		return ""
	}
	prefix := courseID + ":"
	if strings.HasPrefix(rawID, prefix) {
		return rawID
	}
	return prefix + rawID
}

// NormalizeLegacyBackup parses a legacy mayuan-exam-prep or xigai-exam-prep backup payload
// and namespaces all question/chapter/section IDs under "{source}:".
func NormalizeLegacyBackup(sourceHint string, raw []byte) (*NormalizedLegacyBundle, error) {
	var root struct {
		App         string                     `json:"app"`
		ExamDate    string                     `json:"examDate"`
		Records     map[string]json.RawMessage `json:"records"`
		ExamHistory []json.RawMessage          `json:"examHistory"`
		CustomNotes map[string]json.RawMessage `json:"customNotes"`
	}
	if err := json.Unmarshal(raw, &root); err != nil {
		return nil, fmt.Errorf("%w: JSON 解析失败", ErrInvalidLegacyPayload)
	}

	source := strings.TrimSpace(sourceHint)
	if source == "" {
		switch root.App {
		case "mayuan-exam-prep":
			source = "mayuan"
		case "xigai-exam-prep":
			source = "xigai"
		}
	}
	if source != "mayuan" && source != "xigai" {
		return nil, fmt.Errorf("%w: 无法识别来源科目 (mayuan/xigai)", ErrInvalidLegacyPayload)
	}
	if root.App != "" && root.App != "mayuan-exam-prep" && root.App != "xigai-exam-prep" && root.App != "sizheng" {
		return nil, fmt.Errorf("%w: 不支持的 app 字段 %q", ErrInvalidLegacyPayload, root.App)
	}

	examDate := root.ExamDate
	if !dateRe.MatchString(examDate) {
		examDate = ""
	}
	nowMs := time.Now().UnixMilli()

	records := make([]DeltaRecord, 0, len(root.Records))
	for k, recRaw := range root.Records {
		var r struct {
			QuestionID         string   `json:"questionId"`
			Attempts           int      `json:"attempts"`
			CorrectCount       int      `json:"correctCount"`
			WrongCount         int      `json:"wrongCount"`
			ConsecutiveCorrect int      `json:"consecutiveCorrect"`
			InWrongBook        bool     `json:"inWrongBook"`
			Bookmarked         bool     `json:"bookmarked"`
			EbbinghausStage    int      `json:"ebbinghausStage"`
			NextReviewAt       *int64   `json:"nextReviewAt"`
			LastAttemptAt      int64    `json:"lastAttemptAt"`
			LastCorrectAt      *int64   `json:"lastCorrectAt"`
			LastWrongAt        *int64   `json:"lastWrongAt"`
			BookmarkUpdatedAt  int64    `json:"bookmarkUpdatedAt"`
			LastResult         string   `json:"lastResult"`
			LastDurationSec    *float64 `json:"lastDurationSec"`
		}
		if err := json.Unmarshal(recRaw, &r); err != nil {
			continue
		}
		qid := r.QuestionID
		if qid == "" {
			qid = k
		}
		qid = CanonicalizeID(source, qid)
		if qid == "" {
			continue
		}
		lastRes := r.LastResult
		if lastRes != "correct" && lastRes != "wrong" {
			lastRes = "correct"
		}
		bmUpd := r.BookmarkUpdatedAt
		if bmUpd == 0 && r.Bookmarked {
			if r.LastAttemptAt > 0 {
				bmUpd = r.LastAttemptAt
			} else {
				bmUpd = nowMs
			}
		}
		records = append(records, DeltaRecord{
			CourseID:           source,
			QuestionID:         qid,
			Attempts:           maxInt(0, r.Attempts),
			CorrectCount:       maxInt(0, r.CorrectCount),
			WrongCount:         maxInt(0, r.WrongCount),
			ConsecutiveCorrect: maxInt(0, r.ConsecutiveCorrect),
			InWrongBook:        r.InWrongBook,
			Bookmarked:         r.Bookmarked,
			EbbinghausStage:    clampInt(r.EbbinghausStage, 0, 12),
			NextReviewAt:       r.NextReviewAt,
			LastAttemptAt:      r.LastAttemptAt,
			LastCorrectAt:      r.LastCorrectAt,
			LastWrongAt:        r.LastWrongAt,
			BookmarkUpdatedAt:  bmUpd,
			LastResult:         lastRes,
			LastDurationSec:    r.LastDurationSec,
		})
	}

	exams := make([]DeltaExam, 0, len(root.ExamHistory))
	for i, exRaw := range root.ExamHistory {
		var obj map[string]any
		if err := json.Unmarshal(exRaw, &obj); err != nil {
			continue
		}
		rawID, _ := obj["id"].(string)
		if rawID == "" {
			rawID = fmt.Sprintf("legacy-%d-%d", nowMs, i)
		}
		examID := CanonicalizeID(source, rawID)
		obj["id"] = examID
		if chStats, ok := obj["chapterStats"].([]any); ok {
			for _, cs := range chStats {
				if m, ok := cs.(map[string]any); ok {
					if cid, ok := m["chapterId"].(string); ok && cid != "" {
						m["chapterId"] = CanonicalizeID(source, cid)
					}
				}
			}
		}
		if items, ok := obj["items"].([]any); ok {
			for _, it := range items {
				if m, ok := it.(map[string]any); ok {
					if qid, ok := m["questionId"].(string); ok && qid != "" {
						m["questionId"] = CanonicalizeID(source, qid)
					}
				}
			}
		}
		score := 0.0
		if f, ok := obj["score"].(float64); ok {
			score = f
		}
		createdAt := nowMs
		if f, ok := obj["createdAt"].(float64); ok && f > 0 {
			createdAt = int64(f)
		}
		marshaled, err := json.Marshal(obj)
		if err != nil {
			continue
		}
		exams = append(exams, DeltaExam{
			ExamID:    examID,
			CourseID:  source,
			Score:     score,
			CreatedAt: createdAt,
			Payload:   marshaled,
		})
	}

	notes := make([]DeltaNote, 0, len(root.CustomNotes))
	for secKey, noteRaw := range root.CustomNotes {
		var obj map[string]any
		if err := json.Unmarshal(noteRaw, &obj); err != nil {
			continue
		}
		rawSec, _ := obj["sectionId"].(string)
		if rawSec == "" {
			rawSec = secKey
		}
		secID := CanonicalizeID(source, rawSec)
		if secID == "" {
			continue
		}
		obj["sectionId"] = secID
		marshaled, err := json.Marshal(obj)
		if err != nil {
			continue
		}
		notes = append(notes, DeltaNote{
			CourseID:  source,
			SectionID: secID,
			Note:      marshaled,
			Deleted:   false,
			UpdatedAt: nowMs,
		})
	}

	return &NormalizedLegacyBundle{
		Source:   source,
		ExamDate: examDate,
		Records:  records,
		Exams:    exams,
		Notes:    notes,
	}, nil
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}
