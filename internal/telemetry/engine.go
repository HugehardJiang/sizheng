package telemetry

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sync"
	"sync/atomic"
	"time"

	"github.com/cespare/xxhash/v2"

	"sizheng/internal/assets"
	"sizheng/internal/httpx"
	"sizheng/internal/store"
)

const numShards = 64

type questionShard struct {
	mu        sync.RWMutex
	questions map[string]*QuestionState
}

type sessionShard struct {
	mu       sync.Mutex
	sessions map[string]*SessionState
}

type courseSlot struct {
	courseID   string
	catalog    map[string]*QuestionMeta
	snapshot   atomic.Pointer[assets.PrebuiltBlob]
	dirty      atomic.Bool
	publishedN atomic.Int64
}

// Engine is a 64-shard in-memory psychometric telemetry engine with lock-free
// pre-compressed snapshot publishing and 500ms group-commit SQLite persistence.
type Engine struct {
	cfg      Config
	st       *store.Store
	qShards  [numShards]questionShard
	sShards  [numShards]sessionShard
	courses  map[string]*courseSlot
	ansRL    *httpx.SlidingWindowLimiter
	voteRL   *httpx.SlidingWindowLimiter

	rejMu         sync.Mutex
	rejTotals     map[string]map[string]int64 // courseID -> reason -> total
	rejDirtyDelta map[string]map[string]int64 // courseID -> reason -> unflushed delta

	stopOnce sync.Once
	cancel   context.CancelFunc
	wg       sync.WaitGroup
}

// NewEngine initializes the 64-shard engine from a loaded course catalog and optional SQLite store.
func NewEngine(cfg Config, st *store.Store, catalog map[string]map[string]*QuestionMeta) *Engine {
	cfg = cfg.withDefaults()
	e := &Engine{
		cfg:           cfg,
		st:            st,
		courses:       make(map[string]*courseSlot, len(catalog)),
		ansRL:         httpx.NewSlidingWindowLimiter(cfg.RateLimitPerMin, time.Minute, 65536),
		voteRL:        httpx.NewSlidingWindowLimiter(cfg.VoteRateLimitPerMin, time.Minute, 65536),
		rejTotals:     make(map[string]map[string]int64),
		rejDirtyDelta: make(map[string]map[string]int64),
	}
	for i := 0; i < numShards; i++ {
		e.qShards[i].questions = make(map[string]*QuestionState)
		e.sShards[i].sessions = make(map[string]*SessionState)
	}
	for courseID, qmap := range catalog {
		slot := &courseSlot{
			courseID: courseID,
			catalog:  qmap,
		}
		slot.dirty.Store(true)
		e.courses[courseID] = slot
	}
	e.ForceRebuildSnapshots()
	return e
}

