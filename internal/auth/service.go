package auth

import (
	"container/list"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"sizheng/internal/cache"
	"sizheng/internal/httpx"
	"sizheng/internal/store"
)

const (
	SessionCookieName = "sizheng_session"
	SessionTTL        = 30 * 24 * time.Hour
	MaxSessionCache   = 10000
	lastSeenThrottle  = 5 * time.Minute
)

var (
	ErrUsernameTaken    = errors.New("用户名已被占用")
	ErrEmailTaken       = errors.New("邮箱已被注册")
	ErrInvalidCreds     = errors.New("用户名或密码错误")
	ErrUserBanned       = errors.New("账号已被封禁")
	ErrUserNotFound     = errors.New("用户不存在")
	ErrSessionNotFound  = errors.New("会话不存在")
	ErrForbiddenAdminOp = errors.New("管理员账号变更仅限服务器 CLI 执行")
	ErrInvalidRole      = errors.New("角色必须是 user 或 admin")
)

// UserDTO is the public/authenticated representation of a user.
type UserDTO struct {
	ID          int64  `json:"id"`
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	Email       string `json:"email,omitempty"`
	Role        string `json:"role"`
	TrustLevel  int    `json:"trustLevel"`
	SyncSeq     int64  `json:"syncSeq"`
	Banned      bool   `json:"banned"`
	CreatedAt   int64  `json:"createdAt"`
}

// SessionDTO represents an active device session for the authenticated user.
type SessionDTO struct {
	ID         string `json:"id"`
	UserAgent  string `json:"userAgent"`
	IPPrefix   string `json:"ipPrefix"`
	Current    bool   `json:"current"`
	ExpiresAt  int64  `json:"expiresAt"`
	LastSeenAt int64  `json:"lastSeenAt"`
}

// AuthSession is attached to authenticated HTTP request contexts.
type AuthSession struct {
	User      UserDTO `json:"user"`
	TokenHash string  `json:"tokenHash"`
	ExpiresAt int64   `json:"expiresAt"`
	LastSeen  int64   `json:"lastSeen"`
}

type cachedSession struct {
	key      string
	session  AuthSession
	cachedAt time.Time
}

type sessionLRU struct {
	mu      sync.Mutex
	maxSize int
	ll      *list.List
	items   map[string]*list.Element
}

func newSessionLRU(maxSize int) *sessionLRU {
	return &sessionLRU{
		maxSize: maxSize,
		ll:      list.New(),
		items:   make(map[string]*list.Element),
	}
}

func (c *sessionLRU) Get(tokenHash string) (AuthSession, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	el, ok := c.items[tokenHash]
	if !ok {
		return AuthSession{}, false
	}
	entry := el.Value.(*cachedSession)
	if entry.session.ExpiresAt <= time.Now().UnixMilli() || time.Since(entry.cachedAt) > 2*time.Minute {
		c.ll.Remove(el)
		delete(c.items, tokenHash)
		return AuthSession{}, false
	}
	c.ll.MoveToFront(el)
	return entry.session, true
}

func (c *sessionLRU) Set(tokenHash string, sess AuthSession) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if el, ok := c.items[tokenHash]; ok {
		el.Value.(*cachedSession).session = sess
		el.Value.(*cachedSession).cachedAt = time.Now()
		c.ll.MoveToFront(el)
		return
	}
	el := c.ll.PushFront(&cachedSession{key: tokenHash, session: sess, cachedAt: time.Now()})
	c.items[tokenHash] = el
	for c.ll.Len() > c.maxSize {
		back := c.ll.Back()
		if back == nil {
			break
		}
		c.ll.Remove(back)
		delete(c.items, back.Value.(*cachedSession).key)
	}
}

func (c *sessionLRU) Delete(tokenHash string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if el, ok := c.items[tokenHash]; ok {
		c.ll.Remove(el)
		delete(c.items, tokenHash)
	}
}

func (c *sessionLRU) DeleteByUser(userID int64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for k, el := range c.items {
		if el.Value.(*cachedSession).session.User.ID == userID {
			c.ll.Remove(el)
			delete(c.items, k)
		}
	}
}

