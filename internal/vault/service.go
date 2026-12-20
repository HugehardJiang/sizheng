package vault

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"sizheng/internal/cache"
	"sizheng/internal/httpx"
	"sizheng/internal/store"
)

const settingVaultHMACSecret = "vault_hmac_secret"

var (
	ErrInvalidPasscode        = errors.New("口令无效、已停用、已过期或已达到激活上限")
	ErrPasscodeDuplicate      = errors.New("该冲刺口令已存在")
	ErrPasscodeNotFound       = errors.New("冲刺口令不存在")
	ErrInvalidScope           = errors.New("口令适用范围无效")
	ErrEmptyPasscode          = errors.New("口令长度需在 4-64 位之间")
	ErrVaultKeysNotConfigured = errors.New("服务器尚未导入该科目的冲刺资料解密密钥（DEK），请管理员先在「后台 → 冲刺口令管理」导入 vault_deks.json 或在服务器命令行执行 sizheng vault import-deks")
	ErrInvalidDEKPayload      = errors.New("vault_deks.json 格式无效或未包含有效的科目密钥")
)

var validScopes = map[string]bool{
	"all":     true,
	"mayuan":  true,
	"xigai":   true,
	"shigang": true,
	"maogai":  true,
	"sixiu":   true,
}

// PasscodeDTO represents an admin-managed dynamic vault passcode (never exposing the raw secret).
type PasscodeDTO struct {
	ID          int64  `json:"id"`
	CodePreview string `json:"codePreview"`
	Scope       string `json:"scope"`
	Label       string `json:"label"`
	Enabled     bool   `json:"enabled"`
	MaxUses     int    `json:"maxUses"`
	UsedCount   int    `json:"usedCount"`
	ExpiresAt   *int64 `json:"expiresAt"`
	CreatedBy   *int64 `json:"createdBy,omitempty"`
	CreatedAt   int64  `json:"createdAt"`
}

// UnlockResult is returned to clients on successful passcode verification.
type UnlockResult struct {
	Scope           string            `json:"scope"`
	RawKeys         map[string]string `json:"rawKeys"`
	UnlockedCourses []string          `json:"unlockedCourses"`
}

// Service manages Envelope DEK storage and dynamic admin-managed vault passcodes.
type Service struct {
	store     *store.Store
	distCache *cache.Cache
	hmacKey   []byte
	unlockRL  *httpx.SlidingWindowLimiter

	mu   sync.RWMutex
	keys map[string]string // courseID -> rawKeyB64
}

// SetCache attaches an optional distributed Redis/Memory Cache for rate limits and Pub/Sub reload broadcasts.
func (s *Service) SetCache(c *cache.Cache) {
	s.distCache = c
}

// NewService initializes the Vault service, loading or creating the persistent HMAC secret and loading vault_keys.
func NewService(ctx context.Context, st *store.Store, envSecret string) (*Service, error) {
	secret := strings.TrimSpace(envSecret)
	if secret == "" {
		existing, err := st.GetSetting(ctx, settingVaultHMACSecret, "")
		if err != nil {
			return nil, err
		}
		if existing != "" {
			secret = existing
		} else {
			buf := make([]byte, 32)
			if _, err := rand.Read(buf); err != nil {
				return nil, fmt.Errorf("vault: generate secret: %w", err)
			}
			secret = hex.EncodeToString(buf)
			// Persist atomically so concurrent CLI/server calls converge on one secret (SQLite + MySQL compatible).
			if err := st.InsertSettingIfAbsent(ctx, settingVaultHMACSecret, secret); err != nil {
				return nil, err
			}
			secret, err = st.GetSetting(ctx, settingVaultHMACSecret, secret)
			if err != nil {
				return nil, err
			}
		}
	}

	svc := &Service{
		store:    st,
		hmacKey:  []byte(secret),
		unlockRL: httpx.NewSlidingWindowLimiter(10, time.Minute, 65536),
		keys:     make(map[string]string),
	}
	if err := svc.ReloadKeys(ctx); err != nil {
		return nil, err
	}
	return svc, nil
}