// LoadFromStore hydrates persisted telemetry_question_stats and telemetry_rejection_stats
// from SQLite into the 64 in-memory shards and rebuilds snapshots immediately.
func (e *Engine) LoadFromStore(ctx context.Context) error {
	if e.st == nil {
		return nil
	}
	rows, err := e.st.ReadDB.QueryContext(ctx, `
		SELECT course_id, question_id, q_type, n_raw, n_eff, correct_eff, rt_sum_ms, rt_count, elo_b, counters_json
		FROM telemetry_question_stats
	`)
	if err != nil {
		return fmt.Errorf("telemetry: load question stats: %w", err)
	}
	defer rows.Close()

	for rows.Next() {
		var (
			courseID, qid, qType, countersRaw string
			nRaw, rtCount                     int
			nEff, correctEff, rtSumMs, eloB   float64
		)
		if err := rows.Scan(&courseID, &qid, &qType, &nRaw, &nEff, &correctEff, &rtSumMs, &rtCount, &eloB, &countersRaw); err != nil {
			return fmt.Errorf("telemetry: scan question stat: %w", err)
		}
		slot, ok := e.courses[courseID]
		if !ok {
			continue
		}
		meta, ok := slot.catalog[qid]
		if !ok {
			continue
		}
		qs := NewQuestionState(meta)
		qs.NRaw = nRaw
		qs.NEff = nEff
		qs.CorrectEff = correctEff
		qs.RTSumMs = rtSumMs
		qs.RTCount = rtCount
		qs.EloB = eloB

		if countersRaw != "" {
			var cb countersBlob
			if err := json.Unmarshal([]byte(countersRaw), &cb); err == nil {
				for k, v := range cb.OptCounts {
					qs.OptCounts[k] = v
				}
				for k, v := range cb.WrongCounts {
					qs.WrongCounts[k] = v
				}
				for k, v := range cb.MissedCounts {
					qs.MissedCounts[k] = v
				}
				qs.RTBuckets = cb.RTBuckets
				qs.ThetaCSum = cb.ThetaCSum
				qs.ThetaCN = cb.ThetaCN
				qs.ThetaWSum = cb.ThetaWSum
				qs.ThetaWN = cb.ThetaWN
				qs.GemRaw = cb.GemRaw
				qs.TrashRaw = cb.TrashRaw
				qs.GemEff = cb.GemEff
				qs.TrashEff = cb.TrashEff
			}
		}

		sh := &e.qShards[shardIndex(qid)]
		sh.mu.Lock()
		sh.questions[qid] = qs
		sh.mu.Unlock()
		slot.dirty.Store(true)
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("telemetry: iterate question stats: %w", err)
	}

	rejRows, err := e.st.ReadDB.QueryContext(ctx, `SELECT course_id, reason, count FROM telemetry_rejection_stats`)
	if err == nil {
		defer rejRows.Close()
		e.rejMu.Lock()
		for rejRows.Next() {
			var cid, reason string
			var cnt int64
			if err := rejRows.Scan(&cid, &reason, &cnt); err == nil {
				if e.rejTotals[cid] == nil {
					e.rejTotals[cid] = make(map[string]int64)
				}
				e.rejTotals[cid][reason] = cnt
			}
		}
		e.rejMu.Unlock()
	}

	e.ForceRebuildSnapshots()
	return nil
}

// Start launches the 3s snapshot publisher and 500ms SQLite group-commit flusher goroutines.
func (e *Engine) Start(parentCtx context.Context) {
	ctx, cancel := context.WithCancel(parentCtx)
	e.cancel = cancel

	e.wg.Add(2)
	go func() {
		defer e.wg.Done()
		ticker := time.NewTicker(e.cfg.SnapshotInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				e.rebuildDirtySnapshots()
			}
		}
	}()

	go func() {
		defer e.wg.Done()
		ticker := time.NewTicker(e.cfg.FlushInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				flushCtx, c := context.WithTimeout(context.Background(), 5*time.Second)
				_ = e.FlushNow(flushCtx)
				c()
			}
		}
	}()
}

// Stop halts background goroutines and performs a final SQLite group-commit flush.
func (e *Engine) Stop(ctx context.Context) error {
	var flushErr error
	e.stopOnce.Do(func() {
		if e.cancel != nil {
			e.cancel()
		}
		e.wg.Wait()
		flushErr = e.FlushNow(ctx)
	})
	return flushErr
}

// HasCourse reports whether courseID is registered in the telemetry catalog.
func (e *Engine) HasCourse(courseID string) bool {
	_, ok := e.courses[courseID]
	return ok
}

// GetSnapshot returns the current lock-free pre-compressed stats blob for courseID.
func (e *Engine) GetSnapshot(courseID string) (*assets.PrebuiltBlob, bool) {
	slot, ok := e.courses[courseID]
	if !ok {
		return nil, false
	}
	return slot.snapshot.Load(), true
}

