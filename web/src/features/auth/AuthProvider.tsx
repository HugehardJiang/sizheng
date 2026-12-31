import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchCurrentUser, logoutAccount, type UserDTO } from '../../api';
import { resetLocalUserSessionData, stashUnsyncedProgressForUser } from '../../db';
import { AuthContext, type AuthContextValue, type LogoutResult } from './AuthContext';

export interface AuthProviderProps {
  children: React.ReactNode;
}

const PENDING_LOGOUT_KEY = 'sizheng_v1_pending_logout';

function isPendingLogoutSet(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(PENDING_LOGOUT_KEY) === '1';
  } catch {
    return false;
  }
}

function setPendingLogoutFlag(pending: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (pending) localStorage.setItem(PENDING_LOGOUT_KEY, '1');
    else localStorage.removeItem(PENDING_LOGOUT_KEY);
  } catch {
    // ignore storage errors
  }
}

export const AuthProvider: React.FC<AuthProviderProps> = ({ children }) => {
  const [user, setUserState] = useState<UserDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const beforeLogoutRef = useRef<(() => Promise<void>) | null>(null);

  const setUser = useCallback((next: UserDTO | null) => {
    if (next !== null) {
      setPendingLogoutFlag(false);
    }
    setUserState(next);
  }, []);

  const registerBeforeLogout = useCallback((fn: () => Promise<void>) => {
    beforeLogoutRef.current = fn;
    return () => {
      if (beforeLogoutRef.current === fn) {
        beforeLogoutRef.current = null;
      }
    };
  }, []);

  const flushPendingLogout = useCallback(async (): Promise<boolean> => {
    if (!isPendingLogoutSet()) return true;
    try {
      await logoutAccount();
      setPendingLogoutFlag(false);
      return true;
    } catch {
      return false;
    }
  }, []);

  const refreshUser = useCallback(async (): Promise<UserDTO | null> => {
    try {
      if (isPendingLogoutSet()) {
        const cleared = await flushPendingLogout();
        if (!cleared) {
          setUserState(null);
          return null;
        }
      }
      const res = await fetchCurrentUser();
      const next = res.authenticated && res.user ? res.user : null;
      setUserState(next);
      return next;
    } catch {
      // Offline or backend unavailable: stay cleanly in guest/local mode
      setUserState(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, [flushPendingLogout]);

  useEffect(() => {
    const controller = new AbortController();
    const run = async () => {
      try {
        if (isPendingLogoutSet()) {
          const cleared = await flushPendingLogout();
          if (!cleared) {
            if (!controller.signal.aborted) setUserState(null);
            return;
          }
        }
        const res = await fetchCurrentUser(controller.signal);
        if (!controller.signal.aborted) {
          setUserState(res.authenticated && res.user ? res.user : null);
        }
      } catch {
        if (!controller.signal.aborted) {
          setUserState(null);
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    };
    void run();

    const onOnline = () => {
      if (isPendingLogoutSet()) {
        void flushPendingLogout();
      }
    };
    window.addEventListener('online', onOnline);
    return () => {
      controller.abort();
      window.removeEventListener('online', onOnline);
    };
  }, [flushPendingLogout]);

  const logout = useCallback(async (): Promise<LogoutResult> => {
    const loggingOutUserId = user?.id ?? null;

    // 1. Wait for any in-flight sync + best-effort flush before invalidating the session cookie.
    const flushFn = beforeLogoutRef.current;
    if (flushFn) {
      try {
        await Promise.race([
          flushFn(),
          new Promise<void>((resolve) => window.setTimeout(resolve, 6000)),
        ]);
      } catch {
        // Unsynced records will be stashed securely under userId below.
      }
    }

    // 2. Seal any remaining unsynced progress into an account-scoped IndexedDB slot.
    let stashedPendingCount = 0;
    if (loggingOutUserId) {
      stashedPendingCount = await stashUnsyncedProgressForUser(loggingOutUserId).catch(() => 0);
    }

    // 3. Revoke server session; if offline/failed, record pending logout so account cannot resurrect on reload.
    let serverRevoked: boolean;
    try {
      await logoutAccount();
      setPendingLogoutFlag(false);
      serverRevoked = true;
    } catch {
      setPendingLogoutFlag(true);
      serverRevoked = false;
    } finally {
      await resetLocalUserSessionData().catch(() => undefined);
      setUserState(null);
    }

    return { serverRevoked, stashedPendingCount };
  }, [user]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading,
      authenticated: user !== null,
      isAdmin: user?.role === 'admin',
      refreshUser,
      setUser,
      logout,
      registerBeforeLogout,
    }),
    [user, loading, refreshUser, setUser, logout, registerBeforeLogout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};
