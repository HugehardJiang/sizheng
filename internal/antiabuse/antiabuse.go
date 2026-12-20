package antiabuse

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"sizheng/internal/cache"
	"sizheng/internal/store"
)

const (
	dupWindow     = 10 * time.Minute
	maxDupEntries = 32768
	raidThreshold = 4
	maxVoteHist   = 15
)

// UserMeta holds persistent community governance state for a single user.
type UserMeta struct {
	UserID           int64
	PledgeAcceptedAt int64
	AbuseStrikes     int
	CooldownUntil    int64
	VoteHistory      string
	UpdatedAt        int64
}

type dupEntry struct {
	users     map[int64]int64 // userID -> expiry UnixMs
	expiresAt int64
}

// Guard provides shared anti-abuse algorithms for comments, comment reports,
// errata reports, and errata votes across both SQLite and MySQL deployments.
type Guard struct {
	store     *store.Store
	distCache *cache.Cache

	mu      sync.Mutex
	dupMap  map[string]*dupEntry
	lastSweep int64
}

// NewGuard constructs an anti-abuse Guard backed by st.
func NewGuard(st *store.Store) *Guard {
	return &Guard{
		store:  st,
		dupMap: make(map[string]*dupEntry),
	}
}

// SetCache attaches an optional distributed Redis/Memory Cache.
func (g *Guard) SetCache(c *cache.Cache) {
	g.distCache = c
}

// NormalizeText lowercases, converts fullwidth ASCII to halfwidth, and strips
// whitespace, control chars, zero-width chars, punctuation, and symbols.
func NormalizeText(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		if r >= 0xFF01 && r <= 0xFF5E {
			r -= 0xFEE0
		}
		if unicode.IsSpace(r) || unicode.IsControl(r) || unicode.Is(unicode.Cf, r) || unicode.IsPunct(r) || unicode.IsSymbol(r) {
			continue
		}
		b.WriteRune(unicode.ToLower(r))
	}
	return b.String()
}

// ContentHash returns a compact 16-hex-char SHA-256 fingerprint for normalized content.
func ContentHash(normalized string) string {
	sum := sha256.Sum256([]byte(normalized))
	return hex.EncodeToString(sum[:8])
}

// CheckContentQuality rejects empty, repetitive gibberish, and symbol-flood text.
func CheckContentQuality(raw string) (bool, string) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return false, "内容不能为空"
	}

	norm := NormalizeText(raw)
	if norm == "" {
		return false, "内容不能为空或仅包含标点符号"
	}

	rawRunes := 0
	meaningfulRunes := 0
	for _, r := range raw {
		if unicode.IsSpace(r) || unicode.IsControl(r) || unicode.Is(unicode.Cf, r) {
			continue
		}
		rawRunes++
		if unicode.IsLetter(r) || unicode.IsDigit(r) || unicode.Is(unicode.Han, r) {
			meaningfulRunes++
		}
	}
	if rawRunes >= 10 && float64(meaningfulRunes)/float64(rawRunes) < 0.35 {
		return false, "内容包含过多无意义符号，请修改后重试"
	}

	normRunes := utf8.RuneCountInString(norm)
	if normRunes >= 12 {
		uniq := make(map[rune]struct{}, normRunes)
		for _, r := range norm {
			uniq[r] = struct{}{}
		}
		if float64(len(uniq))/float64(normRunes) < 0.20 {
			return false, "内容重复度过高，请填写有意义的讨论或纠错说明"
		}
	}

	return true, ""
}

