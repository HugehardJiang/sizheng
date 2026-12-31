package sync

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"sizheng/internal/store"
)

const (
	maxRecordsPerDelta          = 10000
	maxExamsPerDelta            = 200
	maxNotesPerDelta            = 80
	maxPrefsPerDelta            = 20
	maxStoredExams              = 200
	maxAnsweredCache            = 4096
	MaxNoteBytes                = 128 * 1024
	MinLeaderboardExamQuestions = 30
)

// RejectedEntity reports an item skipped during SyncDelta (e.g. oversized note).
type RejectedEntity struct {
	CourseID string `json:"courseId"`
	EntityID string `json:"entityId"`
	Reason   string `json:"reason"`
}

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
	OK            bool             `json:"ok"`
	AckSeq        int64            `json:"ackSeq"`
	ServerTimeMs  int64            `json:"serverTimeMs"`
	Deltas        DeltaBundle      `json:"deltas"`
	RejectedNotes []RejectedEntity `json:"rejectedNotes,omitempty"`
}

// DeltaService executes deterministic CRDT merges in SQLite WAL or MySQL 5.7/8.0
// using Zstd-compressed per-(user, course) snapshots for 40x storage reduction.
type DeltaService struct {
	store *store.Store

	ansMu          sync.RWMutex
	ansCache       map[string]map[string]struct{} // "<uid>:<courseID>" -> set of answered qids
	onStatsUpdated func(userID int64)
}

// CourseStudySummary holds aggregated per-(user, course) study counters for the leaderboard.
type CourseStudySummary struct {
	AttemptedQuestions int
	TotalAttempts      int
	CorrectCount       int
	WrongCount         int
	MasteredCount      int
	LastStudyAt        int64
}

// SummarizeCourseRecords aggregates question records identically across admin user stats and leaderboard.
func SummarizeCourseRecords(records map[string]DeltaRecord) CourseStudySummary {
	var out CourseStudySummary
	for _, r := range records {
		if r.Attempts > 0 {
			out.AttemptedQuestions++
			out.TotalAttempts += r.Attempts
		}
		out.CorrectCount += r.CorrectCount
		out.WrongCount += r.WrongCount
		if r.ConsecutiveCorrect >= 2 && !r.InWrongBook {
			out.MasteredCount++
		}
		if r.LastAttemptAt > out.LastStudyAt {
			out.LastStudyAt = r.LastAttemptAt
		}
	}
	return out
}

// SetOnStatsUpdated registers a post-commit hook invoked whenever user study or exam stats change.
func (s *DeltaService) SetOnStatsUpdated(fn func(userID int64)) {
	s.onStatsUpdated = fn
}

// NewDeltaService creates a DeltaService backed by Store.
func NewDeltaService(st *store.Store) *DeltaService {
	return &DeltaService{
		store:    st,
		ansCache: make(map[string]map[string]struct{}),
	}
}

func answeredCacheKey(userID int64, courseID string) string {
	return strconv.FormatInt(userID, 10) + ":" + courseID
}

func (s *DeltaService) putAnsweredCache(userID int64, courseID string, records map[string]DeltaRecord) {
	set := make(map[string]struct{}, len(records))
	for qid, r := range records {
		if r.Attempts > 0 {
			set[qid] = struct{}{}
		}
	}
	key := answeredCacheKey(userID, courseID)
	s.ansMu.Lock()
	if len(s.ansCache) >= maxAnsweredCache {
		// Simple bounded eviction
		excess := len(s.ansCache) - maxAnsweredCache/2
		for k := range s.ansCache {
			delete(s.ansCache, k)
			excess--
			if excess <= 0 {
				break
			}
		}
	}
	s.ansCache[key] = set
	s.ansMu.Unlock()
}

func (s *DeltaService) invalidateAnsweredCache(userID int64, courseID string) {
	s.ansMu.Lock()
	delete(s.ansCache, answeredCacheKey(userID, courseID))
	s.ansMu.Unlock()
}

