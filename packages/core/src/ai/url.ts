import { AI_MAX_BASE_URL_LEN } from './types.js';

const PROFILE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export function isValidAiProfileId(value: unknown): value is string {
  return typeof value === 'string' && PROFILE_ID_RE.test(value);
}

export function normalizeAiProfileId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return PROFILE_ID_RE.test(trimmed) ? trimmed : null;
}

function stripIpv6Brackets(host: string): string {
  if (host.startsWith('[') && host.endsWith(']')) {
    return host.slice(1, -1);
  }
  return host;
}

export function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const m = IPV4_RE.exec(ip);
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  const c = Number(m[3]);
  const d = Number(m[4]);
  if (a > 255 || b > 255 || c > 255 || d > 255) return null;
  return [a, b, c, d];
}

export function isPrivateOrReservedIpv4(octets: [number, number, number, number]): boolean {
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8 ("this network")
  if (a === 10) return true; // RFC 1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF protocol / TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // deprecated 6to4 relay anycast
  if (a === 192 && b === 168) return true; // RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

/**
 * Expands a standard textual IPv6 address (with optional `::` and dotted-quad IPv4 tail)
 * into eight 16-bit groups, returning `null` if not a valid IPv6 literal.
 */
function parseIpv6Groups(raw: string): number[] | null {
  const zoneIdx = raw.indexOf('%');
  const addr = (zoneIdx >= 0 ? raw.slice(0, zoneIdx) : raw).toLowerCase();
  if (!addr.includes(':')) return null;

  let working = addr;
  if (working.includes('.')) {
    const lastColon = working.lastIndexOf(':');
    const octets = parseIpv4Octets(working.slice(lastColon + 1));
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    working = `${working.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = working.split('::');
  if (halves.length > 2) return null;
  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(':');
    const out: number[] = [];
    for (const tok of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
      out.push(parseInt(tok, 16));
    }
    return out;
  };
  const left = parsePart(halves[0]);
  if (!left) return null;
  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }
  const right = parsePart(halves[1]);
  if (!right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = stripIpv6Brackets(rawIp.trim().toLowerCase());
  if (!ip) return true;
  const v4 = parseIpv4Octets(ip);
  if (v4) return isPrivateOrReservedIpv4(v4);

  const groups = parseIpv6Groups(ip);
  if (!groups) return false;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  const allZeroPrefix5 = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  // :: (unspecified) and ::1 (loopback)
  if (allZeroPrefix5 && g5 === 0 && g6 === 0 && (g7 === 0 || g7 === 1)) return true;
  // ::ffff:0:0/96 IPv4-mapped and ::0:0/96 IPv4-compatible
  if (allZeroPrefix5 && (g5 === 0xffff || g5 === 0)) {
    return isPrivateOrReservedIpv4([(g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff, g7 & 0xff]);
  }
  // ::ffff:0:0:0/96 IPv4-translated (RFC 2765)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
    return isPrivateOrReservedIpv4([(g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff, g7 & 0xff]);
  }
  // 64:ff9b::/96 NAT64 well-known prefix & 64:ff9b:1::/48 local-use
  if (g0 === 0x0064 && g1 === 0xff9b) {
    if (g2 === 0x0001) return true;
    if (g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      return isPrivateOrReservedIpv4([(g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff, g7 & 0xff]);
    }
  }
  // 2002::/16 6to4
  if (g0 === 0x2002) {
    return isPrivateOrReservedIpv4([(g1 >> 8) & 0xff, g1 & 0xff, (g2 >> 8) & 0xff, g2 & 0xff]);
  }
  // 2001:0000::/32 Teredo, 2001:0002::/48 benchmarking, 2001:0010::/28 ORCHID, 2001:0020::/28 ORCHIDv2
  if (g0 === 0x2001) {
    if (g1 === 0x0000 || (g1 === 0x0002 && g2 === 0x0000)) return true;
    if ((g1 & 0xfff0) === 0x0010 || (g1 & 0xfff0) === 0x0020) return true;
  }
  // fc00::/7 Unique Local Address
  if ((g0 & 0xfe00) === 0xfc00) return true;
  // fe80::/10 link-local & fec0::/10 deprecated site-local
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true;
  // ff00::/8 multicast
  if ((g0 & 0xff00) === 0xff00) return true;
  // 100::/64 discard-only
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;
  // 2001:db8::/32 documentation
  if (g0 === 0x2001 && g1 === 0x0db8) return true;
  return false;
}

export function isLoopbackIp(rawIp: string): boolean {
  const ip = stripIpv6Brackets(rawIp.trim().toLowerCase());
  const zoneIdx = ip.indexOf('%');
  const bare = zoneIdx >= 0 ? ip.slice(0, zoneIdx) : ip;
  if (!bare) return false;
  const v4 = parseIpv4Octets(bare);
  if (v4) return v4[0] === 127;
  const groups = parseIpv6Groups(bare);
  if (!groups) return false;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0) {
    if (g5 === 0 && g6 === 0 && g7 === 1) return true;
    if (g5 === 0xffff && ((g6 >> 8) & 0xff) === 127) return true;
  }
  return false;
}

export function isLoopbackHostname(rawHost: string): boolean {
  const host = stripIpv6Brackets(rawHost.trim().toLowerCase()).replace(/\.+$/, '');
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host === '::1') return true;
  const v4 = parseIpv4Octets(host);
  return v4 !== null && v4[0] === 127;
}

export function isPrivateOrLocalHostname(rawHost: string): boolean {
  const host = stripIpv6Brackets(rawHost.trim().toLowerCase()).replace(/\.+$/, '');
  if (!host) return true;
  if (isLoopbackHostname(host)) return true;
  if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home.arpa')) {
    return true;
  }
  return isPrivateOrReservedIp(host);
}

export interface ValidateAiBaseUrlOptions {
  allowLocalNetwork?: boolean;
  allowLocalHttp?: boolean;
}

export type ValidateAiBaseUrlResult =
  | { ok: true; normalized: string; origin: string; host: string; hostname: string }
  | { ok: false; error: string };

/**
 * Validates and normalizes a user-configured AI base URL.
 * Rejects embedded credentials, query strings, fragments, non-HTTPS schemes (except
 * explicitly permitted `http://` loopback for local models such as Ollama), and
 * private/local hosts unless `allowLocalNetwork` is enabled.
 */
export function validateAiBaseUrl(
  raw: unknown,
  options: ValidateAiBaseUrlOptions = {},
): ValidateAiBaseUrlResult {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Invalid AI base URL.' };
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > AI_MAX_BASE_URL_LEN) {
    return { ok: false, error: 'Enter a valid HTTPS base URL.' };
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Enter a valid HTTPS base URL.' };
  }
  if (url.username || url.password) {
    return { ok: false, error: 'Base URL must not contain embedded credentials.' };
  }
  if (url.search || url.hash) {
    return { ok: false, error: 'Base URL must not contain query parameters or fragments.' };
  }
  if (!url.hostname) {
    return { ok: false, error: 'Enter a valid HTTPS base URL.' };
  }

  const allowLocalNetwork = options.allowLocalNetwork === true;
  const allowLocalHttp = options.allowLocalHttp === true;
  const isLoopback = isLoopbackHostname(url.hostname);

  if (url.protocol === 'http:') {
    if (!(allowLocalNetwork && allowLocalHttp && isLoopback)) {
      return {
        ok: false,
        error: isLoopback
          ? 'HTTP loopback endpoints require enabling local network access in a supported runtime.'
          : 'AI base URL must use HTTPS.',
      };
    }
  } else if (url.protocol !== 'https:') {
    return { ok: false, error: 'AI base URL must use HTTPS.' };
  }

  if (!allowLocalNetwork && isPrivateOrLocalHostname(url.hostname)) {
    return {
      ok: false,
      error: 'Local and private network endpoints require explicitly enabling local network access.',
    };
  }

  const cleanPath = url.pathname.replace(/\/+$/, '');
  const normalized = `${url.origin}${cleanPath}`;
  return {
    ok: true,
    normalized,
    origin: url.origin,
    host: url.host,
    hostname: url.hostname.toLowerCase(),
  };
}

/** Joins `pathSuffix` onto `normalizedBaseUrl`'s `pathname` without corrupting query strings. */
export function joinAiUrlPath(normalizedBaseUrl: string, pathSuffix: string): string {
  const url = new URL(normalizedBaseUrl);
  const basePath = url.pathname.replace(/\/+$/, '');
  const cleanSuffix = pathSuffix.startsWith('/') ? pathSuffix : `/${pathSuffix}`;
  url.pathname = `${basePath}${cleanSuffix}`;
  return url.toString();
}

export function extractOriginSafe(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return '';
  try {
    return new URL(raw.trim()).origin;
  } catch {
    return '';
  }
}

export function extractHostSafe(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return '';
  try {
    return new URL(raw.trim()).host;
  } catch {
    return '';
  }
}

/** Scrubs API keys, Bearer tokens, and URL credentials from untrusted provider error text. */
export function scrubAiSecrets(
  text: string,
  extraSecrets: ReadonlyArray<string | null | undefined> = [],
): string {
  let out = text;
  for (const secret of extraSecrets) {
    if (!secret) continue;
    const trimmed = secret.trim();
    if (trimmed.length >= 6) {
      out = out.split(trimmed).join('[redacted]');
      const encoded = encodeURIComponent(trimmed);
      if (encoded !== trimmed) {
        out = out.split(encoded).join('[redacted]');
      }
    }
  }
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, '$1[redacted]');
  out = out.replace(/\b((?:x-api-key|x-goog-api-key|api[_-]?key)\s*[:=]\s*)\S+/gi, '$1[redacted]');
  out = out.replace(/\bsk-(?:ant-|proj-|or-v1-)?[A-Za-z0-9_-]{8,}/g, '[redacted]');
  out = out.replace(/\bAIza[A-Za-z0-9_-]{10,}/g, '[redacted]');
  out = out.replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[redacted]@');
  return out;
}