func (c *sessionLRU) Clear() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.ll.Init()
	c.items = make(map[string]*list.Element)
}

// Service manages unified user/admin authentication, Argon2id credentials, and sessions.
type Service struct {
	store     *store.Store
	ipExtract *httpx.IPExtractor
	distCache *cache.Cache
	cache     *sessionLRU
	loginRL   *httpx.SlidingWindowLimiter
	regRL     *httpx.SlidingWindowLimiter
	// fastHashForTest can be set in unit tests to reduce Argon2id cost.
	fastHashForTest bool
}

// NewService constructs an auth Service backed by Store.
func NewService(st *store.Store, ipEx *httpx.IPExtractor) *Service {
	if ipEx == nil {
		ipEx = httpx.DefaultIPExtractor()
	}
	return &Service{
		store:     st,
		ipExtract: ipEx,
		cache:     newSessionLRU(MaxSessionCache),
		loginRL:   httpx.NewSlidingWindowLimiter(15, time.Minute, 65536),
		regRL:     httpx.NewSlidingWindowLimiter(6, 10*time.Minute, 65536),
	}
}

// SetCache attaches an optional distributed Redis/Memory Cache for multi-node sessions and rate limits.
func (s *Service) SetCache(c *cache.Cache) {
	s.distCache = c
}

func (s *Service) hashPassword(ctx context.Context, pw string) (string, error) {
	if s.fastHashForTest {
		return hashPasswordWithParamsContext(ctx, pw, 8*1024, 1, 1, 32)
	}
	return HashPasswordContext(ctx, pw)
}

// InvalidateTokenCache immediately evicts a single session token from local cache.
func (s *Service) InvalidateTokenCache(tokenHash string) {
	s.cache.Delete(tokenHash)
}

// InvalidateLocalTokenCache evicts only this process's L1 cache entry for tokenHash without publishing to Redis.
func (s *Service) InvalidateLocalTokenCache(tokenHash string) {
	s.cache.Delete(tokenHash)
}

// InvalidateLocalUserCache evicts only this process's L1 session cache entries for userID without publishing to Redis.
// MUST be called by Redis Pub/Sub subscribers to prevent infinite session:revoke re-publish loops.
func (s *Service) InvalidateLocalUserCache(userID int64) {
	s.cache.DeleteByUser(userID)
}

// InvalidateUserCache immediately evicts all cached sessions for userID and broadcasts across Redis nodes.
func (s *Service) InvalidateUserCache(userID int64) {
	s.cache.DeleteByUser(userID)
	if s.useRedisSessionCache() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		s.distCache.DeleteUserSessions(ctx, userID)
	}
}

// InvalidateAllCache clears the entire in-memory session cache (called via live admin socket).
func (s *Service) InvalidateAllCache() {
	s.cache.Clear()
}

func (s *Service) useRedisSessionCache() bool {
	return s.distCache != nil && s.distCache.Enabled()
}

func (s *Service) cacheSetSession(ctx context.Context, sess AuthSession) {
	if s.useRedisSessionCache() {
		ttl := time.Until(time.UnixMilli(sess.ExpiresAt))
		if ttl > 0 {
			if raw, err := json.Marshal(sess); err == nil {
				s.distCache.SetSession(ctx, sess.TokenHash, sess.User.ID, raw, ttl)
			}
		}
		return
	}
	s.cache.Set(sess.TokenHash, sess)
}

func (s *Service) cacheDeleteToken(ctx context.Context, tokenHash string) {
	s.cache.Delete(tokenHash)
	if s.useRedisSessionCache() {
		s.distCache.DeleteSession(ctx, tokenHash)
	}
}

func (s *Service) cacheDeleteUser(ctx context.Context, userID int64) {
	s.cache.DeleteByUser(userID)
	if s.useRedisSessionCache() {
		s.distCache.DeleteUserSessions(ctx, userID)
	}
}

