package cache

import (
	"context"
	"math"
	"time"

	"github.com/redis/go-redis/v9"
)

type memEphemeralSlot struct {
	payload   []byte
	expiresAt int64 // unix nano
}

type memWindowCounter struct {
	count     int64
	expiresAt int64 // unix nano
}

// Atomic burn-on-read GET + DEL in Redis so a 6-digit sync code can NEVER be consumed twice
// even across concurrent requests hitting different Go instances.
var luaTakeEphemeral = redis.NewScript(`
local v = redis.call('GET', KEYS[1])
if v then
	redis.call('DEL', KEYS[1])
end
return v
`)

var luaIncrWindow = redis.NewScript(`
local key = KEYS[1]
local window_ms = tonumber(ARGV[1])
local cur = redis.call('INCR', key)
if cur == 1 then
	redis.call('PEXPIRE', key, window_ms)
end
local pttl = redis.call('PTTL', key)
if pttl < 0 then
	redis.call('PEXPIRE', key, window_ms)
	pttl = window_ms
end
return {cur, math.ceil(pttl / 1000)}
`)

// PutEphemeral stores an ephemeral 6-digit payload with TTL using NX semantics.
// Returns stored=false if the code is already active.
func (c *Cache) PutEphemeral(ctx context.Context, code string, payload []byte, ttl time.Duration) (bool, error) {
	if c == nil || code == "" || ttl <= 0 {
		return false, nil
	}
	if c.Enabled() {
		ok, err := c.rdb.SetNX(ctx, c.ephKey(code), payload, ttl).Result()
		return ok, err
	}

	now := time.Now().UnixNano()
	c.ephMu.Lock()
	defer c.ephMu.Unlock()
	if len(c.ephSlots) > 8192 {
		for k, v := range c.ephSlots {
			if v.expiresAt <= now {
				delete(c.ephSlots, k)
			}
		}
	}
	if cur, exists := c.ephSlots[code]; exists && cur.expiresAt > now {
		return false, nil
	}
	c.ephSlots[code] = memEphemeralSlot{
		payload:   append([]byte(nil), payload...),
		expiresAt: now + ttl.Nanoseconds(),
	}
	return true, nil
}

// TakeEphemeral atomically fetches and deletes an ephemeral 6-digit payload (burn-on-read).
func (c *Cache) TakeEphemeral(ctx context.Context, code string) ([]byte, bool, error) {
	if c == nil || code == "" {
		return nil, false, nil
	}
	if c.Enabled() {
		res, err := luaTakeEphemeral.Run(ctx, c.rdb, []string{c.ephKey(code)}).Result()
		if err == redis.Nil || res == nil {
			return nil, false, nil
		}
		if err != nil {
			return nil, false, err
		}
		switch v := res.(type) {
		case string:
			return []byte(v), true, nil
		case []byte:
			return v, true, nil
		default:
			return nil, false, nil
		}
	}

	now := time.Now().UnixNano()
	c.ephMu.Lock()
	defer c.ephMu.Unlock()
	slot, ok := c.ephSlots[code]
	if !ok {
		return nil, false, nil
	}
	delete(c.ephSlots, code)
	if slot.expiresAt <= now {
		return nil, false, nil
	}
	return slot.payload, true, nil
}

// IncrCounterWindow atomically increments a TTL-scoped counter (for distributed miss lockouts
// and global spray circuit breakers) and returns the new count and remaining TTL in seconds.
func (c *Cache) IncrCounterWindow(ctx context.Context, namespace, key string, window time.Duration) (int64, int, error) {
	if window <= 0 {
		window = time.Minute
	}
	if c == nil {
		return 1, int(math.Ceil(window.Seconds())), nil
	}
	if c.Enabled() {
		rkey := c.prefix + "cnt:" + namespace + ":" + key
		res, err := luaIncrWindow.Run(ctx, c.rdb, []string{rkey}, window.Milliseconds()).Int64Slice()
		if err != nil {
			return 0, 0, err
		}
		if len(res) != 2 {
			return 0, 0, nil
		}
		sec := int(res[1])
		if sec < 1 {
			sec = 1
		}
		return res[0], sec, nil
	}

	now := time.Now().UnixNano()
	fullKey := namespace + ":" + key
	c.ephMu.Lock()
	defer c.ephMu.Unlock()
	if len(c.memCounters) > 16384 {
		for k, v := range c.memCounters {
			if v.expiresAt <= now {
				delete(c.memCounters, k)
			}
		}
	}
	cur, ok := c.memCounters[fullKey]
	if !ok || cur.expiresAt <= now {
		cur = memWindowCounter{count: 1, expiresAt: now + window.Nanoseconds()}
	} else {
		cur.count++
	}
	c.memCounters[fullKey] = cur
	remSec := int(math.Ceil(time.Duration(cur.expiresAt - now).Seconds()))
	if remSec < 1 {
		remSec = 1
	}
	return cur.count, remSec, nil
}

func (c *Cache) ephKey(code string) string {
	return c.prefix + "eph:" + code
}
