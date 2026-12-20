import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as adminApi from '../admin';
import { ApiError, apiFetch, apiFetchWithETag } from '../client';
import { fetchCourseCommentCounts, postQuestionComment } from '../comments';
import { submitErrataReport } from '../errata';
import { migrateLegacyByCode, syncCloudDelta } from '../sync';

describe('API client & endpoint contracts', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('sends credentials same-origin and parses JSON OK responses', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, ackSeq: 12, serverTimeMs: 123, deltas: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await syncCloudDelta({ lastSyncSeq: 5, records: [] });
    expect(res.ackSeq).toBe(12);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v1/sync/delta');
    expect(init.credentials).toBe('same-origin');
    expect(init.method).toBe('POST');
  });

  it('throws typed ApiError with code, message, and retryAfterSec on HTTP errors', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: false,
          error: 'rate_limited',
          message: '操作过于频繁',
          retryAfterSec: 42,
        }),
        {
          status: 429,
          headers: { 'Content-Type': 'application/json', 'Retry-After': '42' },
        },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(apiFetch('/api/v1/vault/unlock', { method: 'POST', body: {} })).rejects.toMatchObject(
      {
        name: 'ApiError',
        status: 429,
        code: 'rate_limited',
        message: '操作过于频繁',
        retryAfterSec: 42,
      },
    );
  });

  it('handles ETag 304 Not Modified cleanly', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(null, {
        status: 304,
        headers: { ETag: '"abc-123"' },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await fetchCourseCommentCounts('mayuan', '"abc-123"');
    expect(res.notModified).toBe(true);
    expect(res.etag).toBe('"abc-123"');
    expect(res.data).toBeUndefined();

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Headers).get('If-None-Match')).toBe('"abc-123"');
  });

  it('returns parsed body and ETag on 200 from apiFetchWithETag', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, courseId: 'xigai', counts: { 'xigai:q1': 3 } }), {
        status: 200,
        headers: { ETag: '"v2"', 'Content-Type': 'application/json' },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await apiFetchWithETag<{ ok: true; counts: Record<string, number> }>(
      '/api/v1/courses/xigai/comment-counts',
    );
    expect(res.notModified).toBe(false);
    expect(res.etag).toBe('"v2"');
    expect(res.data?.counts['xigai:q1']).toBe(3);
  });

  it('properly encodes canonical questionId with colon in comment endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          shadowPending: true,
          comment: {
            id: 1,
            courseId: 'mayuan',
            questionId: 'mayuan:1jikao-ch0-s1-s-001',
            userId: 2,
            username: 'alice',
            displayName: 'Alice',
            role: 'user',
            parentId: null,
            tag: 'distinction',
            content: '注意区分必然与偶然',
            status: 'pending',
            likeCount: 0,
            likedByMe: false,
            isMine: true,
            createdAt: 1700000000000,
          },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await postQuestionComment('mayuan:1jikao-ch0-s1-s-001', {
      courseId: 'mayuan',
      tag: 'distinction',
      content: '注意区分必然与偶然',
    });
    expect(res.shadowPending).toBe(true);
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v1/questions/mayuan%3A1jikao-ch0-s1-s-001/comments');
  });

  it('submits structured errata report and legacy 6-digit code migration', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, report: { id: 9, status: 'open' } }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            source: 'mayuan',
            summary: { recordCount: 10, examCount: 1, noteCount: 2 },
            mergedToCloud: true,
            ackSeq: 4,
            normalized: { records: [], exams: [], notes: [] },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const rep = await submitErrataReport({
      courseId: 'xigai',
      questionId: 'xigai:q1',
      category: 'wrong_answer',
      suggestedAnswer: 'AB',
      detail: '教材原文如此',
    });
    expect(rep.report.id).toBe(9);

    const mig = await migrateLegacyByCode('mayuan', '123456');
    expect(mig.summary.recordCount).toBe(10);
    expect(mig.mergedToCloud).toBe(true);
  });

  it('wraps network failures in ApiError with code network_error', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch')) as unknown as typeof fetch;
    await expect(apiFetch('/api/v1/auth/me')).rejects.toBeInstanceOf(ApiError);
    await expect(apiFetch('/api/v1/auth/me')).rejects.toMatchObject({ code: 'network_error' });
  });

  it('exposes ZERO admin role-elevation functions in web admin API client', () => {
    const exportedKeys = Object.keys(adminApi).map((k) => k.toLowerCase());
    for (const key of exportedKeys) {
      expect(key).not.toContain('role');
      expect(key).not.toContain('promote');
      expect(key).not.toContain('elevate');
    }
  });
});