// Register creates a regular 'user' account and starts a new session.
// SECURITY INVARIANT: Role is unconditionally hardcoded to "user".
func (s *Service) Register(ctx context.Context, username, password, displayName, email, userAgent, clientIP string) (*UserDTO, string, error) {
	username = strings.TrimSpace(username)
	displayName = strings.TrimSpace(displayName)
	email = strings.TrimSpace(strings.ToLower(email))

	if err := ValidateUsername(username); err != nil {
		return nil, "", err
	}
	if err := ValidatePassword(password); err != nil {
		return nil, "", err
	}
	if err := ValidateEmail(email); err != nil {
		return nil, "", err
	}
	if displayName == "" {
		displayName = username
	}
	if len([]rune(displayName)) > 32 {
		displayName = string([]rune(displayName)[:32])
	}

	pwHash, err := s.hashPassword(ctx, password)
	if err != nil {
		return nil, "", err
	}

	nowMs := time.Now().UnixMilli()
	var emailArg any
	if email != "" {
		emailArg = email
	}

	var user UserDTO
	err = s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `
			INSERT INTO users (username, display_name, email, password_hash, role, banned, trust_level, sync_seq, created_at_ms, updated_at_ms)
			VALUES (?, ?, ?, ?, 'user', 0, 0, 0, ?, ?)
		`, username, displayName, emailArg, pwHash, nowMs, nowMs)
		if err != nil {
			if store.IsUniqueViolation(err) {
				msg := strings.ToLower(err.Error())
				if strings.Contains(msg, "email") {
					return ErrEmailTaken
				}
				return ErrUsernameTaken
			}
			return err
		}
		id, err := res.LastInsertId()
		if err != nil {
			return err
		}
		user = UserDTO{
			ID:          id,
			Username:    username,
			DisplayName: displayName,
			Email:       email,
			Role:        "user",
			TrustLevel:  0,
			SyncSeq:     0,
			Banned:      false,
			CreatedAt:   nowMs,
		}
		return nil
	})
	if err != nil {
		return nil, "", err
	}

	rawTok, err := s.createSession(ctx, user, userAgent, clientIP)
	if err != nil {
		return nil, "", err
	}
	return &user, rawTok, nil
}

// Login verifies credentials and issues a new opaque session cookie token.
func (s *Service) Login(ctx context.Context, username, password, userAgent, clientIP string) (*UserDTO, string, error) {
	username = strings.TrimSpace(username)
	if username == "" || password == "" {
		return nil, "", ErrInvalidCreds
	}

	var user UserDTO
	var pwHash string
	var email sql.NullString
	var bannedInt int
	// Both SQLite (COLLATE NOCASE column) and MySQL (utf8mb4_unicode_ci) match usernames case-insensitively on the unique index.
	err := s.store.ReadDB.QueryRowContext(ctx, `
		SELECT id, username, display_name, email, password_hash, role, banned, trust_level, sync_seq, created_at_ms
		FROM users
		WHERE username = ?
	`, username).Scan(
		&user.ID, &user.Username, &user.DisplayName, &email,
		&pwHash, &user.Role, &bannedInt, &user.TrustLevel, &user.SyncSeq, &user.CreatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		// Burn bounded work to reduce username enumeration timing side channel.
		if _, vErr := VerifyPasswordContext(ctx, password, "$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"); errors.Is(vErr, ErrAuthBusy) {
			return nil, "", ErrAuthBusy
		}
		return nil, "", ErrInvalidCreds
	}
	if err != nil {
		return nil, "", err
	}
	ok, vErr := VerifyPasswordContext(ctx, password, pwHash)
	if vErr != nil {
		return nil, "", vErr
	}
	if !ok {
		return nil, "", ErrInvalidCreds
	}
	user.Email = email.String
	user.Banned = bannedInt != 0
	if user.Banned {
		return nil, "", ErrUserBanned
	}

	rawTok, err := s.createSession(ctx, user, userAgent, clientIP)
	if err != nil {
		return nil, "", err
	}
	return &user, rawTok, nil
}