// KeyStatusDTO describes whether a course DEK is configured (never exposing raw_key_b64).
type KeyStatusDTO struct {
	CourseID   string `json:"courseId"`
	Configured bool   `json:"configured"`
	VaultHash  string `json:"vaultHash,omitempty"`
	UpdatedAt  int64  `json:"updatedAt,omitempty"`
}

var defaultKnownCourses = []string{"mayuan", "xigai"}

// ListKeyStatus returns DEK configuration status for known and stored courses without leaking raw keys.
func (s *Service) ListKeyStatus(ctx context.Context) ([]KeyStatusDTO, error) {
	rows, err := s.store.ReadDB.QueryContext(ctx, `
		SELECT course_id, vault_hash, updated_at_ms FROM vault_keys
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	byCourse := make(map[string]KeyStatusDTO, len(defaultKnownCourses))
	for _, cid := range defaultKnownCourses {
		byCourse[cid] = KeyStatusDTO{
			CourseID:   cid,
			Configured: false,
		}
	}
	for rows.Next() {
		var cid, vhash string
		var updatedAt int64
		if err := rows.Scan(&cid, &vhash, &updatedAt); err != nil {
			return nil, err
		}
		if cid == "" {
			continue
		}
		byCourse[cid] = KeyStatusDTO{
			CourseID:   cid,
			Configured: true,
			VaultHash:  vhash,
			UpdatedAt:  updatedAt,
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	out := make([]KeyStatusDTO, 0, len(byCourse))
	seen := make(map[string]bool, len(byCourse))
	for _, cid := range defaultKnownCourses {
		out = append(out, byCourse[cid])
		seen[cid] = true
	}
	var extras []string
	for cid := range byCourse {
		if !seen[cid] {
			extras = append(extras, cid)
		}
	}
	sort.Strings(extras)
	for _, cid := range extras {
		out = append(out, byCourse[cid])
	}
	return out, nil
}

// ImportDEKsJSON validates raw vault_deks.json bytes, upserts 64-byte base64 DEKs into vault_keys,
// reloads the in-memory cache, and broadcasts a Redis vault:reload event.
func (s *Service) ImportDEKsJSON(ctx context.Context, raw []byte) ([]string, error) {
	var doc struct {
		Keys map[string]struct {
			CourseID  string `json:"courseId"`
			RawKeyB64 string `json:"rawKeyB64"`
			VaultHash string `json:"vaultHash"`
		} `json:"keys"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, ErrInvalidDEKPayload
	}
	if len(doc.Keys) == 0 {
		return nil, ErrInvalidDEKPayload
	}

	type validatedEntry struct {
		courseID  string
		rawKeyB64 string
		vaultHash string
	}
	entries := make([]validatedEntry, 0, len(doc.Keys))
	for cid, entry := range doc.Keys {
		courseID := strings.TrimSpace(entry.CourseID)
		if courseID == "" {
			courseID = strings.TrimSpace(cid)
		}
		keyB64 := strings.TrimSpace(entry.RawKeyB64)
		if courseID == "" || keyB64 == "" {
			return nil, ErrInvalidDEKPayload
		}
		decoded, err := base64.StdEncoding.DecodeString(keyB64)
		if err != nil || len(decoded) != 64 {
			return nil, ErrInvalidDEKPayload
		}
		entries = append(entries, validatedEntry{
			courseID:  courseID,
			rawKeyB64: keyB64,
			vaultHash: strings.TrimSpace(entry.VaultHash),
		})
	}
	if len(entries) == 0 {
		return nil, ErrInvalidDEKPayload
	}

	nowMs := time.Now().UnixMilli()
	upsertSQL := `
		INSERT INTO vault_keys (course_id, raw_key_b64, vault_hash, updated_at_ms)
		VALUES (?, ?, ?, ?)
		ON CONFLICT(course_id) DO UPDATE SET
			raw_key_b64 = excluded.raw_key_b64,
			vault_hash = excluded.vault_hash,
			updated_at_ms = excluded.updated_at_ms
	`
	if s.store.IsMySQL() {
		upsertSQL = `
			INSERT INTO vault_keys (course_id, raw_key_b64, vault_hash, updated_at_ms)
			VALUES (?, ?, ?, ?)
			ON DUPLICATE KEY UPDATE
				raw_key_b64 = VALUES(raw_key_b64),
				vault_hash = VALUES(vault_hash),
				updated_at_ms = VALUES(updated_at_ms)
		`
	}
	err := s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		for _, entry := range entries {
			if _, err := tx.ExecContext(ctx, upsertSQL, entry.courseID, entry.rawKeyB64, entry.vaultHash, nowMs); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if err := s.ReloadKeys(ctx); err != nil {
		return nil, err
	}
	if s.distCache != nil {
		_ = s.distCache.PublishEvent(ctx, "vault:reload")
	}

	imported := make([]string, 0, len(entries))
	for _, entry := range entries {
		imported = append(imported, entry.courseID)
	}
	sort.Strings(imported)
	return imported, nil
}

// ImportDEKsFile reads a vault_deks.json file from disk and imports its validated DEKs.
func (s *Service) ImportDEKsFile(ctx context.Context, path string) ([]string, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return s.ImportDEKsJSON(ctx, raw)
}

// SyncDEKsFromFile reads data/built/vault_deks.json (emitted by sizheng-pack) and upserts into vault_keys.
// Missing files are ignored silently for zero-secret startup.
func (s *Service) SyncDEKsFromFile(ctx context.Context, path string) error {
	raw, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	_, err = s.ImportDEKsJSON(ctx, raw)
	return err
}

// UpsertKey inserts or updates a single course DEK (useful for tests & CLI).
func (s *Service) UpsertKey(ctx context.Context, courseID, rawKeyB64, vaultHash string) error {
	nowMs := time.Now().UnixMilli()
	upsertSQL := `
		INSERT INTO vault_keys (course_id, raw_key_b64, vault_hash, updated_at_ms)
		VALUES (?, ?, ?, ?)
		ON CONFLICT(course_id) DO UPDATE SET
			raw_key_b64 = excluded.raw_key_b64,
			vault_hash = excluded.vault_hash,
			updated_at_ms = excluded.updated_at_ms
	`
	if s.store.IsMySQL() {
		upsertSQL = `
			INSERT INTO vault_keys (course_id, raw_key_b64, vault_hash, updated_at_ms)
			VALUES (?, ?, ?, ?)
			ON DUPLICATE KEY UPDATE
				raw_key_b64 = VALUES(raw_key_b64),
				vault_hash = VALUES(vault_hash),
				updated_at_ms = VALUES(updated_at_ms)
		`
	}
	err := s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, upsertSQL, courseID, rawKeyB64, vaultHash, nowMs)
		return err
	})
	if err != nil {
		return err
	}
	if err := s.ReloadKeys(ctx); err != nil {
		return err
	}
	if s.distCache != nil {
		_ = s.distCache.PublishEvent(ctx, "vault:reload")
	}
	return nil
}