// IngestEvents processes a batch of up to 25 answer events for a course directly
// against the 64-shard in-memory psychometric state. Returns number of events processed (accepted or rejected after validation).
func (e *Engine) IngestEvents(courseID, clientID, clientIP string, events []AnswerEvent) (accepted int) {
	slot, ok := e.courses[courseID]
	if !ok || clientID == "" {
		return 0
	}
	if len(events) > 25 {
		events = events[:25]
	}

	ipHash := e.hashToken(clientIP)
	clientHash := e.hashToken(clientID)
	sessKey := courseID + ":" + clientHash
	sShard := &e.sShards[shardIndex(sessKey)]
	nowMs := time.Now().UnixMilli()

	for _, ev := range events {
		if allowed, _, _ := e.ansRL.Allow(ipHash); !allowed {
			e.recordRejection(courseID, "rate_limited")
			continue
		}
		meta, exists := slot.catalog[ev.QuestionID]
		if !exists {
			e.recordRejection(courseID, "invalid_question")
			continue
		}

		// Lock order invariant (deadlock-free): ALWAYS session shard -> question shard.
		sShard.mu.Lock()
		sess := e.getOrCreateSessionLocked(sShard, sessKey, nowMs)
		_, alreadySeen := sess.Seen[meta.ID]

		qShard := &e.qShards[shardIndex(meta.ID)]
		qShard.mu.Lock()
		qState, ok := qShard.questions[meta.ID]
		if !ok {
			qState = NewQuestionState(meta)
			qShard.questions[meta.ID] = qState
		}

		attemptNum := 1
		if ev.AttemptNumber != nil {
			attemptNum = *ev.AttemptNumber
		}

		dec := EvaluateEventInSession(
			meta,
			ev.Selected,
			int(ev.DurationMs),
			attemptNum,
			ev.Source,
			ev.TabHidden,
			alreadySeen,
			qState,
			sess,
		)

		switch dec.Reason {
		case "non_first_attempt", "invalid_payload", "repeat_exposure":
			qShard.mu.Unlock()
			sShard.mu.Unlock()
			e.recordRejection(courseID, dec.Reason)
			continue
		}

		sess.Seen[meta.ID] = struct{}{}
		sess.AnswerOutcomes[meta.ID] = dec.IsCorrect

		if !dec.Accepted {
			qShard.mu.Unlock()
			sShard.mu.Unlock()
			e.recordRejection(courseID, dec.Reason)
			continue
		}

		ApplyAcceptedToQuestion(meta, ev.Selected, dec, qState)
		qShard.mu.Unlock()
		sShard.mu.Unlock()

		slot.dirty.Store(true)
		accepted++
	}
	return accepted
}

// IngestVotes processes a batch of up to 25 quality vote events for a course.
func (e *Engine) IngestVotes(courseID, clientID, clientIP string, votes []VoteEvent) (accepted int) {
	slot, ok := e.courses[courseID]
	if !ok || clientID == "" {
		return 0
	}
	if len(votes) > 25 {
		votes = votes[:25]
	}

	ipHash := e.hashToken(clientIP)
	clientHash := e.hashToken(clientID)
	sessKey := courseID + ":" + clientHash
	sShard := &e.sShards[shardIndex(sessKey)]
	nowMs := time.Now().UnixMilli()

	for _, ev := range votes {
		if allowed, _, _ := e.voteRL.Allow(ipHash); !allowed {
			e.recordRejection(courseID, "vote_rate_limited")
			continue
		}
		meta, exists := slot.catalog[ev.QuestionID]
		if !exists {
			e.recordRejection(courseID, "vote_invalid_payload")
			continue
		}

		hasDuration := ev.DurationMs != nil
		durMs := 0
		if hasDuration {
			durMs = int(*ev.DurationMs)
		}

		// Lock order invariant: ALWAYS session shard -> question shard.
		sShard.mu.Lock()
		sess := e.getOrCreateSessionLocked(sShard, sessKey, nowMs)
		_, alreadySeen := sess.Seen[meta.ID]
		answeredCorrect, hasOutcome := sess.AnswerOutcomes[meta.ID]
		prevRec, hadVote := sess.Votes[meta.ID]
		prevVote := "none"
		prevWeight := 0.0
		if hadVote {
			prevVote = prevRec.Vote
			prevWeight = prevRec.Weight
		}

		dec := EvaluateVoteInSession(
			meta,
			ev.Vote,
			alreadySeen,
			hasOutcome,
			answeredCorrect,
			hasDuration,
			durMs,
			prevVote,
			sess,
		)
		if !dec.Accepted {
			sShard.mu.Unlock()
			e.recordRejection(courseID, dec.Reason)
			continue
		}

		qShard := &e.qShards[shardIndex(meta.ID)]
		qShard.mu.Lock()
		qState, ok := qShard.questions[meta.ID]
		if !ok {
			qState = NewQuestionState(meta)
			qShard.questions[meta.ID] = qState
		}
		ApplyVoteToQuestion(qState, prevVote, prevWeight, dec.NextVote, dec.NextWeight)
		qShard.mu.Unlock()

		if dec.NextVote == "none" {
			delete(sess.Votes, meta.ID)
		} else {
			sess.Votes[meta.ID] = voteRecord{Vote: dec.NextVote, Weight: dec.NextWeight}
		}
		sShard.mu.Unlock()

		slot.dirty.Store(true)
		accepted++
	}
	return accepted
}

