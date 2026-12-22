import { ApiError, apiFetch } from './client';
import type { VaultScope } from './types';

export type SetupDbDriver = 'sqlite' | 'mysql';

export interface SetupCurrentConfig {
  dbDriver: SetupDbDriver;
  sqlitePath?: string;
  mysqlHost?: string;
  mysqlPort?: number;
  mysqlUser?: string;
  mysqlDatabase?: string;
  hasMysqlPassword?: boolean;
  redisEnabled: boolean;
  redisHost?: string;
  redisPort?: number;
  redisDb?: number;
  hasRedisPassword?: boolean;
  allowedOrigins?: string;
  legacyMayuanOrigin?: string;
  legacyXigaiOrigin?: string;
  hasAdmin: boolean;
}

export interface SetupStatusResponse {
  ok: true;
  needsSetup: boolean;
  tokenRequired?: boolean;
  current: SetupCurrentConfig;
}

export interface SetupCheckResult {
  ok: boolean;
  latencyMs?: number;
  message: string;
  hasAdmin?: boolean;
}

export interface SetupTestRequest {
  dbDriver: SetupDbDriver;
  sqlitePath?: string;
  mysqlHost?: string;
  mysqlPort?: number;
  mysqlUser?: string;
  mysqlPassword?: string;
  mysqlDatabase?: string;
  mysqlDsn?: string;
  redisEnabled: boolean;
  redisHost?: string;
  redisPort?: number;
  redisPassword?: string;
  redisDb?: number;
  setupToken?: string;
}

export interface SetupTestResponse {
  ok: boolean;
  db: SetupCheckResult;
  redis: SetupCheckResult;
}

export interface SetupApplyRequest extends SetupTestRequest {
  adminUsername?: string;
  adminPassword?: string;
  initialVaultCode?: string;
  initialVaultScope?: VaultScope;
  allowedOrigins?: string;
  legacyMayuanOrigin?: string;
  legacyXigaiOrigin?: string;
}

export interface SetupApplyResponse {
  ok: true;
  locked: boolean;
  dbDriver: SetupDbDriver;
  redisEnabled: boolean;
  adminCreated: boolean;
  vaultPasscodeCreated?: boolean;
  message: string;
  db?: SetupCheckResult;
  redis?: SetupCheckResult;
}

export function getSetupStatus(signal?: AbortSignal): Promise<SetupStatusResponse> {
  return apiFetch<SetupStatusResponse>('/api/v1/setup/status', {
    method: 'GET',
    signal,
  });
}

/**
 * Tests DB and Redis connectivity. Unlike generic apiFetch, HTTP 200 with `{ ok: false, db, redis }`
 * is returned as a structured SetupTestResponse so the UI can display per-service diagnostics.
 */
export async function testSetupConfig(
  payload: SetupTestRequest,
  signal?: AbortSignal,
): Promise<SetupTestResponse> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), 20_000);
  const onExternalAbort = () => controller.abort();
  signal?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    const res = await fetch('/api/v1/setup/test', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    let data: unknown = null;
    const text = await res.text();
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }

    if (!res.ok) {
      const errObj = (data ?? {}) as { error?: string; message?: string };
      throw new ApiError(
        res.status,
        errObj.error ?? `http_${res.status}`,
        errObj.message ?? (res.status === 404 ? '配置入口已锁定（404）' : `测试失败 (${res.status})`),
      );
    }

    return data as SetupTestResponse;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiError(0, 'timeout', '连接测试超时，请检查主机地址与端口');
    }
    throw new ApiError(0, 'network_error', '无法连接服务端检测接口，请确认服务正在运行');
  } finally {
    globalThis.clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}

export function applySetupConfig(payload: SetupApplyRequest): Promise<SetupApplyResponse> {
  return apiFetch<SetupApplyResponse>('/api/v1/setup/apply', {
    method: 'POST',
    body: payload,
    timeoutMs: 30_000,
  });
}
