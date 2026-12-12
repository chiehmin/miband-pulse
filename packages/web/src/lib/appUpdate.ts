import { getLocalApiAdapter, MobilePlatform } from './localAdapter';

export const GITHUB_LATEST_RELEASE_API =
  'https://api.github.com/repos/chiehmin/miband-pulse/releases/latest';
export const GITHUB_RELEASES_URL = 'https://github.com/chiehmin/miband-pulse/releases';
export const AUTO_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;

const CACHE_KEY = 'miband_pulse_update_cache_v2';
const DISMISSED_KEY = 'miband_pulse_update_dismissed_v1';
const REQUEST_TIMEOUT_MS = 8_000;

export interface ReleaseInfo {
  version: string;
  tagName: string;
  releaseUrl: string;
  apkUrl: string | null;
  apkName: string | null;
  apkSizeBytes: number | null;
  ipaUrl: string | null;
  ipaName: string | null;
  ipaSizeBytes: number | null;
  publishedAt: string | null;
  notes: string;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latest: ReleaseInfo;
  hasUpdate: boolean;
  checkedAt: number;
  fromCache: boolean;
}

interface CachedReleaseEntry {
  checkedAt: number;
  latest: ReleaseInfo;
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[] | null;
}

function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = raw.trim().replace(/^[vV]/, '').split('+')[0];
  if (!cleaned) return null;
  const dashIdx = cleaned.indexOf('-');
  const corePart = dashIdx >= 0 ? cleaned.slice(0, dashIdx) : cleaned;
  const prePart = dashIdx >= 0 ? cleaned.slice(dashIdx + 1) : '';
  const nums = corePart.split('.');
  if (nums.length < 1 || nums.length > 3) return null;
  const major = Number(nums[0]);
  const minor = nums[1] !== undefined ? Number(nums[1]) : 0;
  const patch = nums[2] !== undefined ? Number(nums[2]) : 0;
  if (!Number.isInteger(major) || !Number.isInteger(minor) || !Number.isInteger(patch)) {
    return null;
  }
  if (major < 0 || minor < 0 || patch < 0) return null;
  return {
    major,
    minor,
    patch,
    prerelease: prePart ? prePart.split('.') : null,
  };
}

/**
 * Compares two SemVer version strings (`a` vs `b`).
 * Returns `> 0` if `a > b`, `0` if equal, `< 0` if `a < b`.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;

  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;

  if (pa.prerelease === null && pb.prerelease === null) return 0;
  if (pa.prerelease === null) return 1; // stable > prerelease
  if (pb.prerelease === null) return -1;

  const maxLen = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < maxLen; i++) {
    const idA = pa.prerelease[i];
    const idB = pb.prerelease[i];
    if (idA === undefined) return -1;
    if (idB === undefined) return 1;
    if (idA === idB) continue;
    const numA = /^\d+$/.test(idA) ? Number(idA) : null;
    const numB = /^\d+$/.test(idB) ? Number(idB) : null;
    if (numA !== null && numB !== null) return numA - numB;
    if (numA !== null) return -1;
    if (numB !== null) return 1;
    return idA < idB ? -1 : 1;
  }
  return 0;
}

function isTrustedGitHubUrl(url: unknown): url is string {
  return typeof url === 'string' && /^https:\/\/github\.com\/chiehmin\/miband-pulse\//i.test(url);
}

function findTrustedAsset(
  assets: unknown[],
  extension: '.apk' | '.ipa',
): { name: string; url: string; sizeBytes: number | null } | null {
  const match = assets.find(
    (item): item is Record<string, unknown> =>
      Boolean(item) &&
      typeof item === 'object' &&
      typeof (item as Record<string, unknown>).name === 'string' &&
      ((item as Record<string, unknown>).name as string).toLowerCase().endsWith(extension) &&
      isTrustedGitHubUrl((item as Record<string, unknown>).browser_download_url),
  );
  if (!match) return null;
  return {
    name: match.name as string,
    url: match.browser_download_url as string,
    sizeBytes: typeof match.size === 'number' && match.size > 0 ? match.size : null,
  };
}

export function parseGitHubRelease(payload: unknown): ReleaseInfo | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as Record<string, unknown>;
  const tagName = typeof obj.tag_name === 'string' ? obj.tag_name.trim() : '';
  if (!tagName) return null;
  const version = tagName.replace(/^[vV]/, '');
  if (!parseSemver(version)) return null;

  const releaseUrl = isTrustedGitHubUrl(obj.html_url)
    ? obj.html_url
    : `${GITHUB_RELEASES_URL}/tag/${encodeURIComponent(tagName)}`;

  const assets = Array.isArray(obj.assets) ? obj.assets : [];
  const apkAsset = findTrustedAsset(assets, '.apk');
  const ipaAsset = findTrustedAsset(assets, '.ipa');

  return {
    version,
    tagName,
    releaseUrl,
    apkUrl: apkAsset?.url ?? null,
    apkName: apkAsset?.name ?? null,
    apkSizeBytes: apkAsset?.sizeBytes ?? null,
    ipaUrl: ipaAsset?.url ?? null,
    ipaName: ipaAsset?.name ?? null,
    ipaSizeBytes: ipaAsset?.sizeBytes ?? null,
    publishedAt: typeof obj.published_at === 'string' ? obj.published_at : null,
    notes: typeof obj.body === 'string' ? obj.body.trim() : '',
  };
}

export function formatApkSize(bytes: number | null): string | null {
  if (!bytes || bytes <= 0) return null;
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1)} MB`;
}

export function resolveUpdateDownloadUrl(
  latest: ReleaseInfo,
  platform?: MobilePlatform | null,
): string {
  if (platform === 'android' && latest.apkUrl) {
    return latest.apkUrl;
  }
  if (platform === 'ios' && latest.ipaUrl) {
    return latest.ipaUrl;
  }
  return latest.releaseUrl;
}

export function resolveUpdateAssetSizeBytes(
  latest: ReleaseInfo,
  platform?: MobilePlatform | null,
): number | null {
  if (platform === 'ios') {
    return latest.ipaSizeBytes ?? null;
  }
  if (platform === 'android') {
    return latest.apkSizeBytes ?? null;
  }
  return null;
}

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

export function isUpdateDismissed(version: string): boolean {
  return readStorage(DISMISSED_KEY) === version;
}

export function dismissUpdateVersion(version: string): void {
  writeStorage(DISMISSED_KEY, version);
}

function readCache(): CachedReleaseEntry | null {
  const raw = readStorage(CACHE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as CachedReleaseEntry;
    if (
      typeof parsed?.checkedAt === 'number' &&
      parsed.latest &&
      typeof parsed.latest.version === 'string' &&
      isTrustedGitHubUrl(parsed.latest.releaseUrl)
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function isNightlyVersion(version: string): boolean {
  return /-nightly(?:\+|$)/i.test(version.trim());
}

/**
 * Returns true when `latestStable` is newer than `currentVersion`.
 * Nightly builds (`X.Y.Z-nightly+<sha>`) are ahead of stable `X.Y.Z`, so they
 * only report an update when a strictly newer stable release (`> X.Y.Z`) ships.
 */