// ReloadKeys refreshes the in-memory DEK cache from vault_keys.
func (s *Service) ReloadKeys(ctx context.Context) error {
	rows, err := s.store.ReadDB.QueryContext(ctx, `SELECT course_id, raw_key_b64 FROM vault_keys`)
	if err != nil {
		return err
	}
	defer rows.Close()

	next := make(map[string]string)
	for rows.Next() {
		var cid, key string
		if err := rows.Scan(&cid, &key); err != nil {
			return err
		}
		next[cid] = key
	}
	if err := rows.Err(); err != nil {
		return err
	}
	s.mu.Lock()
	s.keys = next
	s.mu.Unlock()
	return nil
}

func (s *Service) hashPasscode(code string) string {
	norm := strings.TrimSpace(code)
	mac := hmac.New(sha256.New, s.hmacKey)
	mac.Write([]byte(norm))
	return hex.EncodeToString(mac.Sum(nil))
}

func maskPasscode(code string) string {
	runes := []rune(strings.TrimSpace(code))
	n := len(runes)
	if n <= 4 {
		return "****"
	}
	if n <= 6 {
		return string(runes[:2]) + "***" + string(runes[n-1:])
	}
	return string(runes[:2]) + "****" + string(runes[n-2:])
}

// Unlock verifies passcode, atomically increments used_count, records user_vault_unlocks if userID > 0,
// and returns the DEK rawKeys for the passcode's scope.
func (s *Service) Unlock(ctx context.Context, passcode, requestedCourse string, userID int64) (*UnlockResult, error) {
	passcode = strings.TrimSpace(passcode)
	if len(passcode) < 4 || len(passcode) > 64 {
		return nil, ErrInvalidPasscode
	}
	codeHash := s.hashPasscode(passcode)
	nowMs := time.Now().UnixMilli()

	var pid int64
	var scope string

	err := s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		var enabled, maxUses, usedCount int
		var expiresAt sql.NullInt64
		err := tx.QueryRowContext(ctx, `
			SELECT id, scope, enabled, max_uses, used_count, expires_at_ms
			FROM vault_passcodes
			WHERE code_hash = ?
		`, codeHash).Scan(&pid, &scope, &enabled, &maxUses, &usedCount, &expiresAt)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrInvalidPasscode
		}
		if err != nil {
			return err
		}
		if enabled == 0 {
			return ErrInvalidPasscode
		}
		if expiresAt.Valid && expiresAt.Int64 <= nowMs {
			return ErrInvalidPasscode
		}
		if maxUses > 0 && usedCount >= maxUses {
			return ErrInvalidPasscode
		}
		if requestedCourse != "" && scope != "all" && scope != requestedCourse {
			return ErrInvalidPasscode
		}

		// Guard BEFORE incrementing used_count so missing server DEKs never waste activations or emit misleading errors.
		avail := s.keysForScope(scope)
		if len(avail) == 0 || (requestedCourse != "" && avail[requestedCourse] == "") {
			return ErrVaultKeysNotConfigured
		}

		res, err := tx.ExecContext(ctx, `
			UPDATE vault_passcodes
			SET used_count = used_count + 1, updated_at_ms = ?
			WHERE id = ? AND enabled = 1 AND (max_uses = 0 OR used_count < max_uses)
			  AND (expires_at_ms IS NULL OR expires_at_ms > ?)
		`, nowMs, pid, nowMs)
		if err != nil {
			return err
		}
		if aff, _ := res.RowsAffected(); aff == 0 {
			return ErrInvalidPasscode
		}

		if userID > 0 {
			unlockUpsertSQL := `
				INSERT INTO user_vault_unlocks (user_id, course_id, passcode_id, unlocked_at_ms)
				VALUES (?, ?, ?, ?)
				ON CONFLICT(user_id, course_id) DO UPDATE SET
					passcode_id = excluded.passcode_id,
					unlocked_at_ms = excluded.unlocked_at_ms
			`
			if s.store.IsMySQL() {
				unlockUpsertSQL = `
					INSERT INTO user_vault_unlocks (user_id, course_id, passcode_id, unlocked_at_ms)
					VALUES (?, ?, ?, ?)
					ON DUPLICATE KEY UPDATE
						passcode_id = VALUES(passcode_id),
						unlocked_at_ms = VALUES(unlocked_at_ms)
				`
			}
			courses := s.coursesForScope(scope)
			for _, cid := range courses {
				_, err := tx.ExecContext(ctx, unlockUpsertSQL, userID, cid, pid, nowMs)
				if err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}

	rawKeys := s.keysForScope(scope)
	unlocked := make([]string, 0, len(rawKeys))
	for cid := range rawKeys {
		unlocked = append(unlocked, cid)
	}
	sort.Strings(unlocked)

	return &UnlockResult{
		Scope:           scope,
		RawKeys:         rawKeys,
		UnlockedCourses: unlocked,
	}, nil
}

