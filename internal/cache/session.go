package cache

import (
	"context"
	"fmt"
	"strconv"
	"time"

	"github.com/redis/go-redis/v9"
)

const redisL1SessionTTL = 30 * time.Second

type l1Session struct {
	userID     int64
	payload    []byte
	expiresAt  int64 // unix nano
}

var luaDeleteUserSessions = redis.NewScript(`
local ukey = KEYS[1]
local prefix = ARGV[1]
local toks = redis.call('SMEMBERS', ukey)
for i = 1, #toks do
	redis.call('DEL', prefix .. toks[i])
end
redis.call('DEL', ukey)
return #toks
`)

// GetSession looks up a cached session payload by tokenHash.
func (c *Cache) GetSession(ctx context.Context, tokenHash string) ([]byte, bool) {
	if c == nil || tokenHash == "" {
		return nil, false
	}
	now := time.Now().UnixNano()
	c.sessMu.Lock()
	if ent, ok := c.sessMap[tokenHash]; ok {
		if ent.expiresAt > now {
			cp := append([]byte(nil), ent.payload...)
			c.sessMu.Unlock()
			return cp, true
		}
		c.deleteL1TokenLocked(tokenHash, ent.userID)
	}
	c.sessMu.Unlock()

	if !c.Enabled() {
		return nil, false
	}
	raw, err := c.rdb.Get(ctx, c.sessKey(tokenHash)).Bytes()
	if err != nil {
		return nil, false
	}
	return raw, true
}

// SetSession stores a session payload in L1 (and Redis when enabled).
func (c *Cache) SetSession(ctx context.Context, tokenHash string, userID int64, payload []byte, ttl time.Duration) {
	if c == nil || tokenHash == "" || ttl <= 0 {
		return
	}
	l1TTL := ttl
	if c.Enabled() && l1TTL > redisL1SessionTTL {
		l1TTL = redisL1SessionTTL
	}
	c.setL1Session(tokenHash, userID, payload, l1TTL)

	if !c.Enabled() {
		return
	}
	pipe := c.rdb.Pipeline()
	pipe.Set(ctx, c.sessKey(tokenHash), payload, ttl)
	ukey := c.userSessKey(userID)
	pipe.SAdd(ctx, ukey, tokenHash)
	pipe.Expire(ctx, ukey, ttl+time.Minute)
	_, _ = pipe.Exec(ctx)
}

// SetSessionL1 populates only the local L1 cache (e.g. after decoding a Redis hit with userID).
func (c *Cache) SetSessionL1(tokenHash string, userID int64, payload []byte, ttl time.Duration) {
	if c == nil || tokenHash == "" || ttl <= 0 {
		return
	}
	if c.Enabled() && ttl > redisL1SessionTTL {
		ttl = redisL1SessionTTL
	}
	c.setL1Session(tokenHash, userID, payload, ttl)
}

// DeleteSession revokes a single session token immediately across L1, Redis, and peer nodes via Pub/Sub.
func (c *Cache) DeleteSession(ctx context.Context, tokenHash string) {
	if c == nil || tokenHash == "" {
		return
	}
	c.evictL1Token(tokenHash)
	if !c.Enabled() {
		return
	}
	_ = c.rdb.Del(ctx, c.sessKey(tokenHash)).Err()
	_ = c.Publish(ctx, c.EventsChannel(), "session:revoke_token:"+tokenHash)
}

// DeleteUserSessions revokes ALL active sessions for userID across L1, Redis, and peer nodes via Pub/Sub.
func (c *Cache) DeleteUserSessions(ctx context.Context, userID int64) {
	if c == nil || userID <= 0 {
		return
	}
	c.evictL1User(userID)
	if !c.Enabled() {
		return
	}
	_, _ = luaDeleteUserSessions.Run(ctx, c.rdb, []string{c.userSessKey(userID)}, c.prefix+"sess:").Result()
	_ = c.Publish(ctx, c.EventsChannel(), fmt.Sprintf("session:revoke:%d", userID))
}

func (c *Cache) setL1Session(tokenHash string, userID int64, payload []byte, ttl time.Duration) {
	now := time.Now().UnixNano()
	c.sessMu.Lock()
	defer c.sessMu.Unlock()

	if len(c.sessMap) >= c.sessMaxSize {
		// Evict expired first, then cap to half capacity
		for tok, ent := range c.sessMap {
			if ent.expiresAt <= now {
				c.deleteL1TokenLocked(tok, ent.userID)
			}
		}
		if len(c.sessMap) >= c.sessMaxSize {
			excess := len(c.sessMap) - c.sessMaxSize/2
			for tok, ent := range c.sessMap {
				c.deleteL1TokenLocked(tok, ent.userID)
				excess--
				if excess <= 0 {
					break
				}
			}
		}
	}

	c.sessMap[tokenHash] = l1Session{
		userID:    userID,
		payload:   append([]byte(nil), payload...),
		expiresAt: now + ttl.Nanoseconds(),
	}
	if userID > 0 {
		if c.userTokens[userID] == nil {
			c.userTokens[userID] = make(map[string]struct{})
		}
		c.userTokens[userID][tokenHash] = struct{}{}
	}
}

func (c *Cache) evictL1Token(tokenHash string) {
	c.sessMu.Lock()
	if ent, ok := c.sessMap[tokenHash]; ok {
		c.deleteL1TokenLocked(tokenHash, ent.userID)
	}
	c.sessMu.Unlock()
}

func (c *Cache) evictL1User(userID int64) {
	c.sessMu.Lock()
	if toks, ok := c.userTokens[userID]; ok {
		for tok := range toks {
			delete(c.sessMap, tok)
		}
		delete(c.userTokens, userID)
	}
	c.sessMu.Unlock()
}

func (c *Cache) deleteL1TokenLocked(tokenHash string, userID int64) {
	delete(c.sessMap, tokenHash)
	if toks, ok := c.userTokens[userID]; ok {
		delete(toks, tokenHash)
		if len(toks) == 0 {
			delete(c.userTokens, userID)
		}
	}
}

func (c *Cache) sessKey(tokenHash string) string {
	return c.prefix + "sess:" + tokenHash
}

func (c *Cache) userSessKey(userID int64) string {
	return c.prefix + "usess:" + strconv.FormatInt(userID, 10)
}
