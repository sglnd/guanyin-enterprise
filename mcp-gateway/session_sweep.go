package main

import (
	"context"
	"sync"
	"time"
)

const sessionSweepBatch = 64

func (g *gateway) sweepSessions(ctx context.Context, store *pgSessions) {
	ticker := time.NewTicker(sessionSweepInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			pruneCtx, cancel := context.WithTimeout(ctx, sessionCleanupTimeout)
			if err := store.pruneExpired(pruneCtx); err != nil && ctx.Err() == nil {
				g.logSessionEvent(logStoreCleanup, policy{}, "gateway_store_expiry_cleanup_failed", 503)
			}
			cancel()
			g.retireSessions(ctx, now, false)
		}
	}
}

// Release idle upstream connections while retaining the persistent identity.
// SSE streams count as in flight until the response body closes.
func (g *gateway) retireSessions(ctx context.Context, now time.Time, shuttingDown bool) {
	type cleanup struct {
		policy        policy
		sid, protocol string
	}
	g.mu.Lock()
	entries := make([]*session, 0, len(g.sessions))
	for _, s := range g.sessions {
		entries = append(entries, s)
	}
	g.mu.Unlock()

	state := g.state.Load()
	pending := make([]cleanup, 0, sessionSweepBatch)
	evicted := 0
	for _, s := range entries {
		if ctx.Err() != nil || evicted >= sessionSweepBatch {
			break
		}
		lock := g.sessionKey(s.record.ID)
		if !lock.TryLock() {
			continue
		}
		s.mu.Lock()
		idle := g.sessionStore != nil && (shuttingDown || now.Sub(s.lastUsed) >= sessionIdleTimeout)
		eligible := !s.closed && s.inFlight == 0 && (idle || !now.Before(s.record.Expires))
		if eligible {
			s.closed = true
			if state != nil && s.upstream != "" {
				p, bound := state.Policies[s.record.Owner]
				if bound && fingerprint(p) == s.record.Fingerprint {
					pending = append(pending, cleanup{p, s.upstream, s.protocol})
				}
			}
		}
		s.mu.Unlock()
		if eligible {
			g.removeCachedSession(s)
			evicted++
		}
		lock.Unlock()
	}
	reason := "idle"
	if shuttingDown {
		reason = "shutdown"
	}
	const parallel = 4
	var workers sync.WaitGroup
	for i := 0; i < min(parallel, len(pending)); i++ {
		workers.Go(func() {
			for j := i; j < len(pending) && ctx.Err() == nil; j += parallel {
				item := pending[j]
				g.deleteUpstream(ctx, item.policy, item.sid, item.protocol, reason)
			}
		})
	}
	workers.Wait()
}
