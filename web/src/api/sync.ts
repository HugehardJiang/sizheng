import { apiFetch } from './client';
import type {
  LegacyMigrateResponse,
  LegacySource,
  SyncDeltaRequest,
  SyncDeltaResponse,
} from './types';

export function syncCloudDelta(
  payload: SyncDeltaRequest,
  opts?: { keepalive?: boolean; signal?: AbortSignal },
): Promise<SyncDeltaResponse> {
  return apiFetch<SyncDeltaResponse>('/api/v1/sync/delta', {
    method: 'POST',
    body: payload,
    keepalive: opts?.keepalive,
    signal: opts?.signal,
  });
}

export function migrateLegacyByCode(
  source: LegacySource,
  code: string,
): Promise<LegacyMigrateResponse> {
  return apiFetch<LegacyMigrateResponse>('/api/v1/migrate/legacy-code', {
    method: 'POST',
    body: { source, code },
    timeoutMs: 25_000,
  });
}

export function migrateLegacyByJson(
  payload: unknown,
  source?: LegacySource,
): Promise<LegacyMigrateResponse> {
  return apiFetch<LegacyMigrateResponse>('/api/v1/migrate/legacy-json', {
    method: 'POST',
    body: source ? { source, payload } : { payload },
    timeoutMs: 25_000,
  });
}