// Entitlements returns all DEKs previously unlocked by userID so new devices restore access automatically.
func (s *Service) Entitlements(ctx context.Context, userID int64) (map[string]string, []string, error) {
	rows, err := s.store.ReadDB.QueryContext(ctx, `
		SELECT course_id FROM user_vault_unlocks WHERE user_id = ? ORDER BY course_id ASC
	`, userID)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()

	s.mu.RLock()
	defer s.mu.RUnlock()
	rawKeys := make(map[string]string)
	unlocked := make([]string, 0)
	for rows.Next() {
		var cid string
		if err := rows.Scan(&cid); err != nil {
			return nil, nil, err
		}
		if k, ok := s.keys[cid]; ok && k != "" {
			rawKeys[cid] = k
			unlocked = append(unlocked, cid)
		}
	}
	return rawKeys, unlocked, rows.Err()
}

func (s *Service) coursesForScope(scope string) []string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if scope == "all" {
		out := make([]string, 0, len(s.keys))
		for cid := range s.keys {
			out = append(out, cid)
		}
		sort.Strings(out)
		return out
	}
	if _, ok := s.keys[scope]; ok {
		return []string{scope}
	}
	return []string{scope}
}

func (s *Service) keysForScope(scope string) map[string]string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make(map[string]string)
	if scope == "all" {
		for cid, k := range s.keys {
			out[cid] = k
		}
		return out
	}
	if k, ok := s.keys[scope]; ok {
		out[scope] = k
	}
	return out
}

