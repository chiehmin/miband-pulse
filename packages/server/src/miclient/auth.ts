import {
  computeClientSign,
  generateDeviceId,
  md5HexUpper,
} from './crypto.js';
import {
  ALL_MI_REGIONS,
  MiCredentials,
  normalizeMiRegion,
} from './types.js';
import { MiDataClient } from './client.js';

export const DEFAULT_SID = 'miothealth';
export const DEFAULT_STS_CALLBACK = 'https://sts-hlth.io.mi.com/healthapp/sts';
export const ACCOUNT_DOMAIN = 'https://account.xiaomi.com';
export const DEFAULT_PASSPORT_UA =
  'APP/com.xiaomi.miwatch.pro APPV/3.49.1 iosPassportSDK/4.2.64 iOS/18.7.8 ' +
  'MK/aVBob25lMTQsMw== DEVT/aVBob25l DEVS/aU9T BRA/QXBwbGU= L/en_US miHSTS';

const XIAOMI_JSON_PREFIX = '&&&START&&&';

export function stripXiaomiJsonPrefix(text: string): string {
  const trimmed = text.trim();
  return trimmed.startsWith(XIAOMI_JSON_PREFIX)
    ? trimmed.slice(XIAOMI_JSON_PREFIX.length).trim()
    : trimmed;
}

export function absAccountUrl(url: string): string {
  return url.startsWith('http://') || url.startsWith('https://')
    ? url
    : `${ACCOUNT_DOMAIN}${url.startsWith('/') ? '' : '/'}${url}`;
}

export function buildBrowserLoginUrl(deviceId?: string): { url: string; deviceId: string } {
  const effectiveDeviceId = deviceId?.trim() || generateDeviceId();
  const params = new URLSearchParams({
    sid: DEFAULT_SID,
    callback: DEFAULT_STS_CALLBACK,
    _locale: 'en',
    d: effectiveDeviceId,
  });
  return {
    url: `${ACCOUNT_DOMAIN}/pass/serviceLogin?${params.toString()}`,
    deviceId: effectiveDeviceId,
  };
}

/**
 * Simple in-memory cookie jar for a single Xiaomi Passport auth flow.
 */
class SimpleCookieJar {
  private readonly cookies = new Map<string, { value: string; domain: string }>();

  set(name: string, value: string, domain = '.xiaomi.com'): void {
    this.cookies.set(`${domain}|${name}`, { value, domain });
  }

  ingestSetCookies(setCookieHeaders: string[], requestHost: string): void {
    for (const raw of setCookieHeaders) {
      const parts = raw.split(';').map((p) => p.trim());
      if (parts.length === 0) continue;
      const eq = parts[0].indexOf('=');
      if (eq <= 0) continue;
      const name = parts[0].slice(0, eq).trim();
      const value = parts[0].slice(eq + 1).trim();
      let domain = requestHost.toLowerCase();
      for (const attr of parts.slice(1)) {
        const lower = attr.toLowerCase();
        if (lower.startsWith('domain=')) {
          domain = attr.slice(7).trim().toLowerCase();
        }
      }
      this.set(name, value, domain);
    }
  }

