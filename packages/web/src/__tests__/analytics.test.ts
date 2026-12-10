import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  isAnalyticsEnabled,
  setAnalyticsEnabled,
  trackAppUsage,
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

describe('Umami cookieless anonymous app analytics', () => {
  const storage = new MemoryStorage();

  beforeEach(() => {
    storage.clear();
    Object.defineProperty(globalThis, 'localStorage', {
      value: storage,
      configurable: true,
      writable: true,
    });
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
  });

  afterEach(() => {
    registerLocalApiAdapter(null);
  });

  it('sends anonymous pageview and app_open event with platform & version and zero PII', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      calls.push({
        url: String(input),
        headers: (init?.headers as Record<string, string>) ?? {},
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      });
      return new Response(JSON.stringify({ cache: 'tok_session_1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const sent = await trackAppUsage({
      lang: 'zh-TW',
      force: true,
      nowMs: 1_765_300_000_000,
      versionOverride: '0.1.2',
      fetchImpl: mockFetch,
    });

    expect(sent).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe(UMAMI_ENDPOINT);
    expect(calls[0].headers['x-umami-website-id']).toBe(UMAMI_WEBSITE_ID);

    const viewPayload = calls[0].body.payload as Record<string, unknown>;
    expect(viewPayload.url).toBe('/app/android');
    expect(viewPayload.website).toBe(UMAMI_WEBSITE_ID);

    expect(calls[1].headers['x-umami-cache']).toBe('tok_session_1');
    const eventPayload = calls[1].body.payload as Record<string, unknown>;
    expect(eventPayload.name).toBe('app_open');
    expect(eventPayload.data).toEqual({
      mode: 'mobile',
      platform: 'android',
      version: '0.1.2',
      lang: 'zh-TW',
    });
  });

  it('respects user opt-out toggle and sends zero requests when disabled', async () => {
    expect(isAnalyticsEnabled()).toBe(true);
    setAnalyticsEnabled(false);
    expect(isAnalyticsEnabled()).toBe(false);

    let called = 0;
    const mockFetch: typeof fetch = async () => {
      called += 1;
      return new Response('{}', { status: 200 });
    };

    const sent = await trackAppUsage({
      lang: 'en',
      force: true,
      versionOverride: '0.1.2',
      fetchImpl: mockFetch,
    });

    expect(sent).toBe(false);
    expect(called).toBe(0);

    setAnalyticsEnabled(true);
    expect(isAnalyticsEnabled()).toBe(true);
  });
});
