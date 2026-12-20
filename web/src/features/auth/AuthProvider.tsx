import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchCurrentUser, logoutAccount, type UserDTO } from '../../api';
import { AuthContext, type AuthContextValue } from './AuthContext';

export interface AuthProviderProps {
  children: React.ReactNode;
}

export const AuthProvider: React.FC<AuthProviderProps> = ({ children }) => {
  const [user, setUser] = useState<UserDTO | null>(null);
  const [loading, setLoading] = useState(true);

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
    try {
      await logoutAccount();
    } finally {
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
    }),
    [user, loading, refreshUser, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};