func (s *Service) createSession(ctx context.Context, user UserDTO, userAgent, clientIP string) (string, error) {
	rawTok, tokHash, err := GenerateSessionToken()
	if err != nil {
		return "", err
	}
	now := time.Now()
	nowMs := now.UnixMilli()
	expMs := now.Add(SessionTTL).UnixMilli()
	if len(userAgent) > 256 {
		userAgent = userAgent[:256]
	}
	ipPref := httpx.IPPrefix(clientIP)
	if ipPref == "" {
		ipPref = IPPrefix(clientIP)
	}

	err = s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO sessions (token_hash, user_id, user_agent, ip_prefix, created_at_ms, expires_at_ms, last_seen_at_ms)
			VALUES (?, ?, ?, ?, ?, ?, ?)
		`, tokHash, user.ID, userAgent, ipPref, nowMs, expMs, nowMs)
		return err
	})
	if err != nil {
		return "", err
	}

	s.cacheSetSession(ctx, AuthSession{
		User:      user,
		TokenHash: tokHash,
		ExpiresAt: expMs,
		LastSeen:  nowMs,
	})
	return rawTok, nil
}

// LookupSession validates an opaque cookie token against Cache (L1/Redis) + DB.
func (s *Service) LookupSession(ctx context.Context, rawToken string) (*AuthSession, error) {
	rawToken = strings.TrimSpace(rawToken)
	if rawToken == "" {
		return nil, nil
	}
	tokHash := HashSessionToken(rawToken)
	nowMs := time.Now().UnixMilli()

	if s.useRedisSessionCache() {
		if raw, ok := s.distCache.GetSession(ctx, tokHash); ok {
			var cached AuthSession
			if json.Unmarshal(raw, &cached) == nil {
				if cached.User.Banned || cached.ExpiresAt <= nowMs {
					s.distCache.DeleteSession(ctx, tokHash)
					return nil, nil
				}
				// Populate L1 when hit came from Redis
				if ttl := time.Until(time.UnixMilli(cached.ExpiresAt)); ttl > 0 {
					s.distCache.SetSessionL1(tokHash, cached.User.ID, raw, ttl)
				}
				if nowMs-cached.LastSeen > lastSeenThrottle.Milliseconds() {
					s.touchSessionAsync(tokHash, nowMs)
					cached.LastSeen = nowMs
					// Only refresh local L1 entry; never extend Redis TTL from a cached copy.
					if updatedRaw, mErr := json.Marshal(cached); mErr == nil {
						if ttl := time.Until(time.UnixMilli(cached.ExpiresAt)); ttl > 0 {
							s.distCache.SetSessionL1(tokHash, cached.User.ID, updatedRaw, ttl)
						}
					}
				}
				return &cached, nil
			}
		}
	} else if cached, ok := s.cache.Get(tokHash); ok {
		if cached.User.Banned || cached.ExpiresAt <= nowMs {
			s.cache.Delete(tokHash)
			return nil, nil
		}
		if nowMs-cached.LastSeen > lastSeenThrottle.Milliseconds() {
			s.touchSessionAsync(tokHash, nowMs)
			cached.LastSeen = nowMs
			s.cache.Set(tokHash, cached)
		}
		return &cached, nil
	}

	return s.LookupSessionFresh(ctx, rawToken)
}

// LookupSessionFresh bypasses L1 and Redis caches and reads authoritative session/role/ban state from DB.
// Used for privileged admin checks and sensitive account mutations (password change, device revoke).
func (s *Service) LookupSessionFresh(ctx context.Context, rawToken string) (*AuthSession, error) {
	rawToken = strings.TrimSpace(rawToken)
	if rawToken == "" {
		return nil, nil
	}
	tokHash := HashSessionToken(rawToken)
	nowMs := time.Now().UnixMilli()

	var sess AuthSession
	var email sql.NullString
	var bannedInt int
	err := s.store.ReadDB.QueryRowContext(ctx, `
		SELECT s.token_hash, s.expires_at_ms, s.last_seen_at_ms,
		       u.id, u.username, u.display_name, u.email, u.role, u.banned, u.trust_level, u.sync_seq, u.created_at_ms
		FROM sessions s
		JOIN users u ON u.id = s.user_id
		WHERE s.token_hash = ?
	`, tokHash).Scan(
		&sess.TokenHash, &sess.ExpiresAt, &sess.LastSeen,
		&sess.User.ID, &sess.User.Username, &sess.User.DisplayName, &email,
		&sess.User.Role, &bannedInt, &sess.User.TrustLevel, &sess.User.SyncSeq, &sess.User.CreatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	sess.User.Email = email.String
	sess.User.Banned = bannedInt != 0
	if sess.User.Banned || sess.ExpiresAt <= nowMs {
		return nil, nil
	}

	if nowMs-sess.LastSeen > lastSeenThrottle.Milliseconds() {
		s.touchSessionAsync(tokHash, nowMs)
		sess.LastSeen = nowMs
	}
	s.cacheSetSession(ctx, sess)
	return &sess, nil
}

func (s *Service) touchSessionAsync(tokHash string, nowMs int64) {
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_, _ = s.store.WriteDB.ExecContext(ctx, `UPDATE sessions SET last_seen_at_ms = ? WHERE token_hash = ?`, nowMs, tokHash)
	}()
}

// Logout revokes the given session token hash in DB first, then evicts caches across all nodes.
func (s *Service) Logout(ctx context.Context, tokenHash string) error {
	if tokenHash == "" {
		return nil
	}
	if _, err := s.store.WriteDB.ExecContext(ctx, `DELETE FROM sessions WHERE token_hash = ?`, tokenHash); err != nil {
		return err
	}
	s.cacheDeleteToken(ctx, tokenHash)
	return nil
}

// ListSessions returns active sessions for userID.
func (s *Service) ListSessions(ctx context.Context, userID int64, currentTokenHash string) ([]SessionDTO, error) {
	nowMs := time.Now().UnixMilli()
	rows, err := s.store.ReadDB.QueryContext(ctx, `
		SELECT token_hash, user_agent, ip_prefix, expires_at_ms, last_seen_at_ms
		FROM sessions
		WHERE user_id = ? AND expires_at_ms > ?
		ORDER BY last_seen_at_ms DESC
	`, userID, nowMs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]SessionDTO, 0)
	for rows.Next() {
		var th string
		var dto SessionDTO
		if err := rows.Scan(&th, &dto.UserAgent, &dto.IPPrefix, &dto.ExpiresAt, &dto.LastSeenAt); err != nil {
			return nil, err
		}
		dto.ID = sessionPublicID(th)
		dto.Current = th == currentTokenHash
		out = append(out, dto)
	}
	return out, rows.Err()
}

func sessionPublicID(tokenHash string) string {
	if len(tokenHash) >= 16 {
		return tokenHash[:16]
	}
	return tokenHash
}

func isHexPrefix(s string) bool {
	if len(s) < 8 || len(s) > 64 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')) {
			return false
		}
	}
	return true
}

// RevokeSession deletes a specific session belonging to userID by its public ID prefix.
func (s *Service) RevokeSession(ctx context.Context, userID int64, sessionID string) error {
	sessionID = strings.TrimSpace(strings.ToLower(sessionID))
	if !isHexPrefix(sessionID) {
		return ErrSessionNotFound
	}
	var tokenHash string
	err := s.store.ReadDB.QueryRowContext(ctx, `
		SELECT token_hash FROM sessions
		WHERE user_id = ? AND token_hash LIKE ?
		LIMIT 1
	`, userID, sessionID+"%").Scan(&tokenHash)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrSessionNotFound
	}
	if err != nil {
		return err
	}
	s.cacheDeleteToken(ctx, tokenHash)
	_, err = s.store.WriteDB.ExecContext(ctx, `DELETE FROM sessions WHERE token_hash = ?`, tokenHash)
	return err
}

// ChangePassword verifies currentPassword, updates the hash, revokes ALL sessions, and issues a fresh session token.
func (s *Service) ChangePassword(ctx context.Context, userID int64, currentPassword, newPassword, userAgent, clientIP string) (string, error) {
	if err := ValidatePassword(newPassword); err != nil {
		return "", err
	}
	var user UserDTO
	var pwHash string
	var email sql.NullString
	var bannedInt int
	err := s.store.ReadDB.QueryRowContext(ctx, `
		SELECT id, username, display_name, email, password_hash, role, banned, trust_level, sync_seq, created_at_ms
		FROM users WHERE id = ?
	`, userID).Scan(
		&user.ID, &user.Username, &user.DisplayName, &email,
		&pwHash, &user.Role, &bannedInt, &user.TrustLevel, &user.SyncSeq, &user.CreatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrUserNotFound
	}
	if err != nil {
		return "", err
	}
	ok, vErr := VerifyPasswordContext(ctx, currentPassword, pwHash)
	if vErr != nil {
		return "", vErr
	}
	if !ok {
		return "", ErrInvalidCreds
	}

	newHash, err := s.hashPassword(ctx, newPassword)
	if err != nil {
		return "", err
	}
	nowMs := time.Now().UnixMilli()
	err = s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `UPDATE users SET password_hash = ?, updated_at_ms = ? WHERE id = ?`, newHash, nowMs, userID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE user_id = ?`, userID)
		return err
	})
	if err != nil {
		return "", err
	}
	s.cacheDeleteUser(ctx, userID)
	user.Email = email.String
	user.Banned = bannedInt != 0
	return s.createSession(ctx, user, userAgent, clientIP)
}