// CheckDuplicateOrRaid detects same-user duplicate posts and cross-user copy-paste raids
// within a rolling 10-minute window.
func (g *Guard) CheckDuplicateOrRaid(ctx context.Context, scope string, userID int64, normalized string) (isDup bool, isRaid bool) {
	if normalized == "" {
		return false, false
	}
	hash := ContentHash(normalized)

	// Short texts like "选A" or "谢谢" can legitimately repeat across users; only raid-check >= 6 runes.
	checkRaid := utf8.RuneCountInString(normalized) >= 6

	if g.distCache != nil && g.distCache.Enabled() {
		userKey := fmt.Sprintf("dup:%s:%d:%s", scope, userID, hash)
		if allowed, _ := g.distCache.AllowRateLimit(ctx, "aa_dup", userKey, 1, dupWindow); !allowed {
			return true, false
		}
		if checkRaid {
			raidKey := fmt.Sprintf("raid:%s:%s", scope, hash)
			if allowed, _ := g.distCache.AllowRateLimit(ctx, "aa_raid", raidKey, raidThreshold-1, dupWindow); !allowed {
				return false, true
			}
		}
		return false, false
	}

	nowMs := time.Now().UnixMilli()
	expMs := nowMs + dupWindow.Milliseconds()
	mapKey := scope + ":" + hash

	g.mu.Lock()
	defer g.mu.Unlock()

	if nowMs-g.lastSweep > 60_000 || len(g.dupMap) >= maxDupEntries {
		g.sweepExpiredLocked(nowMs)
		g.lastSweep = nowMs
	}

	entry, ok := g.dupMap[mapKey]
	if !ok || entry.expiresAt <= nowMs {
		if len(g.dupMap) >= maxDupEntries {
			// Bounded memory: evict one arbitrary entry if still full after sweep.
			for k := range g.dupMap {
				delete(g.dupMap, k)
				break
			}
		}
		g.dupMap[mapKey] = &dupEntry{
			users:     map[int64]int64{userID: expMs},
			expiresAt: expMs,
		}
		return false, false
	}

	// Clean expired users inside this entry.
	for uid, uExp := range entry.users {
		if uExp <= nowMs {
			delete(entry.users, uid)
		}
	}

	if _, seen := entry.users[userID]; seen {
		return true, false
	}
	entry.users[userID] = expMs
	if expMs > entry.expiresAt {
		entry.expiresAt = expMs
	}
	if checkRaid && len(entry.users) >= raidThreshold {
		return false, true
	}
	return false, false
}

func (g *Guard) sweepExpiredLocked(nowMs int64) {
	for k, e := range g.dupMap {
		if e.expiresAt <= nowMs {
			delete(g.dupMap, k)
		}
	}
}

// GetUserMeta loads user_community_meta (returning zero-valued defaults if absent).
func (g *Guard) GetUserMeta(ctx context.Context, userID int64) (UserMeta, error) {
	meta := UserMeta{UserID: userID}
	if g == nil || g.store == nil || userID <= 0 {
		return meta, nil
	}
	err := g.store.ReadDB.QueryRowContext(ctx, `
		SELECT pledge_accepted_at_ms, abuse_strikes, cooldown_until_ms, vote_history, updated_at_ms
		FROM user_community_meta
		WHERE user_id = ?
	`, userID).Scan(&meta.PledgeAcceptedAt, &meta.AbuseStrikes, &meta.CooldownUntil, &meta.VoteHistory, &meta.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return meta, nil
	}
	return meta, err
}

// AcceptPledge marks the user as having accepted the community discussion pledge.
func (g *Guard) AcceptPledge(ctx context.Context, userID int64) (int64, error) {
	nowMs := time.Now().UnixMilli()
	var q string
	if g.store.IsMySQL() {
		q = `INSERT INTO user_community_meta (user_id, pledge_accepted_at_ms, abuse_strikes, cooldown_until_ms, vote_history, updated_at_ms)
			VALUES (?, ?, 0, 0, '', ?)
			ON DUPLICATE KEY UPDATE
				pledge_accepted_at_ms = CASE WHEN pledge_accepted_at_ms = 0 THEN VALUES(pledge_accepted_at_ms) ELSE pledge_accepted_at_ms END,
				updated_at_ms = VALUES(updated_at_ms)`
	} else {
		q = `INSERT INTO user_community_meta (user_id, pledge_accepted_at_ms, abuse_strikes, cooldown_until_ms, vote_history, updated_at_ms)
			VALUES (?, ?, 0, 0, '', ?)
			ON CONFLICT(user_id) DO UPDATE SET
				pledge_accepted_at_ms = CASE WHEN user_community_meta.pledge_accepted_at_ms = 0 THEN excluded.pledge_accepted_at_ms ELSE user_community_meta.pledge_accepted_at_ms END,
				updated_at_ms = excluded.updated_at_ms`
	}
	if _, err := g.store.WriteDB.ExecContext(ctx, q, userID, nowMs, nowMs); err != nil {
		return 0, err
	}
	meta, err := g.GetUserMeta(ctx, userID)
	if err != nil {
		return nowMs, nil
	}
	return meta.PledgeAcceptedAt, nil
}

