package sync

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"sizheng/internal/store"
)

const (
	maxRecordsPerDelta = 10000
	maxExamsPerDelta   = 200
	maxNotesPerDelta   = 80
	maxPrefsPerDelta   = 20
	maxStoredExams     = 200
)

// DeltaRequest is the request payload for POST /api/v1/sync/delta.
type DeltaRequest struct {
	LastSyncSeq int64         `json:"lastSyncSeq"`
	Records     []DeltaRecord `json:"records"`
	Exams       []DeltaExam   `json:"exams"`
	Notes       []DeltaNote   `json:"notes"`
	Prefs       []DeltaPref   `json:"prefs"`
}

// DeltaBundle holds remote deltas returned to the syncing client.
type DeltaBundle struct {
	Records []DeltaRecord `json:"records"`
	Exams   []DeltaExam   `json:"exams"`
	Notes   []DeltaNote   `json:"notes"`
	Prefs   []DeltaPref   `json:"prefs"`
}

// DeltaResponse is the response payload for POST /api/v1/sync/delta.
type DeltaResponse struct {
	OK           bool        `json:"ok"`
	AckSeq       int64       `json:"ackSeq"`
	ServerTimeMs int64       `json:"serverTimeMs"`
	Deltas       DeltaBundle `json:"deltas"`
}

// DeltaService executes deterministic CRDT merges in SQLite WAL transactions.
type DeltaService struct {
	store *store.Store
}

// NewDeltaService creates a DeltaService backed by Store.
func NewDeltaService(st *store.Store) *DeltaService {
	return &DeltaService{store: st}
}