// ForceRebuildSnapshots synchronously rebuilds pre-compressed stats blobs for all courses.
func (e *Engine) ForceRebuildSnapshots() {
	for _, slot := range e.courses {
		e.rebuildCourseSnapshot(slot)
	}
}

func (e *Engine) rebuildDirtySnapshots() {
	for _, slot := range e.courses {
		if slot.dirty.Swap(false) {
			e.rebuildCourseSnapshot(slot)
		}
	}
}

func (e *Engine) rebuildCourseSnapshot(slot *courseSlot) {
	slot.dirty.Store(false)
	stats := make(map[string]*QuestionStat)
	readyCount := 0
	gemCount := 0
	lowCount := 0

	for i := 0; i < numShards; i++ {
		sh := &e.qShards[i]
		sh.mu.RLock()
		for qid, qs := range sh.questions {
			if qs.CourseID != slot.courseID {
				continue
			}
			meta, ok := slot.catalog[qid]
			if !ok {
				continue
			}
			pub := BuildPublicQuestionStat(meta, qs, e.cfg.MinSamples, e.cfg.ValueMinAnswers, e.cfg.ValueMinVotes)
			if pub == nil {
				continue
			}
			stats[qid] = pub
			if pub.ValueTier != "" {
				readyCount++
				switch pub.ValueTier {
				case "gem":
					gemCount++
				case "low":
					lowCount++
				}
			}
		}
		sh.mu.RUnlock()
	}

	payload := StatsPayload{
		Enabled:     true,
		GeneratedAt: time.Now().Unix(),
		MinSamples:  e.cfg.MinSamples,
		ValueModel: ValueModelMeta{
			MinAnswers:        e.cfg.ValueMinAnswers,
			MinVotes:          e.cfg.ValueMinVotes,
			ReadyQuestions:    readyCount,
			GemQuestions:      gemCount,
			LowValueQuestions: lowCount,
		},
		Questions: stats,
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return
	}
	blob := assets.BuildPrebuiltBlob(
		raw,
		"application/json; charset=utf-8",
		"public, max-age=15, must-revalidate",
		assets.DynamicCompression,
	)
	slot.snapshot.Store(blob)
	slot.publishedN.Store(int64(len(stats)))
}