// CooldownForStrikes returns the progressive cooldown duration triggered by total abuse strikes.
func CooldownForStrikes(strikes int) time.Duration {
	switch {
	case strikes >= 8:
		return 6 * time.Hour
	case strikes >= 5:
		return 30 * time.Minute
	case strikes >= 3:
		return 5 * time.Minute
	default:
		return 0
	}
}

// RecordStrike increments abuse_strikes for userID and sets a progressive cooldown if triggered.
func (g *Guard) RecordStrike(ctx context.Context, userID int64, delta int) (UserMeta, error) {
	if g == nil || g.store == nil || userID <= 0 || delta <= 0 {
		return UserMeta{UserID: userID}, nil
	}
	nowMs := time.Now().UnixMilli()
	var updated UserMeta
	err := g.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		cur := UserMeta{UserID: userID}
		err := tx.QueryRowContext(ctx, `
			SELECT pledge_accepted_at_ms, abuse_strikes, cooldown_until_ms, vote_history
			FROM user_community_meta WHERE user_id = ?
		`, userID).Scan(&cur.PledgeAcceptedAt, &cur.AbuseStrikes, &cur.CooldownUntil, &cur.VoteHistory)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		cur.AbuseStrikes += delta
		if cd := CooldownForStrikes(cur.AbuseStrikes); cd > 0 {
			until := nowMs + cd.Milliseconds()
			if until > cur.CooldownUntil {
				cur.CooldownUntil = until
			}
		}
		cur.UpdatedAt = nowMs

		var q string
		if g.store.IsMySQL() {
			q = `INSERT INTO user_community_meta (user_id, pledge_accepted_at_ms, abuse_strikes, cooldown_until_ms, vote_history, updated_at_ms)
				VALUES (?, ?, ?, ?, ?, ?)
				ON DUPLICATE KEY UPDATE
					abuse_strikes = VALUES(abuse_strikes),
					cooldown_until_ms = VALUES(cooldown_until_ms),
					updated_at_ms = VALUES(updated_at_ms)`
		} else {
			q = `INSERT INTO user_community_meta (user_id, pledge_accepted_at_ms, abuse_strikes, cooldown_until_ms, vote_history, updated_at_ms)
				VALUES (?, ?, ?, ?, ?, ?)
				ON CONFLICT(user_id) DO UPDATE SET
					abuse_strikes = excluded.abuse_strikes,
					cooldown_until_ms = excluded.cooldown_until_ms,
					updated_at_ms = excluded.updated_at_ms`
		}
		if _, err := tx.ExecContext(ctx, q, cur.UserID, cur.PledgeAcceptedAt, cur.AbuseStrikes, cur.CooldownUntil, cur.VoteHistory, nowMs); err != nil {
			return err
		}
		updated = cur
		return nil
	})
	return updated, err
}

// AppendVoteHistory records a polarity marker ('A' or 'D') into the user's rolling 15-vote history.
func (g *Guard) AppendVoteHistory(ctx context.Context, userID int64, ch byte) error {
	if g == nil || g.store == nil || userID <= 0 || (ch != 'A' && ch != 'D') {
		return nil
	}
	nowMs := time.Now().UnixMilli()
	return g.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		var hist string
		err := tx.QueryRowContext(ctx, `SELECT vote_history FROM user_community_meta WHERE user_id = ?`, userID).Scan(&hist)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		hist += string(ch)
		if len(hist) > maxVoteHist {
			hist = hist[len(hist)-maxVoteHist:]
		}
		var q string
		if g.store.IsMySQL() {
			q = `INSERT INTO user_community_meta (user_id, pledge_accepted_at_ms, abuse_strikes, cooldown_until_ms, vote_history, updated_at_ms)
				VALUES (?, 0, 0, 0, ?, ?)
				ON DUPLICATE KEY UPDATE vote_history = VALUES(vote_history), updated_at_ms = VALUES(updated_at_ms)`
		} else {
			q = `INSERT INTO user_community_meta (user_id, pledge_accepted_at_ms, abuse_strikes, cooldown_until_ms, vote_history, updated_at_ms)
				VALUES (?, 0, 0, 0, ?, ?)
				ON CONFLICT(user_id) DO UPDATE SET vote_history = excluded.vote_history, updated_at_ms = excluded.updated_at_ms`
		}
		_, err = tx.ExecContext(ctx, q, userID, hist, nowMs)
		return err
	})
}

