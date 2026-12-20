package cache

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"

	"sizheng/internal/httpx"
)

// RedisConfig configures the Cache layer. When Addr is empty, Cache runs in
// zero-dependency in-process memory mode.
type RedisConfig struct {
	Addr      string
	Password  string
	DB        int
	KeyPrefix string // defaults to "sz:"
	PoolSize  int    // defaults to 64
}

// Cache provides dual-mode (in-memory default or Redis v9) distributed caching,
// session revocation, rate limiting, atomic 6-digit burn-on-read ephemeral slots,
// and Pub/Sub cross-node invalidation.
type Cache struct {
	rdb     *redis.Client
	prefix  string
	enabled bool

	// L1 session cache (authoritative in memory mode; short-TTL L1 accelerator in Redis mode)
	sessMu      sync.Mutex
	sessMap     map[string]l1Session
	userTokens  map[int64]map[string]struct{}
	sessMaxSize int

	// Local fallback / memory-mode sliding-window rate limiters
	rlMu       sync.Mutex
	localRLs   map[string]*httpx.SlidingWindowLimiter

	// Memory-mode ephemeral 6-digit slots & window counters
	ephMu       sync.Mutex
	ephSlots    map[string]memEphemeralSlot
	memCounters map[string]memWindowCounter
}

// New initializes a Cache in memory mode (when cfg.Addr == "") or Redis mode.
func New(cfg RedisConfig) (*Cache, error) {
	prefix := strings.TrimSpace(cfg.KeyPrefix)
	if prefix == "" {
		prefix = "sz:"
	}

	c := &Cache{
		prefix:      prefix,
		sessMap:     make(map[string]l1Session),
		userTokens:  make(map[int64]map[string]struct{}),
		sessMaxSize: 10000,
		localRLs:    make(map[string]*httpx.SlidingWindowLimiter),
		ephSlots:    make(map[string]memEphemeralSlot),
		memCounters: make(map[string]memWindowCounter),
	}

	addr := strings.TrimSpace(cfg.Addr)
	if addr == "" {
		return c, nil
	}

	poolSize := cfg.PoolSize
	if poolSize <= 0 {
		poolSize = 64
	}
	rdb := redis.NewClient(&redis.Options{
		Addr:         addr,
		Password:     cfg.Password,
		DB:           cfg.DB,
		PoolSize:     poolSize,
		MinIdleConns: min(8, poolSize),
		DialTimeout:  3 * time.Second,
		ReadTimeout:  2 * time.Second,
		WriteTimeout: 2 * time.Second,
	})

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := rdb.Ping(ctx).Err(); err != nil {
		_ = rdb.Close()
		return nil, fmt.Errorf("cache: ping redis %s: %w", addr, err)
	}

	c.rdb = rdb
	c.enabled = true
	c.sessMaxSize = 4096 // tiny fast L1 cache in Redis mode
	return c, nil
}

// Enabled reports whether Cache is connected to Redis (false = memory-only mode).
func (c *Cache) Enabled() bool {
	return c != nil && c.enabled
}

// KeyPrefix returns the configured Redis key prefix (default "sz:").
func (c *Cache) KeyPrefix() string {
	if c == nil {
		return "sz:"
	}
	return c.prefix
}

// EventsChannel returns the Redis Pub/Sub channel name for cross-node invalidation ("sz:events").
func (c *Cache) EventsChannel() string {
	return c.KeyPrefix() + "events"
}

// Client returns the underlying *redis.Client (nil in memory mode).
func (c *Cache) Client() *redis.Client {
	if c == nil {
		return nil
	}
	return c.rdb
}

// Ping checks Redis health (returns nil immediately in memory mode).
func (c *Cache) Ping(ctx context.Context) error {
	if !c.Enabled() {
		return nil
	}
	return c.rdb.Ping(ctx).Err()
}

// Close releases the Redis client pool if enabled.
func (c *Cache) Close() error {
	if !c.Enabled() || c.rdb == nil {
		return nil
	}
	return c.rdb.Close()
}