// --- Web Admin User Operations (STRICTLY regular users only; NEVER role changes) ---

// AdminListUsers searches users for the web admin panel.
func (s *Service) AdminListUsers(ctx context.Context, query string, limit, offset int) ([]UserDTO, int, error) {
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	if offset < 0 {
		offset = 0
	}
	query = strings.TrimSpace(query)
	var total int
	var rows *sql.Rows
	var err error

	if query == "" {
		if err = s.store.ReadDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM users`).Scan(&total); err != nil {
			return nil, 0, err
		}
		rows, err = s.store.ReadDB.QueryContext(ctx, `
			SELECT id, username, display_name, email, role, banned, trust_level, sync_seq, created_at_ms
			FROM users ORDER BY id DESC LIMIT ? OFFSET ?
		`, limit, offset)
	} else {
		like := "%" + query + "%"
		if err = s.store.ReadDB.QueryRowContext(ctx, `
			SELECT COUNT(*) FROM users WHERE username LIKE ? OR display_name LIKE ? OR COALESCE(email, '') LIKE ?
		`, like, like, like).Scan(&total); err != nil {
			return nil, 0, err
		}
		rows, err = s.store.ReadDB.QueryContext(ctx, `
			SELECT id, username, display_name, email, role, banned, trust_level, sync_seq, created_at_ms
			FROM users
			WHERE username LIKE ? OR display_name LIKE ? OR COALESCE(email, '') LIKE ?
			ORDER BY id DESC LIMIT ? OFFSET ?
		`, like, like, like, limit, offset)
	}
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	users := make([]UserDTO, 0)
	for rows.Next() {
		var u UserDTO
		var email sql.NullString
		var bannedInt int
		if err := rows.Scan(&u.ID, &u.Username, &u.DisplayName, &email, &u.Role, &bannedInt, &u.TrustLevel, &u.SyncSeq, &u.CreatedAt); err != nil {
			return nil, 0, err
		}
		u.Email = email.String
		u.Banned = bannedInt != 0
		users = append(users, u)
	}
	return users, total, rows.Err()
}

// AdminSetBanned bans or unbans a regular 'user' account via Web Admin API.
// Refuses to operate on any 'admin' account (CLI-only privilege boundary).
func (s *Service) AdminSetBanned(ctx context.Context, targetUserID int64, banned bool) error {
	var role string
	err := s.store.ReadDB.QueryRowContext(ctx, `SELECT role FROM users WHERE id = ?`, targetUserID).Scan(&role)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrUserNotFound
	}
	if err != nil {
		return err
	}
	if role == "admin" {
		return ErrForbiddenAdminOp
	}

	bInt := 0
	if banned {
		bInt = 1
	}
	nowMs := time.Now().UnixMilli()
	err = s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `UPDATE users SET banned = ?, updated_at_ms = ? WHERE id = ? AND role = 'user'`, bInt, nowMs, targetUserID); err != nil {
			return err
		}
		if banned {
			_, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE user_id = ?`, targetUserID)
			return err
		}
		return nil
	})
	if err != nil {
		return err
	}
	s.cacheDeleteUser(ctx, targetUserID)
	return nil
}

