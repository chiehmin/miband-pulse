import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('App Store & Google Play CI/CD workflow contracts', () => {
  it('ships required store release docs, ExportOptions, build scripts, and Info.plist encryption flag', () => {
    for (const rel of [
      'docs/ios-appstore.md',
      'docs/android-playstore.md',
      'packages/mobile/ios/App/ExportOptions.AppStore.plist',
      'packages/mobile/ios/App/App/Info.plist',
    ]) {
      expect(existsSync(join(root, rel)), `missing ${rel}`).toBe(true);
    }

    const infoPlist = readFileSync(join(root, 'packages/mobile/ios/App/App/Info.plist'), 'utf8');
    expect(infoPlist).toMatch(/<key>ITSAppUsesNonExemptEncryption<\/key>\s*<false\/>/);

    const pkgJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    expect(pkgJson.scripts['build:mobile:playstore']).toContain('VITE_DISTRIBUTION_CHANNEL=playstore');
    expect(pkgJson.scripts['build:mobile:appstore']).toContain('VITE_DISTRIBUTION_CHANNEL=appstore');
  });

  it('enforces stable v* tag App Store & Play Store Production Draft jobs in mobile.yml', () => {
    const mobileWorkflow = readFileSync(join(root, '.github/workflows/mobile.yml'), 'utf8');

    // Manual dispatch inputs
    for (const input of [
      'playstore_release:',
      'playstore_draft_upload:',
      'appstore_release:',
      'appstore_upload:',
    ]) {
      expect(mobileWorkflow).toContain(input);
    }

    // Play Store & App Store build gating & artifact naming
    expect(mobileWorkflow).toContain('npm run build:mobile:playstore');
    expect(mobileWorkflow).toContain('npm run build:mobile:appstore');
    expect(mobileWorkflow).toContain('VITE_DISTRIBUTION_CHANNEL: playstore');
    expect(mobileWorkflow).toContain('name: miband-pulse-android-aab');
    expect(mobileWorkflow).toContain('Download Play Store AAB artifact');

    // Stable tag gating (no pre-release '-' tags) controlled by AUTO_STORE_RELEASE
    expect(mobileWorkflow).toContain("vars.AUTO_STORE_RELEASE == 'true'");
    expect(mobileWorkflow).toContain("!contains(github.ref_name, '-')");

    // ios-appstore uses xcode-27 and cleans up .p8 keys unconditionally
    const iosAppstoreIdx = mobileWorkflow.indexOf('\n  ios-appstore:\n');
    const playDraftIdx = mobileWorkflow.indexOf('\n  playstore-draft:\n');
    const releaseIdx = mobileWorkflow.indexOf('\n  release:\n');
    expect(iosAppstoreIdx).toBeGreaterThan(0);
    expect(playDraftIdx).toBeGreaterThan(iosAppstoreIdx);
    expect(releaseIdx).toBeGreaterThan(playDraftIdx);

    const iosAppstoreBlock = mobileWorkflow.slice(iosAppstoreIdx, playDraftIdx);
    expect(iosAppstoreBlock).toContain('runs-on: xcode-27');
    expect(iosAppstoreBlock).toContain('needs: [verify]');
    expect(iosAppstoreBlock).toContain("vars.AUTO_STORE_RELEASE == 'true'");
    expect(iosAppstoreBlock).toContain('xcrun altool --upload-app');
    expect(iosAppstoreBlock).toMatch(/if:\s*always\(\)[\s\S]*AuthKey_\*\.p8/);

    const archiveStart = iosAppstoreBlock.indexOf('xcodebuild archive \\');
    const exportStart = iosAppstoreBlock.indexOf('xcodebuild -exportArchive \\', archiveStart);
    expect(archiveStart).toBeGreaterThan(0);
    expect(exportStart).toBeGreaterThan(archiveStart);
    const mobileArchiveBlock = iosAppstoreBlock.slice(archiveStart, exportStart);
    expect(mobileArchiveBlock).toContain('CODE_SIGNING_ALLOWED=NO');
    expect(mobileArchiveBlock).not.toContain('-allowProvisioningUpdates');
    expect(mobileArchiveBlock).not.toContain('-authenticationKeyPath');

    // playstore-draft runs parallel to release and strictly stages production as draft
    const playDraftBlock = mobileWorkflow.slice(playDraftIdx, releaseIdx);
    expect(playDraftBlock).toContain('needs: [verify, android]');
    expect(playDraftBlock).toContain("vars.AUTO_STORE_RELEASE == 'true'");
    expect(playDraftBlock).toContain('scripts/upload-play-internal.mjs');
    expect(playDraftBlock).toContain('--package-name "dev.cmwang.mibandpulse"');
    expect(playDraftBlock).toContain('--track "production"');
    expect(playDraftBlock).toContain('--status "draft"');
    expect(playDraftBlock).toContain('--allow-production-draft');

    // release job must not depend on ios-appstore or playstore-draft
    const releaseBlock = mobileWorkflow.slice(releaseIdx, mobileWorkflow.indexOf('\n  publish-nightly:\n'));
    expect(releaseBlock).not.toContain('ios-appstore');
    expect(releaseBlock).not.toContain('playstore-draft');
  });

  it('enforces automated nightly TestFlight workflow guards and concurrency isolation', () => {
    const tfWorkflow = readFileSync(
      join(root, '.github/workflows/testflight-nightly.yml'),
      'utf8',
    );
    expect(tfWorkflow).toContain('branches: [main]');
    expect(tfWorkflow).toContain('cancel-in-progress: true');
    expect(tfWorkflow).toContain("format('testflight-nightly-noop-{0}', github.run_id)");
    expect(tfWorkflow).toContain("vars.AUTO_TESTFLIGHT_NIGHTLY == 'true'");
    expect(tfWorkflow).toContain(
      'github.event.workflow_run.head_repository.full_name == github.repository',
    );
    expect(tfWorkflow).toContain('runs-on: xcode-27');
    expect(tfWorkflow).toContain('npm run build:mobile:appstore');
    expect(tfWorkflow).toContain('xcrun altool --upload-app');
    expect(tfWorkflow).toMatch(/if:\s*always\(\)[\s\S]*AuthKey_\*\.p8/);

    const archiveStart = tfWorkflow.indexOf('xcodebuild archive \\');
    const exportStart = tfWorkflow.indexOf('xcodebuild -exportArchive \\', archiveStart);
    expect(archiveStart).toBeGreaterThan(0);
    expect(exportStart).toBeGreaterThan(archiveStart);
    const tfArchiveBlock = tfWorkflow.slice(archiveStart, exportStart);
    expect(tfArchiveBlock).toContain('CODE_SIGNING_ALLOWED=NO');
    expect(tfArchiveBlock).not.toContain('-allowProvisioningUpdates');
    expect(tfArchiveBlock).not.toContain('-authenticationKeyPath');
  });

  it('enforces automated nightly Play Store Internal Testing workflow guards and concurrency isolation', () => {
    const playWorkflow = readFileSync(
      join(root, '.github/workflows/playstore-nightly.yml'),
      'utf8',
    );
    expect(playWorkflow).toContain('branches: [main]');
    expect(playWorkflow).toContain('cancel-in-progress: true');
    expect(playWorkflow).toContain("format('playstore-nightly-noop-{0}', github.run_id)");
    expect(playWorkflow).toContain("vars.AUTO_PLAYSTORE_NIGHTLY == 'true'");
    expect(playWorkflow).toContain(
      'github.event.workflow_run.head_repository.full_name == github.repository',
    );
    expect(playWorkflow).toContain('scripts/upload-play-internal.mjs');
    expect(playWorkflow).toContain('--package-name "dev.cmwang.mibandpulse"');
    expect(playWorkflow).toContain('--track "internal"');
    expect(playWorkflow).toContain('GOOGLE_PLAY_SERVICE_ACCOUNT_JSON');
  });

  it('resolves nightly base versions from scripts/resolve-nightly-version.mjs across all channels', () => {
    expect(existsSync(join(root, 'scripts/resolve-nightly-version.mjs'))).toBe(true);
    const mobileWorkflow = readFileSync(join(root, '.github/workflows/mobile.yml'), 'utf8');
    const mobileMatches = mobileWorkflow.match(/scripts\/resolve-nightly-version\.mjs/g) ?? [];
    // Both android and unsigned ios jobs must share the resolver (publish-nightly inherits ios).
    expect(mobileMatches.length).toBeGreaterThanOrEqual(2);
    expect(mobileWorkflow).toContain('CODE_BASE_VERSION="${NIGHTLY_BASE_VERSION}"');
    expect(mobileWorkflow).toContain('CODE_BASE_VERSION="${BASE_VERSION}"');

    for (const rel of [
      '.github/workflows/testflight-nightly.yml',
      '.github/workflows/playstore-nightly.yml',
      '.github/workflows/ci.yml',
      '.github/workflows/pages.yml',
    ]) {
      const content = readFileSync(join(root, rel), 'utf8');
      expect(content, `${rel} should use scripts/resolve-nightly-version.mjs`).toContain(
        'scripts/resolve-nightly-version.mjs',
      );
    }
  });
});
