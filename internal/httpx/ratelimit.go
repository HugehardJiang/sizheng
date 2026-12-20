package httpx

import (
	"math"
	"net/http"
	"strconv"
	"sync"
	"time"
)

// SlidingWindowLimiter enforces at most limit events per sliding window per key.
type SlidingWindowLimiter struct {
	mu      sync.Mutex
	limit   int
	window  time.Duration
	maxKeys int
	entries map[string][]int64
	nowFn   func() time.Time
	ops     uint64
}

// NewSlidingWindowLimiter creates an in-memory sliding-window rate limiter.
// maxKeys bounds memory usage; defaults to 65536 when <= 0.
func NewSlidingWindowLimiter(limit int, window time.Duration, maxKeys int) *SlidingWindowLimiter {
	if limit <= 0 {
		limit = 1
	}
	if window <= 0 {
		window = time.Minute
	}
	if maxKeys <= 0 {
		maxKeys = 65536
	}
	return &SlidingWindowLimiter{
		limit:   limit,
		window:  window,
		maxKeys: maxKeys,
		entries: make(map[string][]int64),
		nowFn:   time.Now,
	}
}

// Allow checks and consumes 1 event for key.
func (l *SlidingWindowLimiter) Allow(key string) (allowed bool, remaining int, retryAfter time.Duration) {
	return l.AllowN(key, 1)
}

// AllowN checks and consumes n events for key atomically.
func (l *SlidingWindowLimiter) AllowN(key string, n int) (allowed bool, remaining int, retryAfter time.Duration) {
	if n <= 0 {
		return true, l.limit, 0
	}
	now := l.nowFn().UnixNano()
	cutoff := now - l.window.Nanoseconds()

	l.mu.Lock()
	defer l.mu.Unlock()

	l.ops++
	if l.ops&1023 == 0 || len(l.entries) > l.maxKeys {
		l.pruneLocked(cutoff)
	}

	ts := l.entries[key]
	// Drop expired timestamps (entries are monotonically non-decreasing).
	idx := 0
	for idx < len(ts) && ts[idx] <= cutoff {
		idx++
	}
	if idx > 0 {
		ts = append(ts[:0], ts[idx:]...)
	}

	if len(ts)+n > l.limit {
		if len(ts) > 0 {
			waitNs := (ts[0] + l.window.Nanoseconds()) - now
			if waitNs > 0 {
				retryAfter = time.Duration(waitNs)
			}
		} else {
			retryAfter = l.window
		}
		if len(ts) == 0 {
			delete(l.entries, key)
		} else {
			l.entries[key] = ts
		}
		rem := l.limit - len(ts)
		if rem < 0 {
			rem = 0
		}
		return false, rem, retryAfter
	}

	for i := 0; i < n; i++ {
		ts = append(ts, now)
	}
	l.entries[key] = ts
	return true, l.limit - len(ts), 0
}

// Reset removes tracked history for key.
func (l *SlidingWindowLimiter) Reset(key string) {
	l.mu.Lock()
	delete(l.entries, key)
	l.mu.Unlock()
}

func (l *SlidingWindowLimiter) pruneLocked(cutoff int64) {
	for k, ts := range l.entries {
		if len(ts) == 0 || ts[len(ts)-1] <= cutoff {
			delete(l.entries, k)
		}
	}
	// Hard cap eviction if still above maxKeys under extreme DDoS cardinality.
	if len(l.entries) > l.maxKeys {
		excess := len(l.entries) - l.maxKeys/2
		for k := range l.entries {
			delete(l.entries, k)
			excess--
			if excess <= 0 {
				break
			}
		}
	}
}

type tokenBucket struct {
	tokens   float64
	lastNano int64
}

// TokenBucketLimiter enforces a sustained rate with burst capacity per key.
type TokenBucketLimiter struct {
	mu      sync.Mutex
	rate    float64
	burst   float64
	maxKeys int
	buckets map[string]*tokenBucket
	nowFn   func() time.Time
	ops     uint64
}

// NewTokenBucketLimiter creates an in-memory token-bucket limiter.
func NewTokenBucketLimiter(ratePerSec float64, burst int, maxKeys int) *TokenBucketLimiter {
	if ratePerSec <= 0 {
		ratePerSec = 1
	}
	if burst <= 0 {
		burst = 1
	}
	if maxKeys <= 0 {
		maxKeys = 65536
	}
	return &TokenBucketLimiter{
		rate:    ratePerSec,
		burst:   float64(burst),
		maxKeys: maxKeys,
		buckets: make(map[string]*tokenBucket),
		nowFn:   time.Now,
	}
}

// Allow checks and consumes 1 token for key.
func (l *TokenBucketLimiter) Allow(key string) (bool, time.Duration) {
	return l.AllowN(key, 1)
}

// AllowN checks and consumes n tokens for key.
func (l *TokenBucketLimiter) AllowN(key string, n int) (bool, time.Duration) {
	if n <= 0 {
		return true, 0
	}
	now := l.nowFn().UnixNano()
	need := float64(n)

	l.mu.Lock()
	defer l.mu.Unlock()

	l.ops++
	if l.ops&1023 == 0 || len(l.buckets) > l.maxKeys {
		l.pruneLocked(now)
	}

	b, ok := l.buckets[key]
	if !ok {
		b = &tokenBucket{tokens: l.burst, lastNano: now}
		l.buckets[key] = b
	} else {
		elapsedSec := float64(now-b.lastNano) / 1e9
		if elapsedSec > 0 {
			b.tokens = math.Min(l.burst, b.tokens+elapsedSec*l.rate)
			b.lastNano = now
		}
	}

	if b.tokens < need {
		deficit := need - b.tokens
		waitSec := deficit / l.rate
		return false, time.Duration(math.Ceil(waitSec * float64(time.Second)))
	}
	b.tokens -= need
	return true, 0
}

func (l *TokenBucketLimiter) pruneLocked(nowNano int64) {
	idleCutoff := int64((l.burst / l.rate) * 2e9)
	if idleCutoff < int64(time.Minute) {
		idleCutoff = int64(time.Minute)
	}
	for k, b := range l.buckets {
		if nowNano-b.lastNano > idleCutoff {
			delete(l.buckets, k)
		}
	}
	if len(l.buckets) > l.maxKeys {
		excess := len(l.buckets) - l.maxKeys/2
		for k := range l.buckets {
			delete(l.buckets, k)
			excess--
			if excess <= 0 {
				break
			}
		}
	}
}

// RateLimitMiddleware wraps a handler with a SlidingWindowLimiter keyed by keyFn.
func RateLimitMiddleware(limiter *SlidingWindowLimiter, keyFn func(*http.Request) string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			key := keyFn(r)
			allowed, _, retryAfter := limiter.Allow(key)
			if !allowed {
				sec := int(math.Ceil(retryAfter.Seconds()))
				if sec < 1 {
					sec = 1
				}
				w.Header().Set("Retry-After", strconv.Itoa(sec))
				WriteErrorWithRetry(w, http.StatusTooManyRequests, "rate_limited", "请求过于频繁，请稍后再试", sec)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