// AdminResetPassword resets a regular 'user' account's password via Web Admin API and revokes all sessions.
func (s *Service) AdminResetPassword(ctx context.Context, targetUserID int64, newPassword string) error {
	if err := ValidatePassword(newPassword); err != nil {
		return err
	}
	var role string
	err := s.store.ReadDB.QueryRowContext(ctx, `SELECT role FROM users WHERE id = ?`, targetUserID).Scan(&role)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrUserNotFound
	}
	if err != nil {
		return err
	}
	if role == "admin" {
		return ErrForbiddenAdminOp
	}

	pwHash, err := s.hashPassword(ctx, newPassword)
	if err != nil {
		return err
	}
	nowMs := time.Now().UnixMilli()
	err = s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `UPDATE users SET password_hash = ?, updated_at_ms = ? WHERE id = ? AND role = 'user'`, pwHash, nowMs, targetUserID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE user_id = ?`, targetUserID)
		return err
	})
	if err != nil {
		return err
	}
	s.cacheDeleteUser(ctx, targetUserID)
	return nil
}

// --- CLI-ONLY Privileged Operations (NEVER exposed to HTTP) ---

// CreateUserCLI creates a user with explicit role ('user' or 'admin'). CLI only.
func (s *Service) CreateUserCLI(ctx context.Context, username, password, displayName, email, role string) (*UserDTO, error) {
	username = strings.TrimSpace(username)
	displayName = strings.TrimSpace(displayName)
	email = strings.TrimSpace(strings.ToLower(email))
	if role == "" {
		role = "user"
	}
	if role != "user" && role != "admin" {
		return nil, ErrInvalidRole
	}
	if err := ValidateUsername(username); err != nil {
		return nil, err
	}
	if err := ValidatePassword(password); err != nil {
		return nil, err
	}
	if err := ValidateEmail(email); err != nil {
		return nil, err
	}
	if displayName == "" {
		displayName = username
	}
	pwHash, err := s.hashPassword(ctx, password)
	if err != nil {
		return nil, err
	}
	nowMs := time.Now().UnixMilli()
	var emailArg any
	if email != "" {
		emailArg = email
	}
	trust := 0
	if role == "admin" {
		trust = 3
	}
	var u UserDTO
	err = s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `
			INSERT INTO users (username, display_name, email, password_hash, role, banned, trust_level, sync_seq, created_at_ms, updated_at_ms)
			VALUES (?, ?, ?, ?, ?, 0, ?, 0, ?, ?)
		`, username, displayName, emailArg, pwHash, role, trust, nowMs, nowMs)
		if err != nil {
			if store.IsUniqueViolation(err) {
				if strings.Contains(strings.ToLower(err.Error()), "email") {
					return ErrEmailTaken
				}
				return ErrUsernameTaken
			}
			return err
		}
		id, err := res.LastInsertId()
		if err != nil {
			return err
		}
		u = UserDTO{
			ID:          id,
			Username:    username,
			DisplayName: displayName,
			Email:       email,
			Role:        role,
			TrustLevel:  trust,
			CreatedAt:   nowMs,
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &u, nil
}

// SetRoleCLI updates a user's role to 'admin' or 'user'. CLI only.
func (s *Service) SetRoleCLI(ctx context.Context, username, role string) (int64, error) {
	if role != "user" && role != "admin" {
		return 0, ErrInvalidRole
	}
	var userID int64
	err := s.store.ReadDB.QueryRowContext(ctx, `SELECT id FROM users WHERE username = ?`, strings.TrimSpace(username)).Scan(&userID)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrUserNotFound
	}
	if err != nil {
		return 0, err
	}
	nowMs := time.Now().UnixMilli()
	err = s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE users SET role = ?, updated_at_ms = ? WHERE id = ?`, role, nowMs, userID)
		return err
	})
	if err != nil {
		return 0, err
	}
	s.cacheDeleteUser(ctx, userID)
	return userID, nil
}

