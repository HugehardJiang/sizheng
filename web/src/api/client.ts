export interface ApiErrorPayload {
  ok: false;
  error: string;
  message: string;
  retryAfterSec?: number;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSec?: number;

  constructor(status: number, code: string, message: string, retryAfterSec?: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}

export interface ApiFetchOptions extends Omit<RequestInit, 'body'> {
  body?: unknown;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;

export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const { body, headers, timeoutMs = DEFAULT_TIMEOUT_MS, signal, ...rest } = options;

  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);

  const onExternalAbort = () => controller.abort();
  signal?.addEventListener('abort', onExternalAbort, { once: true });

  const reqHeaders = new Headers(headers);
  if (body !== undefined && !reqHeaders.has('Content-Type')) {
    reqHeaders.set('Content-Type', 'application/json');
  }

  try {
    const res = await fetch(path, {
      ...rest,
      credentials: 'same-origin',
      headers: reqHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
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
      const errObj = (data ?? {}) as Partial<ApiErrorPayload>;
      const retryHeader = res.headers.get('Retry-After');
      const retryAfterSec =
        typeof errObj.retryAfterSec === 'number'
          ? errObj.retryAfterSec
          : retryHeader
            ? Number.parseInt(retryHeader, 10) || undefined
            : undefined;
      throw new ApiError(
        res.status,
        errObj.error ?? `http_${res.status}`,
        errObj.message ?? `请求失败 (${res.status})`,
        retryAfterSec,
      );
    }

    if (data && typeof data === 'object' && (data as { ok?: unknown }).ok === false) {
      const errObj = data as Partial<ApiErrorPayload>;
      throw new ApiError(
        res.status,
        errObj.error ?? 'api_error',
        errObj.message ?? '操作未成功',
        errObj.retryAfterSec,
      );
    }

    return data as T;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiError(0, 'timeout', '请求超时或已取消，请稍后重试');
    }
    throw new ApiError(0, 'network_error', '网络连接异常，请检查网络或服务状态');
  } finally {
    globalThis.clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}

export interface ETagFetchResult<T> {
  notModified: boolean;
  etag?: string;
  data?: T;
}

export async function apiFetchWithETag<T>(
  path: string,
  etag?: string,
  signal?: AbortSignal,
): Promise<ETagFetchResult<T>> {
  const headers = new Headers();
  if (etag) {
    headers.set('If-None-Match', etag);
  }

  const res = await fetch(path, {
    method: 'GET',
    credentials: 'same-origin',
    headers,
    signal,
  });

  if (res.status === 304) {
    return { notModified: true, etag: res.headers.get('ETag') ?? etag };
  }

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    const errObj = (data ?? {}) as Partial<ApiErrorPayload>;
    throw new ApiError(
      res.status,
      errObj.error ?? `http_${res.status}`,
      errObj.message ?? `请求失败 (${res.status})`,
      errObj.retryAfterSec,
    );
  }

  return {
    notModified: false,
    etag: res.headers.get('ETag') ?? undefined,
    data: data as T,
  };
}
