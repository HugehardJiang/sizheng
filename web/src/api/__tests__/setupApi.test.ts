import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../client';
import { applySetupConfig, getSetupStatus, testSetupConfig } from '../setup';

describe('Setup Wizard API client', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('fetches /api/v1/setup/status with same-origin credentials', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          needsSetup: true,
          current: {
            dbDriver: 'sqlite',
            mysqlHost: '127.0.0.1',
            mysqlPort: 3306,
            mysqlUser: 'sizheng',
            mysqlDatabase: 'sizheng',
            hasMysqlPassword: false,
            redisEnabled: false,
            redisHost: '127.0.0.1',
            redisPort: 6379,
            redisDb: 0,
            hasRedisPassword: false,
            hasAdmin: false,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await getSetupStatus();
    expect(res.needsSetup).toBe(true);
    expect(res.current.dbDriver).toBe('sqlite');
    expect(res.current.hasAdmin).toBe(false);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v1/setup/status');
    expect(init.credentials).toBe('same-origin');
  });

  it('returns structured per-service diagnostics on HTTP 200 { ok: false } from /api/v1/setup/test', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: false,
          db: { ok: false, latencyMs: 12.4, message: 'Access denied for user' },
          redis: { ok: true, latencyMs: 0.7, message: 'PONG' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await testSetupConfig({
      dbDriver: 'mysql',
      mysqlHost: '127.0.0.1',
      mysqlPort: 3306,
      mysqlUser: 'sizheng',
      mysqlPassword: 'bad',
      mysqlDatabase: 'sizheng',
      redisEnabled: true,
      redisHost: '127.0.0.1',
      redisPort: 6379,
      redisDb: 0,
    });
    expect(res.ok).toBe(false);
    expect(res.db.ok).toBe(false);
    expect(res.db.message).toContain('Access denied');
    expect(res.redis.ok).toBe(true);
    expect(res.redis.latencyMs).toBe(0.7);
  });

  it('throws 404 ApiError when setup endpoints are locked', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: false,
          error: 'setup_locked',
          message: '初始化配置已锁定',
        }),
        { status: 404, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(testSetupConfig({ dbDriver: 'sqlite', redisEnabled: false })).rejects.toMatchObject(
      {
        status: 404,
        code: 'setup_locked',
      },
    );
    await expect(getSetupStatus()).rejects.toBeInstanceOf(ApiError);
  });

  it('applies setup config and parses locked + adminCreated flags', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          locked: true,
          dbDriver: 'sqlite',
          redisEnabled: false,
          adminCreated: true,
          vaultPasscodeCreated: false,
          message: '配置已热生效并自动锁定',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await applySetupConfig({
      dbDriver: 'sqlite',
      redisEnabled: false,
      adminUsername: 'admin',
      adminPassword: 'Password123!',
    });
    expect(res.locked).toBe(true);
    expect(res.adminCreated).toBe(true);
    expect(res.dbDriver).toBe('sqlite');
  });
});
