import { createContext, useContext } from 'react';
import type { UserDTO } from '../../api';

export type CloudSyncStatus = 'idle' | 'syncing' | 'synced' | 'error' | 'offline';

export interface LogoutResult {
  serverRevoked: boolean;
  stashedPendingCount: number;
}

export interface AuthContextValue {
  user: UserDTO | null;
  loading: boolean;
  authenticated: boolean;
  isAdmin: boolean;
  refreshUser: () => Promise<UserDTO | null>;
  setUser: (user: UserDTO | null) => void;
  logout: () => Promise<LogoutResult>;
  registerBeforeLogout: (fn: () => Promise<void>) => () => void;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
