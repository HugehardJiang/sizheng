import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchCurrentUser, logoutAccount, type UserDTO } from '../../api';
import { resetLocalUserSessionData } from '../../db';
import { AuthContext, type AuthContextValue } from './AuthContext';

export interface AuthProviderProps {
  children: React.ReactNode;
}

export const AuthProvider: React.FC<AuthProviderProps> = ({ children }) => {
  const [user, setUser] = useState<UserDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const beforeLogoutRef = useRef<(() => Promise<void>) | null>(null);

  const registerBeforeLogout = useCallback((fn: () => Promise<void>) => {
    beforeLogoutRef.current = fn;
    return () => {
      if (beforeLogoutRef.current === fn) {
        beforeLogoutRef.current = null;
      }
    };
  }, []);

  const refreshUser = useCallback(async (): Promise<UserDTO | null> => {
    try {
      const res = await fetchCurrentUser();
      const next = res.authenticated && res.user ? res.user : null;
      setUser(next);
      return next;
    } catch {
      // Offline or backend unavailable: stay cleanly in guest/local mode
      setUser(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchCurrentUser(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setUser(res.authenticated && res.user ? res.user : null);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setUser(null);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, []);

  const logout = useCallback(async () => {
    // Best-effort flush of pending dirty records before invalidating the session cookie.
    const flushFn = beforeLogoutRef.current;
    if (flushFn) {
      try {
        await Promise.race([
          flushFn(),
          new Promise<void>((resolve) => window.setTimeout(resolve, 2500)),
        ]);
      } catch {
        // Never block logout on transient network errors
      }
    }
    try {
      await logoutAccount();
    } catch {
      // Proceed with local cleanup even if server session is already gone
    } finally {
      await resetLocalUserSessionData().catch(() => undefined);
      setUser(null);
    }
  }, []);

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
    [user, loading, refreshUser, logout, registerBeforeLogout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};