// SyncDelta merges incoming dirty records/exams/notes/prefs in one SQLite write transaction
// and returns the new ackSeq plus all remote deltas newer than req.LastSyncSeq.
func (s *DeltaService) SyncDelta(ctx context.Context, userID int64, req DeltaRequest) (*DeltaResponse, error) {
	if len(req.Records) > maxRecordsPerDelta || len(req.Exams) > maxExamsPerDelta ||
		len(req.Notes) > maxNotesPerDelta || len(req.Prefs) > maxPrefsPerDelta {
		return nil, errors.New("单次同步条目数超出上限")
	}

	var startSeq int64
	var ackSeq int64
	mergedRecordsBack := make([]DeltaRecord, 0)
	mergedNotesBack := make([]DeltaNote, 0)
	mergedPrefsBack := make([]DeltaPref, 0)

	err := s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `SELECT sync_seq FROM users WHERE id = ?`, userID).Scan(&startSeq); err != nil {
			return err
		}
		seq := startSeq

		// 1. Merge question records deterministically.
		for _, in := range req.Records {
			courseID := strings.TrimSpace(in.CourseID)
			qid := strings.TrimSpace(in.QuestionID)
			if courseID == "" || qid == "" || len(courseID) > 32 || len(qid) > 128 {
				continue
			}
			in.CourseID = courseID
			in.QuestionID = CanonicalizeID(courseID, qid)
			if in.LastResult != "" && in.LastResult != "correct" && in.LastResult != "wrong" {
				in.LastResult = "correct"
			}
			in.EbbinghausStage = clampInt(in.EbbinghausStage, 0, 12)
			if in.Attempts < 0 {
				in.Attempts = 0
			}
			if in.CorrectCount < 0 {
				in.CorrectCount = 0
			}
			if in.WrongCount < 0 {
				in.WrongCount = 0
			}

			var existing DeltaRecord
			var inWrongInt, bmInt int
			var nextRev, lastCorr, lastWrong sql.NullInt64
			var lastDur sql.NullFloat64
			err := tx.QueryRowContext(ctx, `
				SELECT attempts, correct_count, wrong_count, consecutive_correct,
				       in_wrong_book, bookmarked, ebbinghaus_stage, next_review_at_ms,
				       last_attempt_at_ms, last_correct_at_ms, last_wrong_at_ms,
				       bookmark_updated_at_ms, last_result, last_duration_sec, sync_seq
				FROM user_question_records
				WHERE user_id = ? AND course_id = ? AND question_id = ?
			`, userID, in.CourseID, in.QuestionID).Scan(
				&existing.Attempts, &existing.CorrectCount, &existing.WrongCount, &existing.ConsecutiveCorrect,
				&inWrongInt, &bmInt, &existing.EbbinghausStage, &nextRev,
				&existing.LastAttemptAt, &lastCorr, &lastWrong,
				&existing.BookmarkUpdatedAt, &existing.LastResult, &lastDur, &existing.SyncSeq,
			)
			hasExisting := err == nil
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}

			merged := in
			serverWon := false
			if hasExisting {
				existing.CourseID = in.CourseID
				existing.QuestionID = in.QuestionID
				existing.InWrongBook = inWrongInt != 0
				existing.Bookmarked = bmInt != 0
				if nextRev.Valid {
					v := nextRev.Int64
					existing.NextReviewAt = &v
				}
				if lastCorr.Valid {
					v := lastCorr.Int64
					existing.LastCorrectAt = &v
				}
				if lastWrong.Valid {
					v := lastWrong.Int64
					existing.LastWrongAt = &v
				}
				if lastDur.Valid {
					v := lastDur.Float64
					existing.LastDurationSec = &v
				}
				merged, serverWon = mergeQuestionRecord(existing, in)
			}

			seq++
			merged.SyncSeq = seq
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO user_question_records (
					user_id, course_id, question_id, attempts, correct_count, wrong_count,
					consecutive_correct, in_wrong_book, bookmarked, ebbinghaus_stage,
					next_review_at_ms, last_attempt_at_ms, last_correct_at_ms, last_wrong_at_ms,
					bookmark_updated_at_ms, last_result, last_duration_sec, sync_seq
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(user_id, course_id, question_id) DO UPDATE SET
					attempts = excluded.attempts,
					correct_count = excluded.correct_count,
					wrong_count = excluded.wrong_count,
					consecutive_correct = excluded.consecutive_correct,
					in_wrong_book = excluded.in_wrong_book,
					bookmarked = excluded.bookmarked,
					ebbinghaus_stage = excluded.ebbinghaus_stage,
					next_review_at_ms = excluded.next_review_at_ms,
					last_attempt_at_ms = excluded.last_attempt_at_ms,
					last_correct_at_ms = excluded.last_correct_at_ms,
					last_wrong_at_ms = excluded.last_wrong_at_ms,
					bookmark_updated_at_ms = excluded.bookmark_updated_at_ms,
					last_result = excluded.last_result,
					last_duration_sec = excluded.last_duration_sec,
					sync_seq = excluded.sync_seq
			`,
				userID, merged.CourseID, merged.QuestionID,
				merged.Attempts, merged.CorrectCount, merged.WrongCount,
				merged.ConsecutiveCorrect, boolToInt(merged.InWrongBook), boolToInt(merged.Bookmarked),
				merged.EbbinghausStage, nullableInt64(merged.NextReviewAt),
				merged.LastAttemptAt, nullableInt64(merged.LastCorrectAt), nullableInt64(merged.LastWrongAt),
				merged.BookmarkUpdatedAt, merged.LastResult, floatOrZero(merged.LastDurationSec), merged.SyncSeq,
			); err != nil {
				return err
			}
			if serverWon {
				mergedRecordsBack = append(mergedRecordsBack, merged)
			}
		}

		// 2. Add-only set union for mock exams (keep newest 200 per user).
		insertedExam := false
		for _, ex := range req.Exams {
			examID := strings.TrimSpace(ex.ExamID)
			courseID := strings.TrimSpace(ex.CourseID)
			if examID == "" || courseID == "" || len(examID) > 128 || len(ex.Payload) == 0 || len(ex.Payload) > 128*1024 {
				continue
			}
			if !json.Valid(ex.Payload) {
				continue
			}
			seq++
			res, err := tx.ExecContext(ctx, `
				INSERT OR IGNORE INTO user_exam_records (user_id, exam_id, course_id, payload_json, score, created_at_ms, sync_seq)
				VALUES (?, ?, ?, ?, ?, ?, ?)
			`, userID, examID, courseID, string(ex.Payload), ex.Score, ex.CreatedAt, seq)
			if err != nil {
				return err
			}
			if n, _ := res.RowsAffected(); n > 0 {
				insertedExam = true
			} else {
				seq--
			}
		}
		if insertedExam {
			_, err := tx.ExecContext(ctx, `
				DELETE FROM user_exam_records
				WHERE user_id = ? AND exam_id NOT IN (
					SELECT exam_id FROM user_exam_records
					WHERE user_id = ?
					ORDER BY created_at_ms DESC
					LIMIT ?
				)
			`, userID, userID, maxStoredExams)
			if err != nil {
				return err
			}
		}

		// 3. LWW merge for custom notes by updated_at_ms.
		for _, n := range req.Notes {
			courseID := strings.TrimSpace(n.CourseID)
			secID := strings.TrimSpace(n.SectionID)
			if courseID == "" || secID == "" || len(n.Note) > 128*1024 {
				continue
			}
			if len(n.Note) == 0 {
				n.Note = json.RawMessage(`{}`)
			}
			if !json.Valid(n.Note) {
				continue
			}
			secID = CanonicalizeID(courseID, secID)

			var curUpd int64
			var curJSON string
			var curDel int
			err := tx.QueryRowContext(ctx, `
				SELECT note_json, deleted, updated_at_ms
				FROM user_custom_notes
				WHERE user_id = ? AND course_id = ? AND section_id = ?
			`, userID, courseID, secID).Scan(&curJSON, &curDel, &curUpd)
			if err == nil && curUpd > n.UpdatedAt {
				mergedNotesBack = append(mergedNotesBack, DeltaNote{
					CourseID:  courseID,
					SectionID: secID,
					Note:      json.RawMessage(curJSON),
					Deleted:   curDel != 0,
					UpdatedAt: curUpd,
				})
				continue
			}
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}

			seq++
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO user_custom_notes (user_id, course_id, section_id, note_json, deleted, updated_at_ms, sync_seq)
				VALUES (?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(user_id, course_id, section_id) DO UPDATE SET
					note_json = excluded.note_json,
					deleted = excluded.deleted,
					updated_at_ms = excluded.updated_at_ms,
					sync_seq = excluded.sync_seq
			`, userID, courseID, secID, string(n.Note), boolToInt(n.Deleted), n.UpdatedAt, seq); err != nil {
				return err
			}
		}

		// 4. LWW merge for course/global prefs by updated_at_ms.
		for _, p := range req.Prefs {
			courseID := strings.TrimSpace(p.CourseID)
			if courseID == "" || len(courseID) > 32 || len(p.Prefs) == 0 || len(p.Prefs) > 32*1024 {
				continue
			}
			if !json.Valid(p.Prefs) {
				continue
			}
			var curUpd int64
			var curJSON string
			err := tx.QueryRowContext(ctx, `
				SELECT prefs_json, updated_at_ms
				FROM user_course_prefs
				WHERE user_id = ? AND course_id = ?
			`, userID, courseID).Scan(&curJSON, &curUpd)
			if err == nil && curUpd > p.UpdatedAt {
				mergedPrefsBack = append(mergedPrefsBack, DeltaPref{
					CourseID:  courseID,
					Prefs:     json.RawMessage(curJSON),
					UpdatedAt: curUpd,
				})
				continue
			}
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}

			seq++
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO user_course_prefs (user_id, course_id, prefs_json, updated_at_ms, sync_seq)
				VALUES (?, ?, ?, ?, ?)
				ON CONFLICT(user_id, course_id) DO UPDATE SET
					prefs_json = excluded.prefs_json,
					updated_at_ms = excluded.updated_at_ms,
					sync_seq = excluded.sync_seq
			`, userID, courseID, string(p.Prefs), p.UpdatedAt, seq); err != nil {
				return err
			}
		}

		if seq != startSeq {
			// Promote trust_level to at least 1 once user has >= 30 answered questions.
			var answeredCount int
			_ = tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM user_question_records WHERE user_id = ? AND attempts > 0`, userID).Scan(&answeredCount)
			minTrust := 0
			if answeredCount >= 30 {
				minTrust = 1
			}
			if _, err := tx.ExecContext(ctx, `
				UPDATE users
				SET sync_seq = ?,
				    trust_level = CASE WHEN trust_level < ? THEN ? ELSE trust_level END,
				    updated_at_ms = ?
				WHERE id = ?
			`, seq, minTrust, minTrust, time.Now().UnixMilli(), userID); err != nil {
				return err
			}
		}
		ackSeq = seq
		return nil
	})
	if err != nil {
		return nil, err
	}

	// Fetch remote deltas in (req.LastSyncSeq, startSeq] from ReadDB.
	deltas, err := s.fetchRemoteDeltas(ctx, userID, req.LastSyncSeq, startSeq)
	if err != nil {
		return nil, err
	}
	deltas.Records = appendUniqueRecords(deltas.Records, mergedRecordsBack)
	deltas.Notes = appendUniqueNotes(deltas.Notes, mergedNotesBack)
	deltas.Prefs = appendUniquePrefs(deltas.Prefs, mergedPrefsBack)

	return &DeltaResponse{
		OK:           true,
		AckSeq:       ackSeq,
		ServerTimeMs: time.Now().UnixMilli(),
		Deltas:       deltas,
	}, nil
}

