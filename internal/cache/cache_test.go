package cache

import (
	"context"
	"os"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestMemoryModePrimitives(t *testing.T) {
	c, err := New(RedisConfig{})
	if err != nil {
		t.Fatalf("New memory mode: %v", err)
	}
	defer c.Close()

	if c.Enabled() {
		t.Fatal("expected Enabled() == false in memory mode")
	}
	ctx := context.Background()
	if err := c.Ping(ctx); err != nil {
		t.Fatalf("Ping memory mode: %v", err)
	}

	// Session cache set/get/delete/user-revoke
	c.SetSession(ctx, "tok-a", 42, []byte(`{"uid":42}`), time.Minute)
	c.SetSession(ctx, "tok-b", 42, []byte(`{"uid":42}`), time.Minute)
	c.SetSession(ctx, "tok-c", 99, []byte(`{"uid":99}`), time.Minute)

	got, ok := c.GetSession(ctx, "tok-a")
	if !ok || string(got) != `{"uid":42}` {
		t.Fatalf("GetSession tok-a: ok=%v got=%q", ok, string(got))
	}
	c.DeleteSession(ctx, "tok-a")
	if _, ok := c.GetSession(ctx, "tok-a"); ok {
		t.Fatal("tok-a should be deleted")
	}
	c.DeleteUserSessions(ctx, 42)
	if _, ok := c.GetSession(ctx, "tok-b"); ok {
		t.Fatal("tok-b should be revoked with user 42")
	}
	if _, ok := c.GetSession(ctx, "tok-c"); !ok {
		t.Fatal("tok-c for user 99 should remain active")
	}

	// Rate limit
	for i := 0; i < 3; i++ {
		if allowed, _ := c.AllowRateLimit(ctx, "login", "ip1", 3, time.Minute); !allowed {
			t.Fatalf("hit %d should be allowed", i+1)
		}
	}
	if allowed, retry := c.AllowRateLimit(ctx, "login", "ip1", 3, time.Minute); allowed || retry < 1 {
		t.Fatalf("4th hit should be blocked with retry>=1: allowed=%v retry=%d", allowed, retry)
	}

	// Ephemeral burn-on-read + NX
	stored, err := c.PutEphemeral(ctx, "123456", []byte("secret-payload"), time.Minute)
	if err != nil || !stored {
		t.Fatalf("PutEphemeral 1st: stored=%v err=%v", stored, err)
	}
	stored2, err := c.PutEphemeral(ctx, "123456", []byte("other"), time.Minute)
	if err != nil || stored2 {
		t.Fatalf("PutEphemeral NX should reject duplicate active code: stored=%v err=%v", stored2, err)
	}
	payload, found, err := c.TakeEphemeral(ctx, "123456")
	if err != nil || !found || string(payload) != "secret-payload" {
		t.Fatalf("TakeEphemeral 1st: found=%v payload=%q err=%v", found, string(payload), err)
	}
	if _, found2, _ := c.TakeEphemeral(ctx, "123456"); found2 {
		t.Fatal("TakeEphemeral 2nd must be burned")
	}

	// Counter window
	cnt1, ttl1, err := c.IncrCounterWindow(ctx, "spray", "global", time.Minute)
	if err != nil || cnt1 != 1 || ttl1 < 1 {
		t.Fatalf("IncrCounterWindow 1st: cnt=%d ttl=%d err=%v", cnt1, ttl1, err)
	}
	cnt2, _, _ := c.IncrCounterWindow(ctx, "spray", "global", time.Minute)
	if cnt2 != 2 {
		t.Fatalf("expected cnt2=2, got %d", cnt2)
	}

	// PubSub is a clean no-op in memory mode
	if err := c.Subscribe(ctx, func(ch, payload string) {}); err != nil {
		t.Fatalf("Subscribe memory mode: %v", err)
	}
	if err := c.PublishEvent(ctx, "patches:mayuan"); err != nil {
		t.Fatalf("PublishEvent memory mode: %v", err)
	}
}

func TestRedisIntegration(t *testing.T) {
	addr := os.Getenv("TEST_REDIS_ADDR")
	if addr == "" {
		t.Skip("TEST_REDIS_ADDR not set; skipping live Redis integration test")
	}
	prefix := "sztest:" + time.Now().Format("150405.000") + ":"
	cfg := RedisConfig{
		Addr:      addr,
		Password:  os.Getenv("TEST_REDIS_PASSWORD"),
		KeyPrefix: prefix,
		PoolSize:  16,
	}

	nodeA, err := New(cfg)
	if err != nil {
		t.Fatalf("connect nodeA: %v", err)
	}
	defer nodeA.Close()

	nodeB, err := New(cfg)
	if err != nil {
		t.Fatalf("connect nodeB: %v", err)
	}
	defer nodeB.Close()

	if !nodeA.Enabled() || !nodeB.Enabled() {
		t.Fatal("expected Redis enabled on both nodes")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	// Subscribe nodeB for cross-node Pub/Sub invalidation
	received := make(chan string, 8)
	if err := nodeB.Subscribe(ctx, func(ch, payload string) {
		received <- payload
	}); err != nil {
		t.Fatalf("nodeB Subscribe: %v", err)
	}

	// Session populated in nodeA + cached in nodeB L1 -> revoked on nodeA -> nodeB L1 evicted via Pub/Sub!
	nodeA.SetSession(ctx, "tok-shared", 777, []byte(`{"uid":777}`), time.Minute)
	rawB, ok := nodeB.GetSession(ctx, "tok-shared")
	if !ok || string(rawB) != `{"uid":777}` {
		t.Fatalf("nodeB GetSession miss: ok=%v raw=%q", ok, string(rawB))
	}
	nodeB.SetSessionL1("tok-shared", 777, rawB, time.Minute)

	nodeA.DeleteUserSessions(ctx, 777)

	// Wait for Pub/Sub message delivery to nodeB
	select {
	case msg := <-received:
		if msg != "session:revoke:777" {
			t.Fatalf("unexpected pubsub msg: %q", msg)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for session:revoke:777 on nodeB")
	}
	if _, ok := nodeB.GetSession(ctx, "tok-shared"); ok {
		t.Fatal("nodeB L1 session was not evicted by Pub/Sub revocation")
	}

	// Custom invalidation event
	if err := nodeA.PublishEvent(ctx, "patches:mayuan"); err != nil {
		t.Fatalf("PublishEvent: %v", err)
	}
	select {
	case msg := <-received:
		if msg != "patches:mayuan" {
			t.Fatalf("expected patches:mayuan, got %q", msg)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for patches:mayuan")
	}

	// Distributed rate limit across nodeA and nodeB
	for i := 0; i < 3; i++ {
		n := nodeA
		if i%2 == 1 {
			n = nodeB
		}
		if ok, _ := n.AllowRateLimit(ctx, "vault", "1.2.3.4", 3, 10*time.Second); !ok {
			t.Fatalf("distributed rl hit %d should pass", i+1)
		}
	}
	if ok, retry := nodeB.AllowRateLimit(ctx, "vault", "1.2.3.4", 3, 10*time.Second); ok || retry < 1 {
		t.Fatalf("distributed rl 4th hit should block: ok=%v retry=%d", ok, retry)
	}

	// Atomic Lua burn-on-read under 20 concurrent goroutines across nodeA & nodeB
	stored, err := nodeA.PutEphemeral(ctx, "654321", []byte("one-time-data"), 30*time.Second)
	if err != nil || !stored {
		t.Fatalf("PutEphemeral redis: stored=%v err=%v", stored, err)
	}
	var wins atomic.Int32
	var wg sync.WaitGroup
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			n := nodeA
			if idx%2 == 1 {
				n = nodeB
			}
			if data, found, err := n.TakeEphemeral(ctx, "654321"); err == nil && found && string(data) == "one-time-data" {
				wins.Add(1)
			}
		}(i)
	}
	wg.Wait()
	if wins.Load() != 1 {
		t.Fatalf("expected EXACTLY 1 burn-on-read winner across 20 goroutines, got %d", wins.Load())
	}
}
