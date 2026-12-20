package cache

import (
	"context"
	"strconv"
	"strings"
)

// Publish sends a cross-node invalidation message on channel (defaults to EventsChannel()
// when channel is empty). No-op in memory-only mode.
func (c *Cache) Publish(ctx context.Context, channel, payload string) error {
	if !c.Enabled() {
		return nil
	}
	if channel == "" {
		channel = c.EventsChannel()
	}
	return c.rdb.Publish(ctx, channel, payload).Err()
}

// PublishEvent publishes payload to the default EventsChannel() ("sz:events").
func (c *Cache) PublishEvent(ctx context.Context, payload string) error {
	return c.Publish(ctx, c.EventsChannel(), payload)
}

// Subscribe listens on EventsChannel() ("sz:events") in Redis mode until ctx is cancelled.
// It automatically handles L1 session revocation events ("session:revoke:<uid>" and
// "session:revoke_token:<tokenHash>") before invoking handler(channel, payload).
// In memory-only mode, Subscribe returns nil immediately.
func (c *Cache) Subscribe(ctx context.Context, handler func(channel, payload string)) error {
	if !c.Enabled() {
		return nil
	}
	ps := c.rdb.Subscribe(ctx, c.EventsChannel())
	// Confirm subscription is active before returning / entering loop.
	if _, err := ps.Receive(ctx); err != nil {
		_ = ps.Close()
		return err
	}

	ch := ps.Channel()
	go func() {
		defer ps.Close()
		for {
			select {
			case <-ctx.Done():
				return
			case msg, ok := <-ch:
				if !ok {
					return
				}
				c.handleInternalEvent(msg.Payload)
				if handler != nil {
					handler(msg.Channel, msg.Payload)
				}
			}
		}
	}()
	return nil
}

func (c *Cache) handleInternalEvent(payload string) {
	if rest, ok := strings.CutPrefix(payload, "session:revoke:"); ok {
		if uid, err := strconv.ParseInt(rest, 10, 64); err == nil && uid > 0 {
			c.evictL1User(uid)
		}
		return
	}
	if tok, ok := strings.CutPrefix(payload, "session:revoke_token:"); ok && tok != "" {
		c.evictL1Token(tok)
	}
}
