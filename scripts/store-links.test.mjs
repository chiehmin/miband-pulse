import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=dev.cmwang.mibandpulse';
const APP_STORE_URL = 'https://apps.apple.com/app/id6853649802';
const NIGHTLY_APK_URL =
  'https://github.com/chiehmin/miband-pulse/releases/download/nightly/miband-pulse-nightly-android.apk';
const NIGHTLY_IPA_URL =
  'https://github.com/chiehmin/miband-pulse/releases/download/nightly/miband-pulse-nightly-ios-unsigned.ipa';

const USER_FACING_FILES = [
  'site/index.html',
  'site/privacy.html',
  'site/terms.html',
  'site/support.html',
  'scripts/site-guides.mjs',
  'README.md',
  'README.zh-TW.md',
  'README.zh-CN.md',
];

describe('Store & direct download links across landing page and READMEs', () => {
  const siteHtml = readFileSync(join(root, 'site/index.html'), 'utf8');
  const siteSeoJs = readFileSync(join(root, 'scripts/site-seo.mjs'), 'utf8');
  const readmeEn = readFileSync(join(root, 'README.md'), 'utf8');
  const readmeZhTw = readFileSync(join(root, 'README.zh-TW.md'), 'utf8');
  const readmeZhCn = readFileSync(join(root, 'README.zh-CN.md'), 'utf8');

  it('links to the official Google Play and App Store listings across site/index.html, SEO metadata, and all READMEs', () => {
    for (const url of [PLAY_STORE_URL, APP_STORE_URL]) {
      expect(siteHtml).toContain(url);
      expect(siteSeoJs).toContain(url);
      expect(readmeEn).toContain(url);
      expect(readmeZhTw).toContain(url);
      expect(readmeZhCn).toContain(url);
    }
    expect(siteHtml).toContain('id="android-playstore-btn"');
    expect(siteHtml).toContain('id="ios-appstore-btn"');
  });

  it('preserves direct APK and unsigned IPA download links alongside store links', () => {
    expect(siteHtml).toContain('id="android-apk-btn"');
    expect(siteHtml).toContain('__LATEST_APK_URL__');
    expect(siteHtml).toContain('id="ios-ipa-link"');
    expect(siteHtml).toContain('__LATEST_IPA_URL__');
    expect(siteHtml).not.toContain('id="nightly-channel"');
    expect(siteHtml).not.toContain('id="docker-deploy"');
    expect(siteHtml).not.toContain('store-notice');
    expect(siteHtml).not.toContain('store-tag');
    expect(siteHtml).not.toContain('star-callout');
    expect(siteHtml).not.toContain('class="final');
    expect(siteHtml).not.toContain('已上架');
    for (const readme of [readmeEn, readmeZhTw, readmeZhCn]) {
      expect(readme).toContain(NIGHTLY_APK_URL);
      expect(readme).toContain(NIGHTLY_IPA_URL);
    }
  });

  it('keeps AltStore, Obtainium, and legacy sideload guide references removed from public pages, guides, and READMEs', () => {
    for (const relPath of USER_FACING_FILES) {
      const content = readFileSync(join(root, relPath), 'utf8');
      expect(content, `${relPath} must not reference AltStore/Obtainium/ios-sideload`).not.toMatch(
        /altstore|altserver|obtainium|imranr|ios-sideload/i,
      );
      expect(content, `${relPath} must not show stale Coming Soon copy`).not.toMatch(
        /coming soon|上架準備中|上架准备中/i,
      );
      expect(content, `${relPath} must not hardcode a bare 2026 copyright year`).not.toMatch(
        /©\s*2026(?!\s*[–-])/,
      );
    }
  });

  it('omits private testing URLs from public landing page and READMEs', () => {
    for (const relPath of ['site/index.html', 'README.md', 'README.zh-TW.md', 'README.zh-CN.md']) {
      const content = readFileSync(join(root, relPath), 'utf8');
      expect(content, `${relPath} must not expose private Play Internal testing URL`).not.toContain(
        'play.google.com/apps/internaltest',
      );
      expect(content, `${relPath} must not expose TestFlight URL`).not.toContain(
        'testflight.apple.com',
      );
    }
  });
});