  headerForHost(host: string): string {
    const h = host.toLowerCase();
    const matched = new Map<string, string>();
    for (const [key, entry] of this.cookies.entries()) {
      const name = key.slice(key.indexOf('|') + 1);
      const d = entry.domain.startsWith('.') ? entry.domain.slice(1) : entry.domain;
      if (h === d || h.endsWith(`.${d}`)) {
        matched.set(name, entry.value);
      }
    }
    return [...matched.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  find(name: string): string | undefined {
    for (const [key, entry] of this.cookies.entries()) {
      const n = key.slice(key.indexOf('|') + 1);
      if (n === name && entry.value) {
        return entry.value;
      }
    }
    return undefined;
  }

  findServiceToken(sid = DEFAULT_SID): string | undefined {
    return this.find(`${sid}_serviceToken`) ?? this.find('serviceToken');
  }
}

function getSetCookies(res: Response): string[] {
  const headers = res.headers as unknown as { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === 'function') {
    return headers.getSetCookie();
  }
  const single = res.headers.get('set-cookie');
  return single ? [single] : [];
}

async function fetchWithJar(
  jar: SimpleCookieJar,
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  const parsed = new URL(url);
  const headers = new Headers(init.headers);
  if (!headers.has('User-Agent')) {
    headers.set('User-Agent', DEFAULT_PASSPORT_UA);
  }
  const cookieHeader = jar.headerForHost(parsed.hostname);
  if (cookieHeader) {
    headers.set('Cookie', cookieHeader);
  }
  const res = await fetch(url, {
    ...init,
    headers,
    redirect: 'manual',
  });
  jar.ingestSetCookies(getSetCookies(res), parsed.hostname);
  return res;
}

function extractRegionFromUrl(url: string): string | null {
  try {
    const u = new URL(url);
    const pUr = u.searchParams.get('p_ur');
    if (pUr) return pUr;
    const host = u.hostname.toLowerCase();
    const match = host.match(/^([a-z0-9]+)\.hlth\.io\.mi\.com$/);
    if (match) return match[1];
    return null;
  } catch {
    return null;
  }
}

async function followStsRedirects(
  jar: SimpleCookieJar,
  startUrl: string,
  maxHops = 10,
): Promise<{ serviceToken: string; region: string; cUserId: string }> {
  let currentUrl = startUrl;
  let region = extractRegionFromUrl(startUrl) ?? '';

  for (let hop = 0; hop < maxHops; hop++) {
    const res = await fetchWithJar(jar, currentUrl, { method: 'GET' });
    const detected = extractRegionFromUrl(currentUrl);
    if (detected && !region) region = detected;

    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      currentUrl = new URL(location, currentUrl).toString();
      const locRegion = extractRegionFromUrl(currentUrl);
      if (locRegion) region = locRegion;
      continue;
    }
    break;
  }

  return {
    serviceToken: jar.findServiceToken(DEFAULT_SID) ?? '',
    region,
    cUserId: jar.find('cUserId') ?? '',
  };
}

export interface PendingLoginChallenge {
  type: 'otp' | 'captcha';
  message: string;
  challengeId: string;
  notificationUrl?: string;
  captchaImageBase64?: string;
}

export type PasswordLoginOutcome =
  | { status: 'success'; credentials: MiCredentials }
  | { status: 'challenge'; challenge: PendingLoginChallenge };

interface PendingSession {
  jar: SimpleCookieJar;
  email: string;
  password: string;
  deviceId: string;
  meta: { sign: string; qs: string; callback: string };
  userId?: string;
  step1Token?: string;
  notificationUrl?: string;
  createdAt: number;
}

const pendingSessions = new Map<string, PendingSession>();

function prunePendingSessions(): void {
  const cutoff = Date.now() - 10 * 60 * 1000;
  for (const [id, session] of pendingSessions.entries()) {
    if (session.createdAt < cutoff) pendingSessions.delete(id);
  }
}

async function fetchMetaLoginData(
  jar: SimpleCookieJar,
  deviceId: string,
): Promise<{ sign: string; qs: string; callback: string }> {
  jar.set('deviceId', deviceId, '.xiaomi.com');
  const url = `${ACCOUNT_DOMAIN}/pass/serviceLogin?sid=${encodeURIComponent(DEFAULT_SID)}&_json=true`;
  const res = await fetchWithJar(jar, url, { method: 'GET' });
  const body = stripXiaomiJsonPrefix(await res.text());
  const obj = JSON.parse(body) as Record<string, unknown>;
  const sign = String(obj._sign ?? '');
  const qs = String(obj.qs ?? `?sid=${DEFAULT_SID}&_json=true`);
  const callback = String(obj.callback ?? DEFAULT_STS_CALLBACK);
  return { sign, qs, callback };
}

async function exchangeAuthObject(
  jar: SimpleCookieJar,
  obj: Record<string, unknown>,
  deviceId: string,
  oldPassToken = '',
  rePassTokenHeader: string | null = null,
): Promise<MiCredentials> {
  const userId = String(obj.userId ?? jar.find('userId') ?? '');
  const ssecurity = String(obj.ssecurity ?? '');
  const nonce = obj.nonce != null ? String(obj.nonce) : '';
  const location = String(obj.location ?? '');
  const bodyPassToken = String(obj.passToken ?? '');
  const cookiePassToken = jar.find('passToken') ?? '';
  let passToken = bodyPassToken || cookiePassToken || oldPassToken;

  if (oldPassToken && bodyPassToken && bodyPassToken !== oldPassToken) {
    const re = (rePassTokenHeader ?? '').trim().toUpperCase();
    if (re && re !== md5HexUpper(oldPassToken)) {
      passToken = oldPassToken;
    }
  }

  if (!location || !ssecurity) {
    throw new Error('Xiaomi login did not return STS location/ssecurity.');
  }

  let stsUrl = absAccountUrl(location);
  if (nonce && !stsUrl.includes('clientSign=')) {
    const sign = encodeURIComponent(computeClientSign(nonce, ssecurity));
    const sep = stsUrl.includes('?') ? '&' : '?';
    stsUrl = `${stsUrl}${sep}clientSign=${sign}&_userIdNeedEncrypt=true`;
  }

  const { serviceToken, region, cUserId } = await followStsRedirects(jar, stsUrl);
  if (!serviceToken) {
    throw new Error('Failed to obtain serviceToken from Xiaomi STS redirect.');
  }

  const credentials: MiCredentials = {
    userId,
    ssecurity,
    serviceToken,
    passToken,
    deviceId,
    region: normalizeMiRegion(region),
    cUserId: String(obj.cUserId ?? cUserId ?? ''),
  };

  return credentials;
}

/**
 * Completes login from a pasted Xiaomi STS redirect URL obtained via Safari/Chrome.
 */
export async function completeFromCallbackUrl(stsCallbackUrl: string): Promise<MiCredentials> {
  const cleaned = stsCallbackUrl
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!cleaned) {
    throw new Error('Empty redirect URL.');
  }

  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error('Invalid URL format. Please paste the full https://sts-hlth.io.mi.com/... URL.');
  }

  if (parsed.hostname.toLowerCase() !== 'sts-hlth.io.mi.com') {
    throw new Error('Redirect URL must start with https://sts-hlth.io.mi.com/.');
  }

  const deviceId =
    parsed.searchParams.get('d') ||
    parsed.searchParams.get('deviceId') ||
    generateDeviceId();
  const regionFromUrl = parsed.searchParams.get('p_ur') ?? '';

  const jar = new SimpleCookieJar();
  jar.set('deviceId', deviceId, '.xiaomi.com');

  const { serviceToken, region, cUserId } = await followStsRedirects(jar, cleaned);
  if (!serviceToken) {
    throw new Error(
      'Could not extract serviceToken from the callback URL. The URL may have already expired — please sign in again and copy the fresh redirect URL immediately.',
    );
  }

  const userId = jar.find('userId') ?? parsed.searchParams.get('u') ?? '';
  const passToken = jar.find('passToken') ?? '';
  const ssecurity = parsed.searchParams.get('ssecurity') ?? jar.find('ssecurity') ?? '';

  if (!ssecurity && passToken && userId) {
    const refreshed = await refreshSession({
      userId,
      ssecurity: '',
      serviceToken,
      passToken,
      deviceId,
      region: normalizeMiRegion(region || regionFromUrl),
      cUserId,
    });
    return refreshed;
  }

  if (!ssecurity) {
    throw new Error(
      'Callback URL succeeded in getting serviceToken, but Xiaomi did not include ssecurity/passToken. Please use email/password login or ensure you copied the complete redirect URL right after signing in.',
    );
  }

  return {
    userId,
    ssecurity,
    serviceToken,
    passToken,
    deviceId,
    region: normalizeMiRegion(region || regionFromUrl),
    cUserId,
  };
}