export function hasStableUpdate(latestStable: string, currentVersion: string): boolean {
  if (isNightlyVersion(currentVersion)) {
    const baseCurrent = currentVersion.trim().replace(/^[vV]/, '').split(/[-+]/)[0];
    return compareSemver(latestStable, baseCurrent) > 0;
  }
  return compareSemver(latestStable, currentVersion) > 0;
}

export async function getCurrentAppVersion(): Promise<string> {
  const envVer =
    typeof import.meta !== 'undefined' && import.meta.env?.VITE_APP_VERSION
      ? String(import.meta.env.VITE_APP_VERSION).trim()
      : '';
  // Nightly builds embed `X.Y.Z-nightly+<sha>` in VITE_APP_VERSION while native
  // manifests stay SemVer-clean (`X.Y.Z`) for iOS CFBundleShortVersionString / AltStore.
  if (envVer && isNightlyVersion(envVer)) {
    return envVer;
  }
  const adapter = getLocalApiAdapter();
  if (adapter?.getAppVersion) {
    try {
      const nativeVer = (await adapter.getAppVersion()).trim();
      if (nativeVer) return nativeVer;
    } catch {
      // fall through to build version
    }
  }
  return envVer || '0.2.1';
}

export function getCachedUpdateResult(currentVersion: string): UpdateCheckResult | null {
  const cached = readCache();
  if (!cached) return null;
  return {
    currentVersion,
    latest: cached.latest,
    hasUpdate: hasStableUpdate(cached.latest.version, currentVersion),
    checkedAt: cached.checkedAt,
    fromCache: true,
  };
}

export async function checkForAppUpdate(options?: {
  force?: boolean;
  currentVersionOverride?: string;
  fetchImpl?: typeof fetch;
  nowMs?: number;
}): Promise<UpdateCheckResult> {
  const nowMs = options?.nowMs ?? Date.now();
  const currentVersion = options?.currentVersionOverride ?? (await getCurrentAppVersion());

  if (!options?.force) {
    const cached = readCache();
    if (cached && nowMs - cached.checkedAt < AUTO_CHECK_INTERVAL_MS) {
      return {
        currentVersion,
        latest: cached.latest,
        hasUpdate: hasStableUpdate(cached.latest.version, currentVersion),
        checkedAt: cached.checkedAt,
        fromCache: true,
      };
    }
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetchFn(GITHUB_LATEST_RELEASE_API, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`GitHub release check failed (HTTP ${res.status})`);
    }
    const payload = (await res.json()) as unknown;
    const latest = parseGitHubRelease(payload);
    if (!latest) {
      throw new Error('Could not parse latest release metadata');
    }

    writeStorage(CACHE_KEY, JSON.stringify({ checkedAt: nowMs, latest } satisfies CachedReleaseEntry));

    return {
      currentVersion,
      latest,
      hasUpdate: hasStableUpdate(latest.version, currentVersion),
      checkedAt: nowMs,
      fromCache: false,
    };
  } finally {
    clearTimeout(timer);
  }
}
