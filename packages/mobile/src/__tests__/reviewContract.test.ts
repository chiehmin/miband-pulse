import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');

describe('native in-app store review contract (StoreKit + Google Play In-App Review)', () => {
  it('registers MiReviewPlugin on iOS with StoreKit requestReview and zero entitlements', () => {
    const iosPlugin = read('packages/mobile/ios/App/App/MiReviewPlugin.swift');
    const bridgeVc = read('packages/mobile/ios/App/App/AppBridgeViewController.swift');
    const pbxproj = read('packages/mobile/ios/App/App.xcodeproj/project.pbxproj');

    expect(iosPlugin).toContain('import StoreKit');
    expect(iosPlugin).toContain('public let identifier = "MiReviewPlugin"');
    expect(iosPlugin).toContain('public let jsName = "MiReview"');
    expect(iosPlugin).toContain('name: "requestReview"');
    expect(iosPlugin).toContain('AppStore.requestReview(in: scene)');
    expect(iosPlugin).toContain('SKStoreReviewController.requestReview(in: scene)');
    expect(iosPlugin).toContain('.foregroundActive');

    expect(bridgeVc).toContain('bridge?.registerPluginInstance(MiReviewPlugin())');
    expect(pbxproj).toContain('MiReviewPlugin.swift in Sources');
    expect(pbxproj).toContain('path = MiReviewPlugin.swift;');
    expect(pbxproj).not.toContain('CODE_SIGN_ENTITLEMENTS');
  });

  it('registers MiReviewPlugin on Android with Play Review 2.0.2, lazy init, and zero manifest permissions', () => {
    const androidPlugin = read(
      'packages/mobile/android/app/src/main/java/dev/cmwang/mibandpulse/MiReviewPlugin.java',
    );
    const mainActivity = read(
      'packages/mobile/android/app/src/main/java/dev/cmwang/mibandpulse/MainActivity.java',
    );
    const androidGradle = read('packages/mobile/android/app/build.gradle');
    const manifest = read('packages/mobile/android/app/src/main/AndroidManifest.xml');

    expect(androidGradle).toContain("com.google.android.play:review:2.0.2");
    expect(mainActivity).toContain('registerPlugin(MiReviewPlugin.class);');
    expect(manifest).not.toContain('REVIEW');

    expect(androidPlugin).toContain('@CapacitorPlugin(name = "MiReview")');
    expect(androidPlugin).toContain('public void requestReview(PluginCall call)');
    expect(androidPlugin).toContain('ReviewManagerFactory.create(');
    expect(androidPlugin).toContain('requestReviewFlow()');
    expect(androidPlugin).toContain('launchReviewFlow(');
    expect(androidPlugin).not.toContain('public void load()');
  });

  it('wires the TypeScript bridge and strict channel+platform gate cleanly across mobile and web', () => {
    const mobileReview = read('packages/mobile/src/native/review.ts');
    const mobileMain = read('packages/mobile/src/main.tsx');
    const storeReviewTs = read('packages/web/src/lib/storeReview.ts');
    const rateCardTs = read('packages/web/src/components/settings/RateAppCard.tsx');

    expect(mobileReview).toContain("registerPlugin<MiReviewNativePlugin>('MiReview')");
    expect(mobileReview).not.toContain('@miband-pulse/web');
    expect(mobileMain).toContain('registerStoreReviewAdapter(createNativeStoreReviewAdapter())');
    expect(storeReviewTs).toContain("channel === 'appstore' && platform === 'ios'");
    expect(storeReviewTs).toContain("channel === 'playstore' && platform === 'android'");
    expect(storeReviewTs).toContain('!isSamplePreviewActive()');
    // Manual Settings button links directly to the store review URL, never calling the native API
    expect(rateCardTs).toContain('getStoreReviewUrl()');
    expect(rateCardTs).not.toContain('maybeRequestStoreReview');
    expect(rateCardTs).not.toContain('requestReview(');
  });
});