// FlushNow drains all dirty question states across the 64 shards and commits them
// along with rejection deltas in a single SQLite BEGIN IMMEDIATE group-commit transaction.
func (e *Engine) FlushNow(ctx context.Context) error {
	if e.st == nil {
		return nil
	}

	var dirtyStates []*QuestionState
	for i := 0; i < numShards; i++ {
		sh := &e.qShards[i]
		sh.mu.Lock()
		for _, qs := range sh.questions {
			if qs.dirty {
				dirtyStates = append(dirtyStates, qs.clone())
				qs.dirty = false
			}
		}
		sh.mu.Unlock()
	}

	e.rejMu.Lock()
	var rejDeltas map[string]map[string]int64
	if len(e.rejDirtyDelta) > 0 {
		rejDeltas = e.rejDirtyDelta
		e.rejDirtyDelta = make(map[string]map[string]int64)
	}
	e.rejMu.Unlock()

	if len(dirtyStates) == 0 && len(rejDeltas) == 0 {
		return nil
	}

	nowMs := time.Now().UnixMilli()
	isMySQL := e.st.IsMySQL()
	err := e.st.WithWriteTx(ctx, func(tx *sql.Tx) error {
		if len(dirtyStates) > 0 {
			stmt, err := tx.PrepareContext(ctx, questionStatsUpsertSQL(isMySQL))
			if err != nil {
				return err
			}
			defer stmt.Close()

			for _, qs := range dirtyStates {
				cb := countersBlob{
					OptCounts:    qs.OptCounts,
					WrongCounts:  qs.WrongCounts,
					MissedCounts: qs.MissedCounts,
					RTBuckets:    qs.RTBuckets,
					ThetaCSum:    roundTo(qs.ThetaCSum, 4),
					ThetaCN:      roundTo(qs.ThetaCN, 4),
					ThetaWSum:    roundTo(qs.ThetaWSum, 4),
					ThetaWN:      roundTo(qs.ThetaWN, 4),
					GemRaw:       qs.GemRaw,
					TrashRaw:     qs.TrashRaw,
					GemEff:       roundTo(qs.GemEff, 4),
					TrashEff:     roundTo(qs.TrashEff, 4),
				}
				cJSON, err := json.Marshal(cb)
				if err != nil {
					return err
				}
				if _, err := stmt.ExecContext(ctx,
					qs.CourseID, qs.QuestionID, qs.QType,
					qs.NRaw, qs.NEff, qs.CorrectEff,
					qs.RTSumMs, qs.RTCount, qs.EloB,
					string(cJSON), nowMs,
				); err != nil {
					return err
				}
			}
		}

		if len(rejDeltas) > 0 {
			rStmt, err := tx.PrepareContext(ctx, rejectionStatsUpsertSQL(isMySQL))
			if err != nil {
				return err
			}
			defer rStmt.Close()

			for cid, reasons := range rejDeltas {
				for reason, delta := range reasons {
					if delta <= 0 {
						continue
					}
					if _, err := rStmt.ExecContext(ctx, cid, reason, delta, nowMs); err != nil {
						return err
					}
				}
			}
		}
		return nil
	})
	if err != nil {
		// Re-mark failed items dirty so the next tick retries without data loss.
		for _, qs := range dirtyStates {
			sh := &e.qShards[shardIndex(qs.QuestionID)]
			sh.mu.Lock()
			if cur, ok := sh.questions[qs.QuestionID]; ok {
				cur.dirty = true
			}
			sh.mu.Unlock()
		}
		if len(rejDeltas) > 0 {
			e.rejMu.Lock()
			for cid, reasons := range rejDeltas {
				if e.rejDirtyDelta[cid] == nil {
					e.rejDirtyDelta[cid] = make(map[string]int64)
				}
				for reason, delta := range reasons {
					e.rejDirtyDelta[cid][reason] += delta
				}
			}
			e.rejMu.Unlock()
		}
		return fmt.Errorf("telemetry: flush sqlite: %w", err)
	}
	return nil
}

// RejectionTotals returns a copy of rejection counts for courseID.
func (e *Engine) RejectionTotals(courseID string) map[string]int64 {
	e.rejMu.Lock()
	defer e.rejMu.Unlock()
	src := e.rejTotals[courseID]
	out := make(map[string]int64, len(src))
	for k, v := range src {
		out[k] = v
	}
	return out
}

// PublishedCount returns how many questions are currently published in courseID's stats snapshot.
func (e *Engine) PublishedCount(courseID string) int64 {
	slot, ok := e.courses[courseID]
	if !ok {
		return 0
	}
	return slot.publishedN.Load()
}

