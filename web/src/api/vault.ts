import { apiFetch } from './client';
import type { VaultEntitlementsResponse, VaultUnlockResponse } from './types';

export function unlockVaultPasscode(
  passcode: string,
  courseId?: string,
): Promise<VaultUnlockResponse> {
  return apiFetch<VaultUnlockResponse>('/api/v1/vault/unlock', {
    method: 'POST',
    body: courseId ? { passcode, courseId } : { passcode },
  });
}

export function fetchVaultEntitlements(signal?: AbortSignal): Promise<VaultEntitlementsResponse> {
  return apiFetch<VaultEntitlementsResponse>('/api/v1/vault/entitlements', {
    method: 'GET',
    signal,
  });
}
