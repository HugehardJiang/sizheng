import type { BackupPayload } from '../types';
import { validateAndParseBackup } from './storage';

export class CloudSyncError extends Error {
  readonly code: string;
  readonly retryAfterSec?: number;

  constructor(code: string, message: string, retryAfterSec?: number) {
    super(message);
    this.name = 'CloudSyncError';
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}

export interface CloudSyncUploadResult {
  code: string;
  ttlSec: number;
  expiresAt: number;
  compressedBytes: number;
  recordCount: number;
  examCount: number;
  noteCount: number;
}

function isFileProtocol(): boolean {
  return typeof window !== 'undefined' && window.location.protocol === 'file:';
}

async function parseErrorResponse(res: Response, fallbackMsg: string): Promise<CloudSyncError> {
  let code = `http_${res.status}`;
  let message = fallbackMsg;
  let retryAfterSec: number | undefined;

  const retryHdr = res.headers.get('Retry-After');
  if (retryHdr && /^\d+$/.test(retryHdr.trim())) {
    retryAfterSec = Number(retryHdr.trim());
  }

  try {
    const data = (await res.json()) as {
      error?: unknown;
      message?: unknown;
      retryAfterSec?: unknown;
    };
    if (typeof data.error === 'string' && data.error) code = data.error;
    if (typeof data.message === 'string' && data.message) message = data.message;
    if (typeof data.retryAfterSec === 'number' && data.retryAfterSec > 0) {
      retryAfterSec = Math.ceil(data.retryAfterSec);
    }
  } catch {
    // keep defaults
  }

  if (res.status === 413 && message === fallbackMsg) {
    message = '本地进度体积超过云端同步上限，请改用账号云同步或本地 JSON 备份导出。';
  }
  return new CloudSyncError(code, message, retryAfterSec);
}

export async function uploadCloudSync(payload: BackupPayload): Promise<CloudSyncUploadResult> {
  if (isFileProtocol()) {
    throw new CloudSyncError(
      'offline',
      '当前为本地单文件离线打开模式，请访问在线站点使用云端同步。',
    );
  }

  let res: Response;
  try {
    res = await fetch('/api/v1/sync/ephemeral/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(payload),
    });
  } catch {
    throw new CloudSyncError('network_error', '无法连接云端同步服务，请检查网络后重试。');
  }

  if (!res.ok) {
    throw await parseErrorResponse(res, '上传至云端失败，请稍后重试。');
  }

  const data = (await res.json()) as Partial<CloudSyncUploadResult> & { ok?: boolean };
  if (!data.ok || typeof data.code !== 'string' || !/^\d{6}$/.test(data.code)) {
    throw new CloudSyncError('invalid_response', '云端返回同步码异常，请稍后重试。');
  }

  return {
    code: data.code,
    ttlSec: typeof data.ttlSec === 'number' ? data.ttlSec : 60,
    expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : Date.now() + 60_000,
    compressedBytes: typeof data.compressedBytes === 'number' ? data.compressedBytes : 0,
    recordCount:
      typeof data.recordCount === 'number' ? data.recordCount : Object.keys(payload.records).length,
    examCount: typeof data.examCount === 'number' ? data.examCount : payload.examHistory.length,
    noteCount:
      typeof data.noteCount === 'number' ? data.noteCount : Object.keys(payload.customNotes).length,
  };
}

export async function downloadCloudSync(rawCode: string): Promise<BackupPayload> {
  const code = rawCode.trim();
  if (!/^\d{6}$/.test(code)) {
    throw new CloudSyncError('invalid_code', '请输入完整的 6 位数字同步码。');
  }
  if (isFileProtocol()) {
    throw new CloudSyncError(
      'offline',
      '当前为本地单文件离线打开模式，请访问在线站点使用云端同步。',
    );
  }

  let res: Response;
  try {
    res = await fetch('/api/v1/sync/ephemeral/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ code }),
    });
  } catch {
    throw new CloudSyncError('network_error', '无法连接云端同步服务，请检查网络后重试。');
  }

  if (!res.ok) {
    throw await parseErrorResponse(res, '同步码不存在、已被使用或已过期失效。');
  }

  const data = (await res.json()) as { ok?: boolean; payload?: unknown };
  if (!data.ok || !data.payload) {
    throw new CloudSyncError('invalid_response', '云端返回进度数据无效。');
  }

  return validateAndParseBackup(JSON.stringify(data.payload));
}
