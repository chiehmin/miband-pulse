import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  extractLatestReleaseMeta,
  fetchLatestReleaseMeta,
  normalizeSemver,
} from './fetch-latest-release.mjs';

describe('Latest GitHub release metadata helper', () => {
  it('normalizes semver tags to MAJOR.MINOR.PATCH', () => {
    expect(normalizeSemver('v0.1.3')).toBe('0.1.3');
    expect(normalizeSemver('0.2.0-rc.1')).toBe('0.2.0');
    expect(normalizeSemver('not-a-version')).toBeNull();
  });

  it('extracts latest stable Android APK and iOS IPA direct download links while ignoring drafts and prereleases', () => {
    const meta = extractLatestReleaseMeta([
      {
        tag_name: 'v0.1.3',
        draft: false,
        prerelease: false,
        published_at: '2026-12-10T15:30:00Z',
        html_url: 'https://github.com/chiehmin/miband-pulse/releases/tag/v0.1.3',
        assets: [
          {
            name: 'miband-pulse-0.1.3-android.apk',
            size: 24_000_000,
            browser_download_url:
              'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.3/miband-pulse-0.1.3-android.apk',
          },
          {
            name: 'miband-pulse-0.1.3-ios-unsigned.ipa',
            size: 3_800_000,
            browser_download_url:
              'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.3/miband-pulse-0.1.3-ios-unsigned.ipa',
          },
        ],
      },
      {
        tag_name: 'v0.1.6',
        draft: false,
        prerelease: false,
        published_at: '2026-12-11T07:00:00Z',
        html_url: 'https://github.com/chiehmin/miband-pulse/releases/tag/v0.1.6',
        assets: [
          {
            name: 'miband-pulse-0.1.6-android.apk',
            size: 25_100_000,
            browser_download_url:
              'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.6/miband-pulse-0.1.6-android.apk',
          },
          {
            name: 'miband-pulse-0.1.6-ios-unsigned.ipa',
            size: 3_900_000,
            browser_download_url:
              'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.6/miband-pulse-0.1.6-ios-unsigned.ipa',
          },
        ],
      },
      {
        tag_name: 'v0.1.7',
        draft: true,
        prerelease: false,
        published_at: '2026-12-12T00:00:00Z',
        assets: [
          {
            name: 'miband-pulse-0.1.7-ios-unsigned.ipa',
            size: 4_000_000,
            browser_download_url:
              'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.7/miband-pulse-0.1.7-ios-unsigned.ipa',
          },
        ],
      },
      {
        tag_name: 'v0.2.0-rc.1',
        draft: false,
        prerelease: true,
        published_at: '2026-12-13T00:00:00Z',
        assets: [
          {
            name: 'miband-pulse-0.2.0-rc.1-android.apk',
            size: 26_000_000,
            browser_download_url:
              'https://github.com/chiehmin/miband-pulse/releases/download/v0.2.0-rc.1/miband-pulse-0.2.0-rc.1-android.apk',
          },
        ],
      },
    ]);

    expect(meta.version).toBe('0.1.6');
    expect(meta.apkName).toBe('miband-pulse-0.1.6-android.apk');
    expect(meta.apkUrl).toBe(
      'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.6/miband-pulse-0.1.6-android.apk',
    );
    expect(meta.ipaName).toBe('miband-pulse-0.1.6-ios-unsigned.ipa');
    expect(meta.ipaUrl).toBe(
      'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.6/miband-pulse-0.1.6-ios-unsigned.ipa',
    );
  });

  it('sorts releases safely even when published_at is missing or invalid', () => {
    const meta = extractLatestReleaseMeta([
      {
        tag_name: 'v0.1.1',
        draft: false,
        prerelease: false,
        published_at: '',
        assets: [
          {
            name: 'miband-pulse-0.1.1-android.apk',
            size: 1000,
            browser_download_url:
              'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.1/miband-pulse-0.1.1-android.apk',
          },
        ],
      },
      {
        tag_name: 'v0.1.7',
        draft: false,
        prerelease: false,
        published_at: '2026-12-11T12:00:00Z',
        assets: [
          {
            name: 'miband-pulse-0.1.7-android.apk',
            size: 2000,
            browser_download_url:
              'https://github.com/chiehmin/miband-pulse/releases/download/v0.1.7/miband-pulse-0.1.7-android.apk',
          },
        ],
      },
    ]);
    expect(meta.version).toBe('0.1.7');
    expect(meta.apkVersion).toBe('0.1.7');
  });

  it('falls back cleanly when no releases exist', () => {
    const meta = extractLatestReleaseMeta([]);
    expect(meta.version).toBeNull();
    expect(meta.apkUrl).toBeNull();
    expect(meta.ipaUrl).toBeNull();
    expect(meta.releaseUrl).toBe('https://github.com/chiehmin/miband-pulse/releases/latest');
  });

  it('fails non-zero in strict/CI mode when GitHub Releases API is unreachable', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'latest-release-test-'));
    try {
      const failingFetch = async () => new Response('rate limited', { status: 503 });
      await expect(
        fetchLatestReleaseMeta({
          outputPath: join(dir, 'latest-release.json'),
          fetchImpl: failingFetch,
          strict: true,
          maxAttempts: 1,
        }),
      ).rejects.toThrow(/Refusing to publish empty latest-release\.json/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes latest-release.json in non-strict local mode with fallback URL when API fails', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'latest-release-local-'));
    try {
      const outPath = join(dir, 'latest-release.json');
      const meta = await fetchLatestReleaseMeta({
        outputPath: outPath,
        fetchImpl: async () => new Response('offline', { status: 503 }),
        strict: false,
        maxAttempts: 1,
      });
      expect(meta.version).toBeNull();
      expect(JSON.parse(readFileSync(outPath, 'utf8')).releaseUrl).toBe(
        'https://github.com/chiehmin/miband-pulse/releases/latest',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
