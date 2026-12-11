import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  classifyErrorMessage,
  HeartbeatSnapshot,
  installAgeBucket,
  isAnalyticsEnabled,
  setAnalyticsEnabled,
  trackHeartbeat,
  trackMiLoginResult,
  trackSyncFailure,
  UMAMI_ENDPOINT,
  UMAMI_WEBSITE_ID,
} from '../lib/analytics';
import { registerLocalApiAdapter } from '../lib/localAdapter';

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  clear() {
    this.map.clear();
  }
}

type Call = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

function createMockFetch(
  calls: Call[],
  serverClaim?: (n: number) => { instanceId: string; instanceCreatedAt: number; claims: object } | null,
): typeof fetch {
  let claimCount = 0;
  return async function (this: unknown, input, init) {
    if (this !== undefined && this !== globalThis) {
      throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
    }
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    calls.push({ url, headers: (init?.headers as Record<string, string>) ?? {}, body });
    if (url === '/api/telemetry/claim') {
      const res = serverClaim?.(claimCount++) ?? null;
      return res
        ? new Response(JSON.stringify({ ok: true, ...res }), { status: 200 })
        : new Response('{"error":"not found"}', { status: 404 });
    }
    return new Response(JSON.stringify({ cache: 'tok_session_1' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
}

const snapshot: HeartbeatSnapshot = { miConnected: true, miRegion: 'sg', hasWorkouts: true };
const umamiEvents = (calls: Call[]) =>
  calls
    .filter((c) => c.url === UMAMI_ENDPOINT)
    .map((c) => c.body.payload as Record<string, unknown>);

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 10, 4, 0, 0);

function registerAndroid() {
  registerLocalApiAdapter({
    mode: 'mobile',
    platform: 'android',
    ping: async () => ({
      ok: true,
      service: 'miband-pulse',
      authRequired: false,
      hasPasswordAuth: false,
      authenticated: true,
      multiUser: false,
      userCount: 1,
      user: null,
    }),
    request: async () => ({}) as never,
  });
}

describe('Umami cookieless anonymous app analytics', () => {
  const storage = new MemoryStorage();

  beforeEach(() => {
    storage.clear();
    Object.defineProperty(globalThis, 'localStorage', {
      value: storage,
      configurable: true,
      writable: true,
    });
    registerAndroid();
  });

  afterEach(() => {
    registerLocalApiAdapter(null);
  });

  const heartbeat = (fetchImpl: typeof fetch, nowMs: number, token?: string) =>
    trackHeartbeat({
      lang: 'zh-TW',
      theme: 'dark',
      token,
      getSnapshot: async () => snapshot,
      force: true,
      nowMs,
      versionOverride: '0.2.0',
      fetchImpl,
    });

  it('sends install + daily + monthly once with a stable random install UUID and zero PII', async () => {
    const calls: Call[] = [];
    const fetchImpl = createMockFetch(calls);

    expect(await heartbeat(fetchImpl, NOW)).toEqual(['install', 'daily_active', 'monthly_active']);

    const events = umamiEvents(calls);
    expect(events).toHaveLength(4);
    expect(calls[0].headers['x-umami-website-id']).toBe(UMAMI_WEBSITE_ID);
    expect(calls[1].headers['x-umami-cache']).toBe('tok_session_1');

    const id = events[0].id as string;
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(events.every((e) => e.id === id && e.url === '/app/android')).toBe(true);
    expect(events[0].name).toBeUndefined(); // pageview

    expect(events[1]).toMatchObject({
      name: 'install',
      data: { mode: 'mobile', platform: 'android', version: '0.2.0' },
    });
    expect(events[2]).toMatchObject({
      name: 'daily_active',
      data: {
        mode: 'mobile',
        platform: 'android',
        version: '0.2.0',
        lang: 'zh-TW',
        theme: 'dark',
        mi_connected: true,
        mi_region: 'sg',
        has_workouts: true,
        install_age: '0d',
      },
    });
    expect(events[3]).toMatchObject({ name: 'monthly_active' });

    // Same day again: nothing is sent
    calls.length = 0;
    expect(await heartbeat(fetchImpl, NOW + 3_600_000)).toEqual([]);
    expect(calls).toHaveLength(0);

    // Next day: only daily, same install ID, install age advances
    expect(await heartbeat(fetchImpl, NOW + 2 * DAY)).toEqual(['daily_active']);
    const next = umamiEvents(calls);
    expect(next.every((e) => e.id === id)).toBe(true);
    expect((next[1].data as Record<string, unknown>).install_age).toBe('1-7d');
  });

  it('treats devices upgrading from the pre-UUID ping as existing users (no install event)', async () => {
    storage.setItem('miband_pulse_analytics_last_ping_v1', String(NOW - 5 * DAY));
    const calls: Call[] = [];
    expect(await heartbeat(createMockFetch(calls), NOW)).toEqual(['daily_active', 'monthly_active']);
  });

  it('uses the server-issued instance UUID and acks only after Umami accepts', async () => {
    registerLocalApiAdapter(null);
    const instanceId = '11111111-2222-4333-8444-555555555555';
    let ackedDaily = false;
    let blockUmami = true;
    const calls: Call[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      calls.push({ url, headers: (init?.headers as Record<string, string>) ?? {}, body });
      if (url === '/api/telemetry/claim') {
        return new Response(
          JSON.stringify({
            ok: true,
            instanceId,
            instanceCreatedAt: Math.floor((NOW - 40 * DAY) / 1000),
            claims: { install: false, daily: !ackedDaily, monthly: false },
          }),
          { status: 200 },
        );
      }
      if (url === '/api/telemetry/ack') {
        if (body.daily) ackedDaily = true;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (blockUmami) throw new Error('ERR_BLOCKED_BY_CLIENT');
      return new Response(JSON.stringify({ cache: 'tok_session_1' }), { status: 200 });
    };

    // First browser is ad-blocked: Umami fails, so ack is NOT sent
    expect(await heartbeat(fetchImpl, NOW, 'mp_tok')).toEqual([]);
    expect(ackedDaily).toBe(false);
    expect(calls.some((c) => c.url === '/api/telemetry/ack')).toBe(false);

    // Second browser without ad-block succeeds and acks
    calls.length = 0;
    blockUmami = false;
    expect(await heartbeat(fetchImpl, NOW, 'mp_tok')).toEqual(['daily_active']);
    expect(ackedDaily).toBe(true);
    expect(calls[0].url).toBe('/api/telemetry/claim');
    expect(calls[0].headers.Authorization).toBe('Bearer mp_tok');
    const ackCall = calls.find((c) => c.url === '/api/telemetry/ack');
    expect(ackCall?.body).toEqual({ install: false, daily: true, monthly: false });
    const events = umamiEvents(calls);
    expect(events.every((e) => e.id === instanceId && e.url === '/app/server')).toBe(true);
    expect((events[1].data as Record<string, unknown>).install_age).toBe('31d+');

    // Third browser: server says already acked -> nothing sent
    calls.length = 0;
    expect(await heartbeat(fetchImpl, NOW, 'mp_tok')).toEqual([]);
    expect(umamiEvents(calls)).toHaveLength(0);

    // Ad-hoc events reuse the instance ID
    calls.length = 0;
    await trackMiLoginResult(
      { status: 'error', step: 'password', error: new Error('Incorrect password for user@example.com') },
      { force: true, fetchImpl, versionOverride: '0.2.0' },
    );
    const [login] = umamiEvents(calls);
    expect(login.id).toBe(instanceId);
    expect(login).toMatchObject({
      name: 'mi_login_result',
      data: { status: 'error', step: 'password', error_code: 'invalid_credentials', mode: 'server' },
    });
    expect(JSON.stringify(login)).not.toContain('example.com');
  });

  it('reports sync failures as coarse codes, once per code per day', async () => {
    const calls: Call[] = [];
    const fetchImpl = createMockFetch(calls);
    const status = {
      lastSyncAt: 1,
      lastSyncStatus: 'error' as const,
      lastSyncError: 'request to https://sg.hlth.io.mi.com failed: HTTP 429 Too Many Requests',
      lastCounts: null,
    };
    const opts = { force: true, fetchImpl, versionOverride: '0.2.0', nowMs: NOW };
    expect(await trackSyncFailure(status, 'sg', opts)).toBe(true);
    expect(await trackSyncFailure(status, 'sg', opts)).toBe(false);
    expect(await trackSyncFailure({ ...status, lastSyncStatus: 'ok' }, 'sg', opts)).toBe(false);
    const events = umamiEvents(calls);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      name: 'sync_error',
      data: { error_code: 'rate_limited', region: 'sg', platform: 'android' },
    });
  });

  it('buckets install age and classifies errors', () => {
    expect(installAgeBucket(NOW, NOW + 1000)).toBe('0d');
    expect(installAgeBucket(NOW, NOW + 7 * DAY)).toBe('1-7d');
    expect(installAgeBucket(NOW, NOW + 30 * DAY)).toBe('8-30d');
    expect(installAgeBucket(NOW, NOW + 31 * DAY)).toBe('31d+');
    expect(classifyErrorMessage('Failed to fetch')).toBe('network');
    expect(classifyErrorMessage('Invalid verification code')).toBe('otp_invalid');
    expect(classifyErrorMessage('Mi session expired, please log in again')).toBe('auth_expired');
    expect(classifyErrorMessage('')).toBe('other');
  });

  it('respects user opt-out toggle and sends zero requests when disabled', async () => {
    expect(isAnalyticsEnabled()).toBe(true);
    setAnalyticsEnabled(false);
    expect(isAnalyticsEnabled()).toBe(false);

    const calls: Call[] = [];
    const fetchImpl = createMockFetch(calls);
    expect(await heartbeat(fetchImpl, NOW)).toEqual([]);
    expect(
      await trackMiLoginResult({ status: 'success', step: 'otp', region: 'sg' }, { force: true, fetchImpl }),
    ).toBe(false);
    expect(calls).toHaveLength(0);

    setAnalyticsEnabled(true);
    expect(isAnalyticsEnabled()).toBe(true);
  });
});