// CreatePasscode creates a new dynamic vault passcode.
func (s *Service) CreatePasscode(ctx context.Context, code, scope, label string, maxUses int, expiresAt *int64, createdBy *int64) (*PasscodeDTO, error) {
	code = strings.TrimSpace(code)
	if len(code) < 4 || len(code) > 64 {
		return nil, ErrEmptyPasscode
	}
	scope = strings.TrimSpace(strings.ToLower(scope))
	if scope == "" {
		scope = "all"
	}
	if !validScopes[scope] {
		return nil, ErrInvalidScope
	}
	if maxUses < 0 {
		maxUses = 0
	}
	label = strings.TrimSpace(label)
	if len([]rune(label)) > 120 {
		label = string([]rune(label)[:120])
	}

	codeHash := s.hashPasscode(code)
	masked := maskPasscode(code)
	nowMs := time.Now().UnixMilli()

	var expArg any
	if expiresAt != nil && *expiresAt > 0 {
		expArg = *expiresAt
	}
	var cbArg any
	if createdBy != nil && *createdBy > 0 {
		cbArg = *createdBy
	}

	var dto PasscodeDTO
	err := s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `
			INSERT INTO vault_passcodes (code_hash, code_masked, scope, label, enabled, max_uses, used_count, expires_at_ms, created_by, created_at_ms, updated_at_ms)
			VALUES (?, ?, ?, ?, 1, ?, 0, ?, ?, ?, ?)
		`, codeHash, masked, scope, label, maxUses, expArg, cbArg, nowMs, nowMs)
		if err != nil {
			if store.IsUniqueViolation(err) {
				return ErrPasscodeDuplicate
			}
			return err
		}
		id, err := res.LastInsertId()
		if err != nil {
			return err
		}
		dto = PasscodeDTO{
			ID:          id,
			CodePreview: masked,
			Scope:       scope,
			Label:       label,
			Enabled:     true,
			MaxUses:     maxUses,
			UsedCount:   0,
			ExpiresAt:   expiresAt,
			CreatedBy:   createdBy,
			CreatedAt:   nowMs,
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &dto, nil
}

