package cache

import (
	"context"
	"fmt"
	"math"
	"time"

	"github.com/redis/go-redis/v9"

	"sizheng/internal/httpx"
)

// Atomic fixed-window counter with millisecond PTTL in Redis.
// Returns {allowed (1|0), retryAfterSec}.
var luaRateLimit = redis.NewScript(`
local key = KEYS[1]
local limit = tonumber(ARGV[1])
local window_ms = tonumber(ARGV[2])
local cur = redis.call('INCR', key)
if cur == 1 then
	redis.call('PEXPIRE', key, window_ms)
end
if cur > limit then
	local pttl = redis.call('PTTL', key)
	if pttl < 0 then
		redis.call('PEXPIRE', key, window_ms)
		pttl = window_ms
	end
	return {0, math.ceil(pttl / 1000)}
end
return {1, 0}
`)

// AllowRateLimit enforces at most limit requests per window for (scope, key).
// Uses atomic Redis Lua when Redis is enabled; falls back to in-memory SlidingWindowLimiter.
func (c *Cache) AllowRateLimit(ctx context.Context, scope, key string, limit int, window time.Duration) (allowed bool, retryAfterSec int) {
	if limit <= 0 {
		limit = 1
	}
	if window <= 0 {
		window = time.Minute
	}
	if c == nil {
		return true, 0
	}

	if c.Enabled() {
		rkey := c.prefix + "rl:" + scope + ":" + key
		res, err := luaRateLimit.Run(ctx, c.rdb, []string{rkey}, limit, window.Milliseconds()).Int64Slice()
		if err == nil && len(res) == 2 {
			if res[0] == 1 {
				return true, 0
			}
			sec := int(res[1])
			if sec < 1 {
				sec = 1
			}
			return false, sec
		}
		// Fallback to local sliding-window limiter on transient Redis error so protection remains active.
	}

	lim := c.getLocalLimiter(scope, limit, window)
	ok, _, wait := lim.Allow(key)
	if ok {
		return true, 0
	}
	sec := int(math.Ceil(wait.Seconds()))
	if sec < 1 {
		sec = 1
	}
	return false, sec
}

// Allow is a shorthand alias for AllowRateLimit using scope "default".
func (c *Cache) Allow(ctx context.Context, key string, limit int, window time.Duration) (allowed bool, retryAfterSec int) {
	return c.AllowRateLimit(ctx, "default", key, limit, window)
}

func (c *Cache) getLocalLimiter(scope string, limit int, window time.Duration) *httpx.SlidingWindowLimiter {
	cacheKey := fmt.Sprintf("%s|%d|%d", scope, limit, window.Nanoseconds())
	c.rlMu.Lock()
	defer c.rlMu.Unlock()
	if lim, ok := c.localRLs[cacheKey]; ok {
		return lim
	}
	lim := httpx.NewSlidingWindowLimiter(limit, window, 65536)
	c.localRLs[cacheKey] = lim
	return lim
}
