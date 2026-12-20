import { apiFetch } from './client';
import type {
  AuthMeResponse,
  AuthSessionsResponse,
  AuthUserResponse,
  OkResponse,
} from './types';

export interface RegisterRequest {
  username: string;
  password: string;
  displayName?: string;
  email?: string;
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface ChangePasswordRequest {
  currentPassword: string;
  newPassword: string;
}

export function registerAccount(payload: RegisterRequest): Promise<AuthUserResponse> {
  return apiFetch<AuthUserResponse>('/api/v1/auth/register', {
    method: 'POST',
    body: payload,
  });
}

export function loginAccount(payload: LoginRequest): Promise<AuthUserResponse> {
  return apiFetch<AuthUserResponse>('/api/v1/auth/login', {
    method: 'POST',
    body: payload,
  });
}

export function logoutAccount(): Promise<OkResponse> {
  return apiFetch<OkResponse>('/api/v1/auth/logout', {
    method: 'POST',
  });
}

export function fetchCurrentUser(signal?: AbortSignal): Promise<AuthMeResponse> {
  return apiFetch<AuthMeResponse>('/api/v1/auth/me', {
    method: 'GET',
    signal,
  });
}

export function listAuthSessions(signal?: AbortSignal): Promise<AuthSessionsResponse> {
  return apiFetch<AuthSessionsResponse>('/api/v1/auth/sessions', {
    method: 'GET',
    signal,
  });
}

export function revokeAuthSession(sessionId: string): Promise<OkResponse> {
  return apiFetch<OkResponse>(`/api/v1/auth/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
  });
}

export function changeAccountPassword(payload: ChangePasswordRequest): Promise<OkResponse> {
  return apiFetch<OkResponse>('/api/v1/auth/password', {
    method: 'POST',
    body: payload,
  });
}
