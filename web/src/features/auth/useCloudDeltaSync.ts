import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiError,
  fetchVaultEntitlements,
  syncCloudDelta,
  type UserDTO,
} from '../../api';
import {
  applyRemoteSyncDeltas,
  buildDeltaPayloadFromQueue,
  buildFullDeltaPayload,
  clearDirtyKeys,
  getDirtyQueue,
  loadSyncMeta,
  onDirtyQueueChange,
  resetLocalUserSessionData,
  saveMultipleVaultKeys,
  saveSyncMeta,
  type DirtyQueueItem,
} from '../../db';
import { type CloudSyncStatus, useAuth } from './AuthContext';

export interface CloudDeltaSyncState {
  status: CloudSyncStatus;
  lastSyncedAt: number | null;
  pendingCount: number;
  error: string | null;
  syncNow: () => Promise<void>;
}

const DEBOUNCE_MS = 3000;

export function useCloudDeltaSync(userOverride?: UserDTO | null): CloudDeltaSyncState {
  const auth = useAuth();
  const user = userOverride !== undefined ? userOverride : auth.user;

  const [status, setStatus] = useState<CloudSyncStatus>(() =>
    typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'idle',
  );
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(
    () => loadSyncMeta().lastSyncedAtMs,
  );
  const [pendingCount, setPendingCount] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const inFlightRef = useRef(false);
  const rerunRequestedRef = useRef(false);
  const debounceTimerRef = useRef<number | null>(null);
  const userRef = useRef<UserDTO | null>(user);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  const runSync = useCallback(async (opts: { fullMerge?: boolean; keepalive?: boolean } = {}) => {
    const activeUser = userRef.current;
    if (!activeUser) return;
    const targetUserId = activeUser.id;

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setStatus('offline');
      return;
    }

    if (inFlightRef.current) {
      rerunRequestedRef.current = true;
      return;
    }

    inFlightRef.current = true;
    setStatus('syncing');
    setError(null);

    try {
      const meta = loadSyncMeta();
      const switchedAccount = meta.userId !== null && meta.userId !== targetUserId;
      let isFirstGuestMerge = false;
      let lastSyncSeq = meta.lastSyncSeq;
      let queuedItems: DirtyQueueItem[] = [];
      const sentTimestamps = new Map<string, number>();
      let payload: ReturnType<typeof buildDeltaPayloadFromQueue>;

      if (switchedAccount) {
        // Account A -> Account B switch without clean logout: wipe A's local state & DEKs first,
        // then pull only B's cloud data so A's data never leaks into B.
        await resetLocalUserSessionData();
        lastSyncSeq = 0;
        payload = {};
      } else {
        isFirstGuestMerge = opts.fullMerge || meta.userId === null || meta.lastSyncSeq <= 0;
        lastSyncSeq = isFirstGuestMerge ? 0 : meta.lastSyncSeq;
        queuedItems = await getDirtyQueue();
        for (const item of queuedItems) {
          sentTimestamps.set(item.key, item.updatedAtMs);
        }
        payload = isFirstGuestMerge
          ? buildFullDeltaPayload()
          : buildDeltaPayloadFromQueue(queuedItems);
      }

      const res = await syncCloudDelta(
        {
          lastSyncSeq,
          ...payload,
        },
        { keepalive: opts.keepalive },
      );

      // Discard stale in-flight response if the user logged out or switched accounts mid-request.
      if (userRef.current?.id !== targetUserId) {
        return;
      }

      // Only clear keys that were not modified again while the sync request was in flight
      if (queuedItems.length > 0) {
        const latestQueue = await getDirtyQueue();
        const keysToClear: string[] = [];
        for (const item of latestQueue) {
          const sentAt = sentTimestamps.get(item.key);
          if (sentAt !== undefined && item.updatedAtMs <= sentAt) {
            keysToClear.push(item.key);
          }
        }
        if (keysToClear.length > 0) {
          await clearDirtyKeys(keysToClear);
        }
      }

      applyRemoteSyncDeltas(res.deltas, res.ackSeq, targetUserId);

      const now = Date.now();
      saveSyncMeta({
        lastSyncSeq: res.ackSeq,
        lastSyncedAtMs: now,
        userId: targetUserId,
      });
      setLastSyncedAt(now);
      setStatus('synced');

      const remaining = await getDirtyQueue().catch(() => []);
      setPendingCount(remaining.length);
    } catch (err) {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setStatus('offline');
      } else {
        setStatus('error');
        setError(err instanceof ApiError ? err.message : '云同步暂时失败，稍后自动重试');
      }
    } finally {
      inFlightRef.current = false;
      if (rerunRequestedRef.current && userRef.current) {
        rerunRequestedRef.current = false;
        window.setTimeout(() => {
          void runSyncRef.current();
        }, 0);
      }
    }
  }, []);

  const runSyncRef = useRef(runSync);
  useEffect(() => {
    runSyncRef.current = runSync;
  }, [runSync]);

  const scheduleDebouncedSync = useCallback(() => {
    if (!userRef.current) return;
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      void runSyncRef.current();
    }, DEBOUNCE_MS);
  }, []);

  // First-login automatic guest progress merge + Vault entitlements restore
  useEffect(() => {
    if (!user) return;
    userRef.current = user;
    const meta = loadSyncMeta();
    const needsFullMerge = meta.userId !== user.id || meta.lastSyncSeq <= 0;

    const timerId = window.setTimeout(() => {
      void runSyncRef.current({ fullMerge: needsFullMerge });
    }, 0);

    const controller = new AbortController();
    const expectedUserId = user.id;
    fetchVaultEntitlements(controller.signal)
      .then((res) => {
        if (
          !controller.signal.aborted &&
          userRef.current?.id === expectedUserId &&
          res.rawKeys &&
          Object.keys(res.rawKeys).length > 0
        ) {
          saveMultipleVaultKeys(res.rawKeys);
        }
      })
      .catch(() => undefined);

    return () => {
      window.clearTimeout(timerId);
      controller.abort();
    };
  }, [user]);

  // Flush pending local changes right before logout invalidates the session cookie
  useEffect(() => {
    const register = auth.registerBeforeLogout;
    if (!register) return undefined;
    return register(async () => {
      if (!userRef.current) return;
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      const meta = loadSyncMeta();
      if (meta.userId !== userRef.current.id) return;
      const queued = await getDirtyQueue().catch(() => []);
      if (queued.length > 0) {
        await runSyncRef.current({ keepalive: true });
      }
    });
  }, [auth.registerBeforeLogout]);

  // Subscribe to local IndexedDB dirty_queue changes
  useEffect(() => {
    let active = true;
    getDirtyQueue()
      .then((items) => {
        if (active) setPendingCount(items.length);
      })
      .catch(() => undefined);

    const unsubscribe = onDirtyQueueChange(() => {
      getDirtyQueue()
        .then((items) => {
          if (active) setPendingCount(items.length);
        })
        .catch(() => undefined);
      scheduleDebouncedSync();
    });

    return () => {
      active = false;
      unsubscribe();
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, [scheduleDebouncedSync]);

  // Flush on visibilitychange / pagehide and recover on online
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    const flushIfDirty = () => {
      if (!userRef.current) return;
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
        void runSyncRef.current({ keepalive: true });
        return;
      }
      void getDirtyQueue().then((items) => {
        if (items.length > 0) {
          void runSyncRef.current({ keepalive: true });
        }
      });
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        flushIfDirty();
      }
    };

    const handlePageHide = () => {
      flushIfDirty();
    };

    const handleOnline = () => {
      if (userRef.current) {
        void runSyncRef.current();
      } else {
        setStatus('idle');
      }
    };

    const handleOffline = () => {
      setStatus('offline');
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const syncNow = useCallback(async () => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    await runSyncRef.current();
  }, []);

  const effectiveStatus: CloudSyncStatus = user ? status : status === 'offline' ? 'offline' : 'idle';
  const effectiveError = user ? error : null;

  return {
    status: effectiveStatus,
    lastSyncedAt,
    pendingCount,
    error: effectiveError,
    syncNow,
  };
}