// mergeQuestionRecord performs deterministic commutative merge of two records for the same question.
// Returns (merged, serverContributedChanges).
func mergeQuestionRecord(existing, incoming DeltaRecord) (DeltaRecord, bool) {
	out := incoming
	serverWon := false

	// Monotonic counters: commutative max merge.
	if existing.CorrectCount > out.CorrectCount {
		out.CorrectCount = existing.CorrectCount
		serverWon = true
	}
	if existing.WrongCount > out.WrongCount {
		out.WrongCount = existing.WrongCount
		serverWon = true
	}
	if existing.Attempts > out.Attempts {
		out.Attempts = existing.Attempts
		serverWon = true
	}
	if minAtt := out.CorrectCount + out.WrongCount; out.Attempts < minAtt {
		out.Attempts = minAtt
	}

	// Attempt state LWW by lastAttemptAt.
	if existing.LastAttemptAt > incoming.LastAttemptAt {
		out.LastAttemptAt = existing.LastAttemptAt
		out.LastResult = existing.LastResult
		out.ConsecutiveCorrect = existing.ConsecutiveCorrect
		out.InWrongBook = existing.InWrongBook
		out.EbbinghausStage = existing.EbbinghausStage
		out.NextReviewAt = existing.NextReviewAt
		out.LastDurationSec = existing.LastDurationSec
		serverWon = true
	}

	// Max timestamps for lastCorrectAt & lastWrongAt.
	if existing.LastCorrectAt != nil && (out.LastCorrectAt == nil || *existing.LastCorrectAt > *out.LastCorrectAt) {
		v := *existing.LastCorrectAt
		out.LastCorrectAt = &v
		serverWon = true
	}
	if existing.LastWrongAt != nil && (out.LastWrongAt == nil || *existing.LastWrongAt > *out.LastWrongAt) {
		v := *existing.LastWrongAt
		out.LastWrongAt = &v
		serverWon = true
	}

	// Independent LWW for bookmarked via bookmarkUpdatedAt.
	if existing.BookmarkUpdatedAt > incoming.BookmarkUpdatedAt {
		out.Bookmarked = existing.Bookmarked
		out.BookmarkUpdatedAt = existing.BookmarkUpdatedAt
		serverWon = true
	} else if existing.BookmarkUpdatedAt == incoming.BookmarkUpdatedAt && existing.Bookmarked && !incoming.Bookmarked {
		// Deterministic tie-breaker: bookmarked=true wins ties.
		out.Bookmarked = true
		serverWon = true
	}

	return out, serverWon
}

