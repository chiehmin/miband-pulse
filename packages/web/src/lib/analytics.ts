import { getCurrentAppVersion } from './appUpdate';
import { IS_DEMO_MODE } from './demoData';
import { Lang } from './i18n';
import { getLocalApiAdapter } from './localAdapter';

export const UMAMI_ENDPOINT = 'https://gateway.umami.is/api/send';
export const UMAMI_WEBSITE_ID = 'ce747077-7657-4d7a-bb01-34db0f8cce28';
export const UMAMI_HOSTNAME = 'chiehmin.github.io';
export const ANALYTICS_THROTTLE_MS = 30 * 60 * 1000;

const OPT_OUT_KEY = 'miband_pulse_analytics_opt_out_v1';
const LAST_PING_KEY = 'miband_pulse_analytics_last_ping_v1';

function readStorage(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value);
    }
  } catch {
    // ignore storage errors
  }
}

function removeStorage(key: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key);
    }
  } catch {
    // ignore storage errors
  }
}

export function isAnalyticsBuildEnabled(): boolean {
  return !(
    typeof import.meta !== 'undefined' &&
    import.meta.env?.VITE_DISABLE_ANALYTICS === 'true'
  );
}

export function isAnalyticsEnabled(): boolean {
  if (!isAnalyticsBuildEnabled()) return false;
  return readStorage(OPT_OUT_KEY) !== '1';
}

export function setAnalyticsEnabled(enabled: boolean): void {
  if (enabled) {
    removeStorage(OPT_OUT_KEY);
  } else {
    writeStorage(OPT_OUT_KEY, '1');
  }
}

export function resolveAnalyticsContext(): {
  mode: 'demo' | 'mobile' | 'server';
  platform: 'android' | 'ios' | 'web';
  url: string;
} {
  if (IS_DEMO_MODE) {
    return { mode: 'demo', platform: 'web', url: '/miband-pulse/demo/' };
  }
  const adapter = getLocalApiAdapter();
  if (adapter) {
    const platform = adapter.platform;
    const url =
      platform === 'android'
        ? '/app/android'
        : platform === 'ios'
          ? '/app/ios'
          : '/app/mobile-web';
    return { mode: 'mobile', platform, url };
  }
  return { mode: 'server', platform: 'web', url: '/app/server' };
}

/**
 * Sends a minimal, cookieless anonymous launch heartbeat to Umami Cloud via its
 * collector endpoint (without loading any third-party JavaScript inside the app).
 * Only records platform, mode, app version, and UI language — never any Xiaomi
 * identifiers or health telemetry.
 */
export async function trackAppUsage(options: {
  lang: Lang;
  force?: boolean;
  nowMs?: number;
  versionOverride?: string;
  fetchImpl?: typeof fetch;
}): Promise<boolean> {
  if (!isAnalyticsEnabled()) return false;

  const isProd =
    typeof import.meta !== 'undefined' && Boolean(import.meta.env?.PROD);
  if (!options.force && !isProd) return false;

  const nowMs = options.nowMs ?? Date.now();
  if (!options.force) {
    const lastPing = Number(readStorage(LAST_PING_KEY) ?? 0);
    if (Number.isFinite(lastPing) && lastPing > 0 && nowMs - lastPing < ANALYTICS_THROTTLE_MS) {
      return false;
    }
  }

  const version = options.versionOverride ?? (await getCurrentAppVersion());
  const ctx = resolveAnalyticsContext();
  const screenSize =
    typeof window !== 'undefined' && window.screen
      ? `${window.screen.width}x${window.screen.height}`
      : '0x0';
  const language =
    typeof navigator !== 'undefined' && navigator.language
      ? navigator.language
      : options.lang;

  const basePayload = {
    website: UMAMI_WEBSITE_ID,
    hostname: UMAMI_HOSTNAME,
    url: ctx.url,
    title: `MiBand Pulse (${ctx.mode})`,
    language,
    screen: screenSize,
    referrer: '',
  };

  const fetchFn = options.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-umami-website-id': UMAMI_WEBSITE_ID,
    'x-umami-hostname': UMAMI_HOSTNAME,
  };

  try {
    // 1. Pageview so Umami Visitors / Pages / Devices graphs populate cleanly
    const viewRes = await fetchFn(UMAMI_ENDPOINT, {
      method: 'POST',
      keepalive: true,
      credentials: 'omit',
      headers,
      body: JSON.stringify({ type: 'event', payload: basePayload }),
    });
    if (!viewRes.ok) return false;

    let cacheToken: string | undefined;
    try {
      const parsed = (await viewRes.json()) as { cache?: string; disabled?: boolean };
      if (parsed?.disabled) return false;
      if (typeof parsed?.cache === 'string') {
        cacheToken = parsed.cache;
      }
    } catch {
      // ignore non-JSON body
    }

    // 2. Named event with anonymous version/platform metadata (reusing session cache token)
    await fetchFn(UMAMI_ENDPOINT, {
      method: 'POST',
      keepalive: true,
      credentials: 'omit',
      headers: cacheToken ? { ...headers, 'x-umami-cache': cacheToken } : headers,
      body: JSON.stringify({
        type: 'event',
        payload: {
          ...basePayload,
          name: 'app_open',
          data: {
            mode: ctx.mode,
            platform: ctx.platform,
            version,
            lang: options.lang,
          },
        },
      }),
    });

    writeStorage(LAST_PING_KEY, String(nowMs));
    return true;
  } catch {
    return false;
  }
}