// ListPasscodes returns all passcodes ordered newest first.
func (s *Service) ListPasscodes(ctx context.Context) ([]PasscodeDTO, error) {
	rows, err := s.store.ReadDB.QueryContext(ctx, `
		SELECT id, code_masked, scope, label, enabled, max_uses, used_count, expires_at_ms, created_by, created_at_ms
		FROM vault_passcodes
		ORDER BY id DESC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]PasscodeDTO, 0)
	for rows.Next() {
		var p PasscodeDTO
		var enabledInt int
		var expAt, createdBy sql.NullInt64
		if err := rows.Scan(&p.ID, &p.CodePreview, &p.Scope, &p.Label, &enabledInt, &p.MaxUses, &p.UsedCount, &expAt, &createdBy, &p.CreatedAt); err != nil {
			return nil, err
		}
		p.Enabled = enabledInt != 0
		if expAt.Valid {
			v := expAt.Int64
			p.ExpiresAt = &v
		}
		if createdBy.Valid {
			v := createdBy.Int64
			p.CreatedBy = &v
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// UpdatePasscode updates mutable metadata/enabled/limits of a passcode.
func (s *Service) UpdatePasscode(ctx context.Context, id int64, enabled *bool, label *string, maxUses *int, expiresAt **int64) (*PasscodeDTO, error) {
	var cur PasscodeDTO
	var enabledInt int
	var expAt, createdBy sql.NullInt64
	err := s.store.ReadDB.QueryRowContext(ctx, `
		SELECT id, code_masked, scope, label, enabled, max_uses, used_count, expires_at_ms, created_by, created_at_ms
		FROM vault_passcodes WHERE id = ?
	`, id).Scan(&cur.ID, &cur.CodePreview, &cur.Scope, &cur.Label, &enabledInt, &cur.MaxUses, &cur.UsedCount, &expAt, &createdBy, &cur.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrPasscodeNotFound
	}
	if err != nil {
		return nil, err
	}
	cur.Enabled = enabledInt != 0
	if expAt.Valid {
		v := expAt.Int64
		cur.ExpiresAt = &v
	}
	if createdBy.Valid {
		v := createdBy.Int64
		cur.CreatedBy = &v
	}

	if enabled != nil {
		cur.Enabled = *enabled
	}
	if label != nil {
		cur.Label = strings.TrimSpace(*label)
	}
	if maxUses != nil && *maxUses >= 0 {
		cur.MaxUses = *maxUses
	}
	if expiresAt != nil {
		cur.ExpiresAt = *expiresAt
	}

	eInt := 0
	if cur.Enabled {
		eInt = 1
	}
	var expArg any
	if cur.ExpiresAt != nil && *cur.ExpiresAt > 0 {
		expArg = *cur.ExpiresAt
	}
	err = s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			UPDATE vault_passcodes
			SET enabled = ?, label = ?, max_uses = ?, expires_at_ms = ?, updated_at_ms = ?
			WHERE id = ?
		`, eInt, cur.Label, cur.MaxUses, expArg, time.Now().UnixMilli(), id)
		return err
	})
	if err != nil {
		return nil, err
	}
	return &cur, nil
}

// RevokePasscode disables a passcode immediately (used by CLI `sizheng vault revoke <id>`).
func (s *Service) RevokePasscode(ctx context.Context, id int64) error {
	f := false
	_, err := s.UpdatePasscode(ctx, id, &f, nil, nil, nil)
	return err
}

// DeletePasscode permanently removes a passcode row.
func (s *Service) DeletePasscode(ctx context.Context, id int64) error {
	res, err := s.store.WriteDB.ExecContext(ctx, `DELETE FROM vault_passcodes WHERE id = ?`, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrPasscodeNotFound
	}
	return nil
}