/**
 * Email/phone + password login directly to Xiaomi Passport.
 */
export async function loginWithPassword(
  email: string,
  password: string,
  existingDeviceId?: string,
  captcha?: { challengeId: string; code: string },
): Promise<PasswordLoginOutcome> {
  prunePendingSessions();

  let jar: SimpleCookieJar;
  let deviceId: string;
  let meta: { sign: string; qs: string; callback: string };
  let effectiveEmail = email.trim();
  let effectivePassword = password;

  if (captcha) {
    const prev = pendingSessions.get(captcha.challengeId);
    if (!prev) {
      throw new Error('Captcha session expired. Please try signing in again.');
    }
    jar = prev.jar;
    deviceId = prev.deviceId;
    meta = prev.meta;
    effectiveEmail = prev.email;
    effectivePassword = prev.password;
    pendingSessions.delete(captcha.challengeId);
  } else {
    jar = new SimpleCookieJar();
    deviceId = existingDeviceId?.trim() || generateDeviceId();
    meta = await fetchMetaLoginData(jar, deviceId);
  }

  const form = new URLSearchParams({
    sid: DEFAULT_SID,
    hash: md5HexUpper(effectivePassword),
    callback: meta.callback,
    qs: meta.qs,
    user: effectiveEmail,
    _json: 'true',
    _locale: 'en',
  });
  if (meta.sign) form.set('_sign', meta.sign);
  if (captcha?.code) form.set('captCode', captcha.code.trim());

  const res = await fetchWithJar(jar, `${ACCOUNT_DOMAIN}/pass/serviceLoginAuth2`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  const obj = JSON.parse(stripXiaomiJsonPrefix(await res.text())) as Record<string, unknown>;
  const code = Number(obj.code ?? -1);

  if (code === 0 && obj.location && obj.ssecurity) {
    const credentials = await exchangeAuthObject(
      jar,
      obj,
      deviceId,
      '',
      res.headers.get('re-pass-token'),
    );
    return { status: 'success', credentials };
  }

  // Captcha required (87001)
  if (obj.captchaUrl) {
    const capUrl = absAccountUrl(String(obj.captchaUrl));
    const imgRes = await fetchWithJar(jar, capUrl, { method: 'GET' });
    const imgBuf = Buffer.from(await imgRes.arrayBuffer());
    const challengeId = generateDeviceId();
    pendingSessions.set(challengeId, {
      jar,
      email: effectiveEmail,
      password: effectivePassword,
      deviceId,
      meta,
      createdAt: Date.now(),
    });
    return {
      status: 'challenge',
      challenge: {
        type: 'captcha',
        challengeId,
        message: 'Xiaomi requires a captcha verification.',
        captchaImageBase64: `data:image/jpeg;base64,${imgBuf.toString('base64')}`,
      },
    };
  }

  // 2FA / Identity verification required
  if (obj.notificationUrl) {
    const challengeId = generateDeviceId();
    pendingSessions.set(challengeId, {
      jar,
      email: effectiveEmail,
      password: effectivePassword,
      deviceId,
      meta,
      userId: obj.userId ? String(obj.userId) : undefined,
      step1Token: jar.find('step1Token'),
      notificationUrl: absAccountUrl(String(obj.notificationUrl)),
      createdAt: Date.now(),
    });
    return {
      status: 'challenge',
      challenge: {
        type: 'otp',
        challengeId,
        notificationUrl: absAccountUrl(String(obj.notificationUrl)),
        message:
          'Xiaomi requested extra account verification. Complete verification via the notification URL or use Browser Callback login.',
      },
    };
  }

  const desc = String(obj.desc ?? obj.description ?? `Xiaomi login failed (code ${code})`);
  throw new Error(desc);
}

/**
 * Refreshes short-lived serviceToken + ssecurity using the long-lived passToken.
 */
export async function refreshSession(current: MiCredentials): Promise<MiCredentials> {
  if (!current.passToken || !current.userId) {
    throw new Error('Cannot refresh Mi session without passToken and userId.');
  }

  const jar = new SimpleCookieJar();
  jar.set('deviceId', current.deviceId || generateDeviceId(), '.xiaomi.com');
  jar.set('userId', current.userId, '.xiaomi.com');
  jar.set('passToken', current.passToken, '.xiaomi.com');

  const params = new URLSearchParams({
    sid: DEFAULT_SID,
    _json: 'true',
  });
  const res = await fetchWithJar(
    jar,
    `${ACCOUNT_DOMAIN}/pass/serviceLogin?${params.toString()}`,
    { method: 'GET' },
  );
  const obj = JSON.parse(stripXiaomiJsonPrefix(await res.text())) as Record<string, unknown>;
  const code = Number(obj.code ?? -1);

  if (code !== 0 || !obj.location || !obj.ssecurity) {
    throw new Error(`Mi session refresh rejected (code ${code}). Please sign in again.`);
  }

  const refreshed = await exchangeAuthObject(
    jar,
    obj,
    current.deviceId,
    current.passToken,
    res.headers.get('re-pass-token'),
  );
  return {
    ...refreshed,
    region: current.region || refreshed.region,
  };
}

/**
 * Probes Mi regional shards to find which server holds the user's latest health data.
 */
export async function discoverRegion(credentials: MiCredentials): Promise<string> {
  const results = await Promise.all(
    ALL_MI_REGIONS.map(async (region) => {
      try {
        const client = new MiDataClient({ ...credentials, region });
        const latest = await client.fetchLatest(['sleep', 'heart_rate', 'steps'], 3);
        const maxTime = latest.reduce((acc, row) => Math.max(acc, row.time || 0), 0);
        return { region, reachable: true, maxTime };
      } catch {
        return { region, reachable: false, maxTime: 0 };
      }
    }),
  );

  const withData = results.filter((r) => r.reachable && r.maxTime > 0);
  if (withData.length > 0) {
    withData.sort((a, b) => b.maxTime - a.maxTime);
    return withData[0].region;
  }

  const loginRegion = normalizeMiRegion(credentials.region);
  const loginReachable = results.find((r) => r.region === loginRegion && r.reachable);
  return loginReachable?.region ?? results.find((r) => r.reachable)?.region ?? loginRegion;
}