func (e *Engine) recordRejection(courseID, reason string) {
	e.rejMu.Lock()
	if e.rejTotals[courseID] == nil {
		e.rejTotals[courseID] = make(map[string]int64)
	}
	if e.rejDirtyDelta[courseID] == nil {
		e.rejDirtyDelta[courseID] = make(map[string]int64)
	}
	e.rejTotals[courseID][reason]++
	e.rejDirtyDelta[courseID][reason]++
	e.rejMu.Unlock()
}

func (e *Engine) getOrCreateSessionLocked(sShard *sessionShard, key string, nowMs int64) *SessionState {
	if sess, ok := sShard.sessions[key]; ok {
		sess.LastSeenMs = nowMs
		return sess
	}
	// Evict stale sessions if shard exceeds cap
	if len(sShard.sessions) >= e.cfg.MaxSessionsPerShard {
		cutoff := nowMs - int64(24*time.Hour/time.Millisecond)
		for k, s := range sShard.sessions {
			if s.LastSeenMs < cutoff {
				delete(sShard.sessions, k)
			}
		}
		if len(sShard.sessions) >= e.cfg.MaxSessionsPerShard {
			excess := len(sShard.sessions) - e.cfg.MaxSessionsPerShard/2
			for k := range sShard.sessions {
				delete(sShard.sessions, k)
				excess--
				if excess <= 0 {
					break
				}
			}
		}
	}
	sess := newSessionState(nowMs)
	sShard.sessions[key] = sess
	return sess
}

func (e *Engine) hashToken(raw string) string {
	if raw == "" {
		raw = "unknown"
	}
	sum := sha256.Sum256([]byte(e.cfg.Salt + ":" + raw))
	return hex.EncodeToString(sum[:])[:24]
}

func shardIndex(key string) uint64 {
	return xxhash.Sum64String(key) & (numShards - 1)
}

func questionStatsUpsertSQL(isMySQL bool) string {
	if isMySQL {
		return `
			INSERT INTO telemetry_question_stats
				(course_id, question_id, q_type, n_raw, n_eff, correct_eff, rt_sum_ms, rt_count, elo_b, counters_json, updated_at_ms)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON DUPLICATE KEY UPDATE
				n_raw = VALUES(n_raw),
				n_eff = VALUES(n_eff),
				correct_eff = VALUES(correct_eff),
				rt_sum_ms = VALUES(rt_sum_ms),
				rt_count = VALUES(rt_count),
				elo_b = VALUES(elo_b),
				counters_json = VALUES(counters_json),
				updated_at_ms = VALUES(updated_at_ms)
		`
	}
	return `
		INSERT INTO telemetry_question_stats
			(course_id, question_id, q_type, n_raw, n_eff, correct_eff, rt_sum_ms, rt_count, elo_b, counters_json, updated_at_ms)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(course_id, question_id) DO UPDATE SET
			n_raw = excluded.n_raw,
			n_eff = excluded.n_eff,
			correct_eff = excluded.correct_eff,
			rt_sum_ms = excluded.rt_sum_ms,
			rt_count = excluded.rt_count,
			elo_b = excluded.elo_b,
			counters_json = excluded.counters_json,
			updated_at_ms = excluded.updated_at_ms
	`
}

func rejectionStatsUpsertSQL(isMySQL bool) string {
	if isMySQL {
		return `
			INSERT INTO telemetry_rejection_stats (course_id, reason, count, updated_at_ms)
			VALUES (?, ?, ?, ?)
			ON DUPLICATE KEY UPDATE
				count = count + VALUES(count),
				updated_at_ms = VALUES(updated_at_ms)
		`
	}
	return `
		INSERT INTO telemetry_rejection_stats (course_id, reason, count, updated_at_ms)
		VALUES (?, ?, ?, ?)
		ON CONFLICT(course_id, reason) DO UPDATE SET
			count = telemetry_rejection_stats.count + excluded.count,
			updated_at_ms = excluded.updated_at_ms
	`
}