// CheckCooldown returns whether the user is currently under an abuse cooldown.
func CheckCooldown(meta UserMeta, nowMs int64) (blocked bool, remainingSec int64) {
	if meta.CooldownUntil <= nowMs {
		return false, 0
	}
	rem := (meta.CooldownUntil - nowMs + 999) / 1000
	if rem < 1 {
		rem = 1
	}
	return true, rem
}

// CountUserAnswered estimates total answered questions across Zstd snapshots and legacy rows.
func (g *Guard) CountUserAnswered(ctx context.Context, userID int64) int {
	if g == nil || g.store == nil || userID <= 0 {
		return 0
	}
	var total int
	_ = g.store.ReadDB.QueryRowContext(ctx, `SELECT COALESCE(SUM(record_count), 0) FROM user_course_snapshots WHERE user_id = ?`, userID).Scan(&total)
	if total < 100 {
		var legacyCnt int
		_ = g.store.ReadDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM user_question_records WHERE user_id = ? AND attempts > 0`, userID).Scan(&legacyCnt)
		total += legacyCnt
	}
	return total
}

// ComputeTrustWeight scores a user's governance weight based on role, trust level,
// account age, answered volume, and accumulated abuse strikes.
func ComputeTrustWeight(role string, trustLevel int, createdAtMs int64, totalAnswered int, abuseStrikes int, nowMs int64) float64 {
	if role == "admin" {
		return 2.0
	}
	w := 0.50
	if totalAnswered >= 20 {
		w += 0.25
	}
	if totalAnswered >= 100 {
		w += 0.25
	}
	if trustLevel >= 1 {
		w += 0.20
	}
	if trustLevel >= 2 {
		w += 0.20
	}
	if createdAtMs > 0 && nowMs-createdAtMs >= int64(24*time.Hour/time.Millisecond) {
		w += 0.10
	}
	w -= 0.25 * float64(abuseStrikes)
	if w < 0.15 {
		w = 0.15
	}
	if w > 1.50 {
		w = 1.50
	}
	return math.Round(w*100) / 100
}

// ApplyIPBrigadeDiscount attenuates weight when multiple accounts from the same IP prefix
// target the same comment or errata report.
func ApplyIPBrigadeDiscount(weight float64, existingSameIP int) float64 {
	var factor float64
	switch {
	case existingSameIP <= 0:
		factor = 1.0
	case existingSameIP == 1:
		factor = 0.5
	case existingSameIP == 2:
		factor = 0.2
	default:
		factor = 0.05
	}
	out := weight * factor
	if out < 0.05 {
		out = 0.05
	}
	return math.Round(out*1000) / 1000
}

// ApplyPolarityAttenuation down-weights voters who blindly spam only one vote polarity.
func ApplyPolarityAttenuation(weight float64, recentHistory string) float64 {
	n := len(recentHistory)
	if n < 8 {
		return weight
	}
	var agree, disagree int
	for i := 0; i < n; i++ {
		switch recentHistory[i] {
		case 'A':
			agree++
		case 'D':
			disagree++
		}
	}
	total := agree + disagree
	if total < 8 {
		return weight
	}
	dominant := agree
	if disagree > dominant {
		dominant = disagree
	}
	ratio := float64(dominant) / float64(total)
	factor := 1.0
	if total >= 12 && dominant == total {
		factor = 0.10
	} else if ratio >= 0.90 {
		factor = 0.25
	}
	out := weight * factor
	if out < 0.05 {
		out = 0.05
	}
	return math.Round(out*1000) / 1000
}