// SetPasswordCLI resets any user's password from CLI and revokes all active sessions.
func (s *Service) SetPasswordCLI(ctx context.Context, username, newPassword string) (int64, error) {
	if err := ValidatePassword(newPassword); err != nil {
		return 0, err
	}
	var userID int64
	err := s.store.ReadDB.QueryRowContext(ctx, `SELECT id FROM users WHERE username = ?`, strings.TrimSpace(username)).Scan(&userID)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrUserNotFound
	}
	if err != nil {
		return 0, err
	}
	pwHash, err := s.hashPassword(ctx, newPassword)
	if err != nil {
		return 0, err
	}
	nowMs := time.Now().UnixMilli()
	err = s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `UPDATE users SET password_hash = ?, updated_at_ms = ? WHERE id = ?`, pwHash, nowMs, userID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE user_id = ?`, userID)
		return err
	})
	if err != nil {
		return 0, err
	}
	s.cacheDeleteUser(ctx, userID)
	return userID, nil
}

// SetBannedByUsernameCLI bans or unbans any user from CLI and revokes sessions on ban.
func (s *Service) SetBannedByUsernameCLI(ctx context.Context, username string, banned bool) (int64, error) {
	var userID int64
	err := s.store.ReadDB.QueryRowContext(ctx, `SELECT id FROM users WHERE username = ?`, strings.TrimSpace(username)).Scan(&userID)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrUserNotFound
	}
	if err != nil {
		return 0, err
	}
	bInt := 0
	if banned {
		bInt = 1
	}
	nowMs := time.Now().UnixMilli()
	err = s.store.WithWriteTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `UPDATE users SET banned = ?, updated_at_ms = ? WHERE id = ?`, bInt, nowMs, userID); err != nil {
			return err
		}
		if banned {
			_, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE user_id = ?`, userID)
			return err
		}
		return nil
	})
	if err != nil {
		return 0, err
	}
	s.cacheDeleteUser(ctx, userID)
	return userID, nil
}