func (s *DeltaService) fetchRemoteDeltas(ctx context.Context, userID, sinceSeq, upToSeq int64) (DeltaBundle, error) {
	bundle := DeltaBundle{
		Records: make([]DeltaRecord, 0),
		Exams:   make([]DeltaExam, 0),
		Notes:   make([]DeltaNote, 0),
		Prefs:   make([]DeltaPref, 0),
	}
	if upToSeq <= sinceSeq {
		return bundle, nil
	}

	// Records
	rRows, err := s.store.ReadDB.QueryContext(ctx, `
		SELECT course_id, question_id, attempts, correct_count, wrong_count,
		       consecutive_correct, in_wrong_book, bookmarked, ebbinghaus_stage,
		       next_review_at_ms, last_attempt_at_ms, last_correct_at_ms, last_wrong_at_ms,
		       bookmark_updated_at_ms, last_result, last_duration_sec, sync_seq
		FROM user_question_records
		WHERE user_id = ? AND sync_seq > ? AND sync_seq <= ?
		ORDER BY sync_seq ASC
	`, userID, sinceSeq, upToSeq)
	if err != nil {
		return bundle, err
	}
	defer rRows.Close()
	for rRows.Next() {
		var r DeltaRecord
		var inWrong, bm int
		var nextRev, lastCorr, lastWrong sql.NullInt64
		var lastDur sql.NullFloat64
		if err := rRows.Scan(
			&r.CourseID, &r.QuestionID, &r.Attempts, &r.CorrectCount, &r.WrongCount,
			&r.ConsecutiveCorrect, &inWrong, &bm, &r.EbbinghausStage,
			&nextRev, &r.LastAttemptAt, &lastCorr, &lastWrong,
			&r.BookmarkUpdatedAt, &r.LastResult, &lastDur, &r.SyncSeq,
		); err != nil {
			return bundle, err
		}
		r.InWrongBook = inWrong != 0
		r.Bookmarked = bm != 0
		if nextRev.Valid {
			v := nextRev.Int64
			r.NextReviewAt = &v
		}
		if lastCorr.Valid {
			v := lastCorr.Int64
			r.LastCorrectAt = &v
		}
		if lastWrong.Valid {
			v := lastWrong.Int64
			r.LastWrongAt = &v
		}
		if lastDur.Valid && lastDur.Float64 > 0 {
			v := lastDur.Float64
			r.LastDurationSec = &v
		}
		bundle.Records = append(bundle.Records, r)
	}
	if err := rRows.Err(); err != nil {
		return bundle, err
	}

	// Exams
	eRows, err := s.store.ReadDB.QueryContext(ctx, `
		SELECT exam_id, course_id, payload_json, score, created_at_ms, sync_seq
		FROM user_exam_records
		WHERE user_id = ? AND sync_seq > ? AND sync_seq <= ?
		ORDER BY sync_seq ASC
	`, userID, sinceSeq, upToSeq)
	if err != nil {
		return bundle, err
	}
	defer eRows.Close()
	for eRows.Next() {
		var ex DeltaExam
		var payloadStr string
		if err := eRows.Scan(&ex.ExamID, &ex.CourseID, &payloadStr, &ex.Score, &ex.CreatedAt, &ex.SyncSeq); err != nil {
			return bundle, err
		}
		ex.Payload = json.RawMessage(payloadStr)
		bundle.Exams = append(bundle.Exams, ex)
	}
	if err := eRows.Err(); err != nil {
		return bundle, err
	}

	// Notes
	nRows, err := s.store.ReadDB.QueryContext(ctx, `
		SELECT course_id, section_id, note_json, deleted, updated_at_ms, sync_seq
		FROM user_custom_notes
		WHERE user_id = ? AND sync_seq > ? AND sync_seq <= ?
		ORDER BY sync_seq ASC
	`, userID, sinceSeq, upToSeq)
	if err != nil {
		return bundle, err
	}
	defer nRows.Close()
	for nRows.Next() {
		var n DeltaNote
		var noteStr string
		var delInt int
		if err := nRows.Scan(&n.CourseID, &n.SectionID, &noteStr, &delInt, &n.UpdatedAt, &n.SyncSeq); err != nil {
			return bundle, err
		}
		n.Note = json.RawMessage(noteStr)
		n.Deleted = delInt != 0
		bundle.Notes = append(bundle.Notes, n)
	}
	if err := nRows.Err(); err != nil {
		return bundle, err
	}

	// Prefs
	pRows, err := s.store.ReadDB.QueryContext(ctx, `
		SELECT course_id, prefs_json, updated_at_ms, sync_seq
		FROM user_course_prefs
		WHERE user_id = ? AND sync_seq > ? AND sync_seq <= ?
		ORDER BY sync_seq ASC
	`, userID, sinceSeq, upToSeq)
	if err != nil {
		return bundle, err
	}
	defer pRows.Close()
	for pRows.Next() {
		var p DeltaPref
		var prefsStr string
		if err := pRows.Scan(&p.CourseID, &prefsStr, &p.UpdatedAt, &p.SyncSeq); err != nil {
			return bundle, err
		}
		p.Prefs = json.RawMessage(prefsStr)
		bundle.Prefs = append(bundle.Prefs, p)
	}
	return bundle, pRows.Err()
}