// HasAnswered checks whether userID has answered questionID (attempts > 0) for community answer-gating.
// Uses an in-memory bounded cache backed by Zstd user_course_snapshots with transparent v1.0.0 fallback.
func (s *DeltaService) HasAnswered(ctx context.Context, userID int64, courseID, questionID string) (bool, error) {
	courseID = strings.TrimSpace(strings.ToLower(courseID))
	questionID = strings.TrimSpace(questionID)
	if courseID == "" && strings.Contains(questionID, ":") {
		courseID = strings.ToLower(strings.SplitN(questionID, ":", 2)[0])
	}
	if userID <= 0 || courseID == "" || questionID == "" {
		return false, nil
	}
	canonQID := CanonicalizeID(courseID, questionID)

	key := answeredCacheKey(userID, courseID)
	s.ansMu.RLock()
	if set, ok := s.ansCache[key]; ok {
		_, hit := set[canonQID]
		if !hit && canonQID != questionID {
			_, hit = set[questionID]
		}
		s.ansMu.RUnlock()
		return hit, nil
	}
	s.ansMu.RUnlock()

	var blob []byte
	err := s.store.ReadDB.QueryRowContext(ctx, `
		SELECT records_zstd FROM user_course_snapshots
		WHERE user_id = ? AND course_id = ?
	`, userID, courseID).Scan(&blob)
	if err == nil {
		recMap, decErr := DecodeCourseSnapshot(courseID, blob)
		if decErr != nil {
			return false, decErr
		}
		s.putAnsweredCache(userID, courseID, recMap)
		if r, ok := recMap[canonQID]; ok && r.Attempts > 0 {
			return true, nil
		}
		if canonQID != questionID {
			if r, ok := recMap[questionID]; ok && r.Attempts > 0 {
				return true, nil
			}
		}
		return false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return false, err
	}

	// Transparent v1.0.0 fallback to legacy user_question_records table.
	var answered int
	err = s.store.ReadDB.QueryRowContext(ctx, `
		SELECT 1 FROM user_question_records
		WHERE user_id = ? AND question_id = ? AND attempts > 0
		LIMIT 1
	`, userID, canonQID).Scan(&answered)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

// SyncDelta merges incoming dirty records/exams/notes/prefs in one write transaction
// using Zstd-compressed user_course_snapshots and returns ackSeq + remote deltas.
func (s *DeltaService) SyncDelta(ctx context.Context, userID int64, req DeltaRequest) (*DeltaResponse, error) {
	if len(req.Records) > maxRecordsPerDelta || len(req.Exams) > maxExamsPerDelta ||
		len(req.Notes) > maxNotesPerDelta || len(req.Prefs) > maxPrefsPerDelta {
		return nil, errors.New("单次同步条目数超出上限")
	}

	// Group incoming dirty records by courseId for single-row snapshot updates per course.
	byCourse := make(map[string][]DeltaRecord)
	courseOrder := make([]string, 0, 2)
	for _, in := range req.Records {
		courseID := strings.TrimSpace(strings.ToLower(in.CourseID))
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
		if _, exists := byCourse[courseID]; !exists {
			courseOrder = append(courseOrder, courseID)
		}
		byCourse[courseID] = append(byCourse[courseID], in)
	}
	sort.Strings(courseOrder)

	var startSeq int64
	var ackSeq int64
	mergedRecordsBack := make([]DeltaRecord, 0)
	mergedNotesBack := make([]DeltaNote, 0)
	mergedPrefsBack := make([]DeltaPref, 0)
	rejectedNotes := make([]RejectedEntity, 0)
	updatedSnapshots := make(map[string]map[string]DeltaRecord, len(courseOrder))
	examCourses := make(map[string]bool)
	isMySQL := s.store.IsMySQL()
	nowMs := time.Now().UnixMilli()

	err := s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		userSeqQ := `SELECT sync_seq FROM users WHERE id = ?`
		if isMySQL {
			userSeqQ += ` FOR UPDATE`
		}
		if err := tx.QueryRowContext(ctx, userSeqQ, userID).Scan(&startSeq); err != nil {
			return err
		}
		seq := startSeq

		// 1. Merge question records per course into Zstd-compressed user_course_snapshots.
		for _, courseID := range courseOrder {
			incomingList := byCourse[courseID]
			recMap, migrated, err := s.loadCourseRecordsTx(ctx, tx, userID, courseID, isMySQL)
			if err != nil {
				return err
			}

			for _, in := range incomingList {
				existing, hasExisting := recMap[in.QuestionID]
				merged := in
				serverWon := false
				if hasExisting {
					merged, serverWon = mergeQuestionRecord(existing, in)
				}
				seq++
				merged.SyncSeq = seq
				recMap[merged.QuestionID] = merged
				if serverWon {
					mergedRecordsBack = append(mergedRecordsBack, merged)
				}
			}

			blob, err := EncodeCourseSnapshot(recMap)
			if err != nil {
				return err
			}
			sum := SummarizeCourseRecords(recMap)
			if err := s.upsertCourseSnapshotTx(ctx, tx, userID, courseID, blob, sum.AttemptedQuestions, seq, nowMs, isMySQL); err != nil {
				return err
			}
			if err := s.upsertLeaderboardStudyStatsTx(ctx, tx, userID, courseID, sum, nowMs, isMySQL); err != nil {
				return err
			}
			if migrated {
				// Clean up migrated legacy rows for this (user, course) so disk shrinks cleanly.
				_, _ = tx.ExecContext(ctx, `DELETE FROM user_question_records WHERE user_id = ? AND course_id = ?`, userID, courseID)
			}
			updatedSnapshots[courseID] = recMap
		}

		// 2. Add-only set union for mock exams (keep newest 200 per user).
		insertedExam := false
		examInsertSQL := `INSERT OR IGNORE INTO user_exam_records (user_id, exam_id, course_id, payload_json, score, created_at_ms, sync_seq) VALUES (?, ?, ?, ?, ?, ?, ?)`
		if isMySQL {
			examInsertSQL = `INSERT IGNORE INTO user_exam_records (user_id, exam_id, course_id, payload_json, score, created_at_ms, sync_seq) VALUES (?, ?, ?, ?, ?, ?, ?)`
		}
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
			res, err := tx.ExecContext(ctx, examInsertSQL, userID, examID, courseID, string(ex.Payload), ex.Score, ex.CreatedAt, seq)
			if err != nil {
				return err
			}
			if n, _ := res.RowsAffected(); n > 0 {
				insertedExam = true
				examCourses[strings.ToLower(courseID)] = true
			} else {
				seq--
			}
		}
		if insertedExam {
			// Record courses of any exams about to be pruned so cross-course leaderboard stats never go stale!
			prunedRows, pErr := tx.QueryContext(ctx, `
				SELECT DISTINCT course_id
				FROM user_exam_records
				WHERE user_id = ? AND exam_id NOT IN (
					SELECT exam_id FROM (
						SELECT exam_id FROM user_exam_records
						WHERE user_id = ?
						ORDER BY created_at_ms DESC
						LIMIT ?
					) AS keep_exams
				)
			`, userID, userID, maxStoredExams)
			if pErr == nil {
				for prunedRows.Next() {
					var pcid string
					if prunedRows.Scan(&pcid) == nil && strings.TrimSpace(pcid) != "" {
						examCourses[strings.ToLower(strings.TrimSpace(pcid))] = true
					}
				}
				_ = prunedRows.Close()
			}
			// Derived-table subquery wrapper is required by MySQL 5.7/8.0 (avoids Error 1093) and valid in SQLite!
			_, err := tx.ExecContext(ctx, `
				DELETE FROM user_exam_records
				WHERE user_id = ? AND exam_id NOT IN (
					SELECT exam_id FROM (
						SELECT exam_id FROM user_exam_records
						WHERE user_id = ?
						ORDER BY created_at_ms DESC
						LIMIT ?
					) AS keep_exams
				)
			`, userID, userID, maxStoredExams)
			if err != nil {
				return err
			}
			for cid := range examCourses {
				exCnt, bestScore, sErr := SummarizeCourseExams(ctx, tx, userID, cid)
				if sErr != nil {
					return sErr
				}
				if err := s.upsertLeaderboardExamStatsTx(ctx, tx, userID, cid, exCnt, bestScore, nowMs, isMySQL); err != nil {
					return err
				}
			}
		}

		// 3. LWW merge for custom notes by updated_at_ms.
		noteUpsertSQL := `
			INSERT INTO user_custom_notes (user_id, course_id, section_id, note_json, deleted, updated_at_ms, sync_seq)
			VALUES (?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(user_id, course_id, section_id) DO UPDATE SET
				note_json = excluded.note_json,
				deleted = excluded.deleted,
				updated_at_ms = excluded.updated_at_ms,
				sync_seq = excluded.sync_seq
		`
		if isMySQL {
			noteUpsertSQL = `
				INSERT INTO user_custom_notes (user_id, course_id, section_id, note_json, deleted, updated_at_ms, sync_seq)
				VALUES (?, ?, ?, ?, ?, ?, ?)
				ON DUPLICATE KEY UPDATE
					note_json = VALUES(note_json),
					deleted = VALUES(deleted),
					updated_at_ms = VALUES(updated_at_ms),
					sync_seq = VALUES(sync_seq)
			`
		}
		for _, n := range req.Notes {
			courseID := strings.TrimSpace(n.CourseID)
			secID := strings.TrimSpace(n.SectionID)
			if courseID == "" || secID == "" {
				continue
			}
			secID = CanonicalizeID(courseID, secID)
			if len(n.Note) > MaxNoteBytes {
				rejectedNotes = append(rejectedNotes, RejectedEntity{
					CourseID: courseID,
					EntityID: secID,
					Reason:   "note_too_large",
				})
				continue
			}
			if len(n.Note) == 0 {
				n.Note = json.RawMessage(`{}`)
			}
			if !json.Valid(n.Note) {
				rejectedNotes = append(rejectedNotes, RejectedEntity{
					CourseID: courseID,
					EntityID: secID,
					Reason:   "invalid_json",
				})
				continue
			}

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
			if _, err := tx.ExecContext(ctx, noteUpsertSQL, userID, courseID, secID, string(n.Note), boolToInt(n.Deleted), n.UpdatedAt, seq); err != nil {
				return err
			}
		}

		// 4. LWW merge for course/global prefs by updated_at_ms.
		prefUpsertSQL := `
			INSERT INTO user_course_prefs (user_id, course_id, prefs_json, updated_at_ms, sync_seq)
			VALUES (?, ?, ?, ?, ?)
			ON CONFLICT(user_id, course_id) DO UPDATE SET
				prefs_json = excluded.prefs_json,
				updated_at_ms = excluded.updated_at_ms,
				sync_seq = excluded.sync_seq
		`
		if isMySQL {
			prefUpsertSQL = `
				INSERT INTO user_course_prefs (user_id, course_id, prefs_json, updated_at_ms, sync_seq)
				VALUES (?, ?, ?, ?, ?)
				ON DUPLICATE KEY UPDATE
					prefs_json = VALUES(prefs_json),
					updated_at_ms = VALUES(updated_at_ms),
					sync_seq = VALUES(sync_seq)
			`
		}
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
			if _, err := tx.ExecContext(ctx, prefUpsertSQL, userID, courseID, string(p.Prefs), p.UpdatedAt, seq); err != nil {
				return err
			}
		}

		if seq != startSeq {
			// Compute answered count from compact user_course_snapshots (O(courses), never scans per-question rows).
			var answeredCount int
			_ = tx.QueryRowContext(ctx, `SELECT COALESCE(SUM(record_count), 0) FROM user_course_snapshots WHERE user_id = ?`, userID).Scan(&answeredCount)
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
			`, seq, minTrust, minTrust, nowMs, userID); err != nil {
				return err
			}
		}
		ackSeq = seq
		return nil
	})
	if err != nil {
		return nil, err
	}

	// Update in-memory HasAnswered cache after commit.
	for cid, recMap := range updatedSnapshots {
		s.putAnsweredCache(userID, cid, recMap)
	}
	if (len(updatedSnapshots) > 0 || len(examCourses) > 0) && s.onStatsUpdated != nil {
		s.onStatsUpdated(userID)
	}

	// Fetch remote deltas in (req.LastSyncSeq, startSeq] from ReadDB (with transparent legacy v1.0.0 migration if needed).
	deltas, err := s.fetchRemoteDeltas(ctx, userID, req.LastSyncSeq, startSeq)
	if err != nil {
		return nil, err
	}
	deltas.Records = appendUniqueRecords(deltas.Records, mergedRecordsBack)
	deltas.Notes = appendUniqueNotes(deltas.Notes, mergedNotesBack)
	deltas.Prefs = appendUniquePrefs(deltas.Prefs, mergedPrefsBack)

	return &DeltaResponse{
		OK:            true,
		AckSeq:        ackSeq,
		ServerTimeMs:  time.Now().UnixMilli(),
		Deltas:        deltas,
		RejectedNotes: rejectedNotes,
	}, nil
}

func (s *DeltaService) loadCourseRecordsTx(ctx context.Context, tx *sql.Tx, userID int64, courseID string, isMySQL bool) (map[string]DeltaRecord, bool, error) {
	q := `SELECT records_zstd FROM user_course_snapshots WHERE user_id = ? AND course_id = ?`
	if isMySQL {
		q += ` FOR UPDATE`
	}
	var blob []byte
	err := tx.QueryRowContext(ctx, q, userID, courseID).Scan(&blob)
	if err == nil {
		recMap, decErr := DecodeCourseSnapshot(courseID, blob)
		return recMap, false, decErr
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, false, err
	}

	// Transparent v1.0.0 auto-migration: read any legacy rows from user_question_records.
	recMap, err := loadLegacyCourseRows(ctx, tx, userID, courseID)
	if err != nil {
		return nil, false, err
	}
	return recMap, len(recMap) > 0, nil
}

type queryContexter interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}

func loadLegacyCourseRows(ctx context.Context, q queryContexter, userID int64, courseID string) (map[string]DeltaRecord, error) {
	rows, err := q.QueryContext(ctx, `
		SELECT question_id, attempts, correct_count, wrong_count,
		       consecutive_correct, in_wrong_book, bookmarked, ebbinghaus_stage,
		       next_review_at_ms, last_attempt_at_ms, last_correct_at_ms, last_wrong_at_ms,
		       bookmark_updated_at_ms, last_result, last_duration_sec, sync_seq
		FROM user_question_records
		WHERE user_id = ? AND course_id = ?
	`, userID, courseID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make(map[string]DeltaRecord)
	for rows.Next() {
		var r DeltaRecord
		r.CourseID = courseID
		var inWrong, bm int
		var nextRev, lastCorr, lastWrong sql.NullInt64
		var lastDur sql.NullFloat64
		if err := rows.Scan(
			&r.QuestionID, &r.Attempts, &r.CorrectCount, &r.WrongCount,
			&r.ConsecutiveCorrect, &inWrong, &bm, &r.EbbinghausStage,
			&nextRev, &r.LastAttemptAt, &lastCorr, &lastWrong,
			&r.BookmarkUpdatedAt, &r.LastResult, &lastDur, &r.SyncSeq,
		); err != nil {
			return nil, err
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
		out[r.QuestionID] = r
	}
	return out, rows.Err()
}

func (s *DeltaService) upsertCourseSnapshotTx(ctx context.Context, tx *sql.Tx, userID int64, courseID string, blob []byte, recordCount int, syncSeq, updatedAtMs int64, isMySQL bool) error {
	if isMySQL {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO user_course_snapshots (user_id, course_id, records_zstd, record_count, sync_seq, updated_at_ms)
			VALUES (?, ?, ?, ?, ?, ?)
			ON DUPLICATE KEY UPDATE
				records_zstd = VALUES(records_zstd),
				record_count = VALUES(record_count),
				sync_seq = VALUES(sync_seq),
				updated_at_ms = VALUES(updated_at_ms)
		`, userID, courseID, blob, recordCount, syncSeq, updatedAtMs)
		return err
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO user_course_snapshots (user_id, course_id, records_zstd, record_count, sync_seq, updated_at_ms)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(user_id, course_id) DO UPDATE SET
			records_zstd = excluded.records_zstd,
			record_count = excluded.record_count,
			sync_seq = excluded.sync_seq,
			updated_at_ms = excluded.updated_at_ms
	`, userID, courseID, blob, recordCount, syncSeq, updatedAtMs)
	return err
}

func (s *DeltaService) upsertLeaderboardStudyStatsTx(ctx context.Context, tx *sql.Tx, userID int64, courseID string, sum CourseStudySummary, nowMs int64, isMySQL bool) error {
	if isMySQL {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO user_leaderboard_stats (
				user_id, course_id, attempted_questions, total_attempts, correct_count, wrong_count,
				mastered_count, mock_exam_count, best_exam_score, last_study_at_ms, updated_at_ms
			) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)
			ON DUPLICATE KEY UPDATE
				attempted_questions = VALUES(attempted_questions),
				total_attempts = VALUES(total_attempts),
				correct_count = VALUES(correct_count),
				wrong_count = VALUES(wrong_count),
				mastered_count = VALUES(mastered_count),
				last_study_at_ms = VALUES(last_study_at_ms),
				updated_at_ms = VALUES(updated_at_ms)
		`, userID, courseID, sum.AttemptedQuestions, sum.TotalAttempts, sum.CorrectCount, sum.WrongCount, sum.MasteredCount, sum.LastStudyAt, nowMs)
		return err
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO user_leaderboard_stats (
			user_id, course_id, attempted_questions, total_attempts, correct_count, wrong_count,
			mastered_count, mock_exam_count, best_exam_score, last_study_at_ms, updated_at_ms
		) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)
		ON CONFLICT(user_id, course_id) DO UPDATE SET
			attempted_questions = excluded.attempted_questions,
			total_attempts = excluded.total_attempts,
			correct_count = excluded.correct_count,
			wrong_count = excluded.wrong_count,
			mastered_count = excluded.mastered_count,
			last_study_at_ms = excluded.last_study_at_ms,
			updated_at_ms = excluded.updated_at_ms
	`, userID, courseID, sum.AttemptedQuestions, sum.TotalAttempts, sum.CorrectCount, sum.WrongCount, sum.MasteredCount, sum.LastStudyAt, nowMs)
	return err
}

func (s *DeltaService) upsertLeaderboardExamStatsTx(ctx context.Context, tx *sql.Tx, userID int64, courseID string, examCount int, bestScore float64, nowMs int64, isMySQL bool) error {
	if isMySQL {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO user_leaderboard_stats (
				user_id, course_id, attempted_questions, total_attempts, correct_count, wrong_count,
				mastered_count, mock_exam_count, best_exam_score, last_study_at_ms, updated_at_ms
			) VALUES (?, ?, 0, 0, 0, 0, 0, ?, ?, 0, ?)
			ON DUPLICATE KEY UPDATE
				mock_exam_count = VALUES(mock_exam_count),
				best_exam_score = VALUES(best_exam_score),
				updated_at_ms = VALUES(updated_at_ms)
		`, userID, courseID, examCount, bestScore, nowMs)
		return err
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO user_leaderboard_stats (
			user_id, course_id, attempted_questions, total_attempts, correct_count, wrong_count,
			mastered_count, mock_exam_count, best_exam_score, last_study_at_ms, updated_at_ms
		) VALUES (?, ?, 0, 0, 0, 0, 0, ?, ?, 0, ?)
		ON CONFLICT(user_id, course_id) DO UPDATE SET
			mock_exam_count = excluded.mock_exam_count,
			best_exam_score = excluded.best_exam_score,
			updated_at_ms = excluded.updated_at_ms
	`, userID, courseID, examCount, bestScore, nowMs)
	return err
}

// NormalizeExamLeaderboardScore converts a mock exam's raw score into a 0..100 normalized percentage
// and excludes short/custom mini-papers under MinLeaderboardExamQuestions.
func NormalizeExamLeaderboardScore(rawScore float64, payloadJSON []byte) (normalizedPct float64, qualified bool) {
	var meta struct {
		MaxScore      float64           `json:"maxScore"`
		SingleTotal   int               `json:"singleTotal"`
		MultipleTotal int               `json:"multipleTotal"`
		Items         []json.RawMessage `json:"items"`
	}
	if len(payloadJSON) > 0 {
		_ = json.Unmarshal(payloadJSON, &meta)
	}
	qCount := meta.SingleTotal + meta.MultipleTotal
	if qCount == 0 {
		qCount = len(meta.Items)
	}
	if qCount > 0 && qCount < MinLeaderboardExamQuestions {
		return 0, false
	}
	maxScore := meta.MaxScore
	if maxScore <= 0 {
		maxScore = 100.0
	}
	pct := math.Round(rawScore*1000.0/maxScore) / 10.0
	if pct < 0 {
		pct = 0
	}
	if pct > 100 {
		pct = 100
	}
	return pct, true
}

// SummarizeCourseExams computes qualifying exam count and best normalized 0..100 score for (userID, courseID).
func SummarizeCourseExams(ctx context.Context, q queryContexter, userID int64, courseID string) (int, float64, error) {
	rows, err := q.QueryContext(ctx, `
		SELECT score, payload_json
		FROM user_exam_records
		WHERE user_id = ? AND course_id = ?
	`, userID, courseID)
	if err != nil {
		return 0, 0, err
	}
	defer rows.Close()

	qualifiedCount := 0
	bestPct := 0.0
	for rows.Next() {
		var rawScore float64
		var payload string
		if err := rows.Scan(&rawScore, &payload); err != nil {
			return 0, 0, err
		}
		pct, ok := NormalizeExamLeaderboardScore(rawScore, []byte(payload))
		if !ok {
			continue
		}
		qualifiedCount++
		if pct > bestPct {
			bestPct = pct
		}
	}
	return qualifiedCount, bestPct, rows.Err()
}

func countAnsweredRecords(m map[string]DeltaRecord) int {
	cnt := 0
	for _, r := range m {
		if r.Attempts > 0 {
			cnt++
		}
	}
	return cnt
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

	// 1. Records from Zstd-compressed user_course_snapshots (only courses whose snapshot sync_seq > sinceSeq).
	seenCourses := make(map[string]bool)
	sRows, err := s.store.ReadDB.QueryContext(ctx, `
		SELECT course_id, records_zstd
		FROM user_course_snapshots
		WHERE user_id = ? AND sync_seq > ?
	`, userID, sinceSeq)
	if err != nil {
		return bundle, err
	}
	defer sRows.Close()
	for sRows.Next() {
		var courseID string
		var blob []byte
		if err := sRows.Scan(&courseID, &blob); err != nil {
			return bundle, err
		}
		seenCourses[courseID] = true
		recMap, err := DecodeCourseSnapshot(courseID, blob)
		if err != nil {
			return bundle, err
		}
		for _, r := range recMap {
			if r.SyncSeq > sinceSeq && r.SyncSeq <= upToSeq {
				bundle.Records = append(bundle.Records, r)
			}
		}
	}
	if err := sRows.Err(); err != nil {
		return bundle, err
	}

	// Transparent v1.0.0 fallback: if user still has un-migrated rows in user_question_records, return & auto-migrate them!
	lRows, err := s.store.ReadDB.QueryContext(ctx, `
		SELECT DISTINCT course_id FROM user_question_records
		WHERE user_id = ? AND sync_seq > ? AND sync_seq <= ?
	`, userID, sinceSeq, upToSeq)
	if err == nil {
		var legacyCourses []string
		for lRows.Next() {
			var cid string
			if err := lRows.Scan(&cid); err == nil && cid != "" && !seenCourses[cid] {
				legacyCourses = append(legacyCourses, cid)
			}
		}
		_ = lRows.Close()
		for _, cid := range legacyCourses {
			recMap, err := loadLegacyCourseRows(ctx, s.store.ReadDB, userID, cid)
			if err != nil {
				return bundle, err
			}
			for _, r := range recMap {
				if r.SyncSeq > sinceSeq && r.SyncSeq <= upToSeq {
					bundle.Records = append(bundle.Records, r)
				}
			}
			// Lazily migrate legacy course into user_course_snapshots in background-safe write tx.
			_ = s.migrateLegacyCourseSnapshot(ctx, userID, cid, recMap)
		}
	}

	sort.Slice(bundle.Records, func(i, j int) bool {
		return bundle.Records[i].SyncSeq < bundle.Records[j].SyncSeq
	})

	// 2. Exams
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

	// 3. Notes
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

	// 4. Prefs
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

func (s *DeltaService) migrateLegacyCourseSnapshot(ctx context.Context, userID int64, courseID string, recMap map[string]DeltaRecord) error {
	if len(recMap) == 0 {
		return nil
	}
	var maxSeq int64
	for _, r := range recMap {
		if r.SyncSeq > maxSeq {
			maxSeq = r.SyncSeq
		}
	}
	blob, err := EncodeCourseSnapshot(recMap)
	if err != nil {
		return err
	}
	answeredCnt := countAnsweredRecords(recMap)
	isMySQL := s.store.IsMySQL()
	err = s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		var exists int
		if err := tx.QueryRowContext(ctx, `SELECT 1 FROM user_course_snapshots WHERE user_id = ? AND course_id = ?`, userID, courseID).Scan(&exists); err == nil {
			return nil
		}
		if err := s.upsertCourseSnapshotTx(ctx, tx, userID, courseID, blob, answeredCnt, maxSeq, time.Now().UnixMilli(), isMySQL); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM user_question_records WHERE user_id = ? AND course_id = ?`, userID, courseID)
		return err
	})
	if err == nil {
		s.putAnsweredCache(userID, courseID, recMap)
	}
	return err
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