// ListUsersCLI lists users filtered by optional role ('admin'|'user'|'').
func (s *Service) ListUsersCLI(ctx context.Context, roleFilter string) ([]UserDTO, error) {
	roleFilter = strings.TrimSpace(roleFilter)
	var rows *sql.Rows
	var err error
	if roleFilter != "" {
		if roleFilter != "user" && roleFilter != "admin" {
			return nil, fmt.Errorf("%w: %q", ErrInvalidRole, roleFilter)
		}
		rows, err = s.store.ReadDB.QueryContext(ctx, `
			SELECT id, username, display_name, email, role, banned, trust_level, sync_seq, created_at_ms
			FROM users WHERE role = ? ORDER BY id ASC
		`, roleFilter)
	} else {
		rows, err = s.store.ReadDB.QueryContext(ctx, `
			SELECT id, username, display_name, email, role, banned, trust_level, sync_seq, created_at_ms
			FROM users ORDER BY id ASC
		`)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]UserDTO, 0)
	for rows.Next() {
		var u UserDTO
		var email sql.NullString
		var bannedInt int
		if err := rows.Scan(&u.ID, &u.Username, &u.DisplayName, &email, &u.Role, &bannedInt, &u.TrustLevel, &u.SyncSeq, &u.CreatedAt); err != nil {
			return nil, err
		}
		u.Email = email.String
		u.Banned = bannedInt != 0
		out = append(out, u)
	}
	return out, rows.Err()
}