func appendUniqueRecords(base, extra []DeltaRecord) []DeltaRecord {
	if len(extra) == 0 {
		return base
	}
	idx := make(map[string]int, len(base))
	for i, r := range base {
		idx[r.CourseID+"\x00"+r.QuestionID] = i
	}
	for _, r := range extra {
		k := r.CourseID + "\x00" + r.QuestionID
		if pos, ok := idx[k]; ok {
			base[pos] = r
		} else {
			idx[k] = len(base)
			base = append(base, r)
		}
	}
	return base
}

func appendUniqueNotes(base, extra []DeltaNote) []DeltaNote {
	if len(extra) == 0 {
		return base
	}
	idx := make(map[string]int, len(base))
	for i, n := range base {
		idx[n.CourseID+"\x00"+n.SectionID] = i
	}
	for _, n := range extra {
		k := n.CourseID + "\x00" + n.SectionID
		if pos, ok := idx[k]; ok {
			base[pos] = n
		} else {
			idx[k] = len(base)
			base = append(base, n)
		}
	}
	return base
}

func appendUniquePrefs(base, extra []DeltaPref) []DeltaPref {
	if len(extra) == 0 {
		return base
	}
	idx := make(map[string]int, len(base))
	for i, p := range base {
		idx[p.CourseID] = i
	}
	for _, p := range extra {
		if pos, ok := idx[p.CourseID]; ok {
			base[pos] = p
		} else {
			idx[p.CourseID] = len(base)
			base = append(base, p)
		}
	}
	return base
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func nullableInt64(p *int64) any {
	if p == nil {
		return nil
	}
	return *p
}

func floatOrZero(p *float64) float64 {
	if p == nil {
		return 0
	}
	return *p
}
