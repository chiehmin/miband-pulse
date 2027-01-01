import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');

describe('native consumable tip jar billing contract (StoreKit 2 + Google Play Billing 9.x)', () => {
  it('registers MiBillingPlugin on iOS with StoreKit 2 and zero entitlements', () => {
    const iosPlugin = read('packages/mobile/ios/App/App/MiBillingPlugin.swift');
    const bridgeVc = read('packages/mobile/ios/App/App/AppBridgeViewController.swift');
    const pbxproj = read('packages/mobile/ios/App/App.xcodeproj/project.pbxproj');

    expect(iosPlugin).toContain('import StoreKit');
    expect(iosPlugin).toContain('public let identifier = "MiBillingPlugin"');
    expect(iosPlugin).toContain('public let jsName = "MiBilling"');
    expect(iosPlugin).toContain('name: "getTipProducts"');
    expect(iosPlugin).toContain('name: "purchaseTip"');
    expect(iosPlugin).toContain('dev.cmwang.mibandpulse.tip.');
    expect(iosPlugin).toContain('Transaction.updates');
    expect(iosPlugin).toContain('Transaction.unfinished');
    expect(iosPlugin).toContain('product.type == .consumable');
    expect(iosPlugin).toContain('startBillingTransactionObserverIfNeeded()');
    expect(iosPlugin).not.toContain('minptt');

    expect(bridgeVc).toContain('bridge?.registerPluginInstance(MiBillingPlugin())');
    expect(pbxproj).toContain('MiBillingPlugin.swift in Sources');
    expect(pbxproj).toContain('path = MiBillingPlugin.swift;');
    expect(pbxproj).not.toContain('CODE_SIGN_ENTITLEMENTS');
  });

  it('registers MiBillingPlugin on Android with Play Billing 9.2.1 and reconnection/consumption hardening', () => {
    const androidPlugin = read(
      'packages/mobile/android/app/src/main/java/dev/cmwang/mibandpulse/MiBillingPlugin.java',
    );
    const androidBilling = read(
      'packages/mobile/android/app/src/main/java/dev/cmwang/mibandpulse/MiBillingManager.java',
    );
    const mainActivity = read(
      'packages/mobile/android/app/src/main/java/dev/cmwang/mibandpulse/MainActivity.java',
    );
    const androidGradle = read('packages/mobile/android/app/build.gradle');

    expect(androidGradle).toContain("com.android.billingclient:billing:9.2.1");
    expect(mainActivity).toContain('registerPlugin(MiBillingPlugin.class);');

    expect(androidPlugin).toContain('@CapacitorPlugin(name = "MiBilling")');
    expect(androidPlugin).toContain('public void getTipProducts(PluginCall call)');
    expect(androidPlugin).toContain('public void purchaseTip(PluginCall call)');
    expect(androidPlugin).toContain('billingManager.onLoad()');
    expect(androidPlugin).toContain('billingManager.onResume()');
    expect(androidPlugin).toContain('billingManager.detachPendingCallOnReset()');
    expect(androidPlugin).toContain('billingManager.destroy()');
    expect(androidPlugin).toContain('BridgeThreadPluginCall');

    expect(androidBilling).toContain('package dev.cmwang.mibandpulse;');
    expect(androidBilling).toContain('dev.cmwang.mibandpulse.tip.');
    expect(androidBilling).toContain('miband_pulse_billing_prefs');
    expect(androidBilling).toContain('enableAutoServiceReconnection()');
    expect(androidBilling).toContain('enablePendingPurchases(');
    expect(androidBilling).toContain('consumeAsync(');
    expect(androidBilling).toContain('consumingTokens');
    expect(androidBilling).toContain('prefsLock');
    expect(androidBilling).toContain('PREFS_EXECUTOR');
    expect(androidBilling).toContain('ConnectionState.CONNECTED');
    expect(androidBilling).toContain('BillingClient.ConnectionState.CONNECTING');
    expect(androidBilling).toContain('reconcileGeneration');
    expect(androidBilling).toContain('pending && targetGen == lastWrittenReconcileGen');
    expect(androidBilling).not.toContain('writePendingTipReconciliation(true, -1L)');
    expect(androidBilling).toContain('clearPendingTipReconciliationIfClean(');
    expect(androidBilling).toContain('client != billingClient');
    expect(androidBilling).toContain('!consumingTokens.isEmpty()');
    expect(androidBilling).toContain('hasActiveConsume = true');
    expect(androidBilling).toContain('if (hasActiveConsume)');
    expect(androidBilling).toContain('if (consumingTokens.isEmpty())');
    expect(androidBilling).toContain('allowReplaceDuringActiveFlow');
    expect(androidBilling).not.toContain('minptt');

    const onResumeIdx = androidBilling.indexOf('void onResume()');
    const onResumeEnd = androidBilling.indexOf('private void scheduleResumeFallback', onResumeIdx);
    const onResumeSlice = androidBilling.slice(onResumeIdx, onResumeEnd);
    expect(onResumeSlice.indexOf('scheduleResumeFallback(')).toBeGreaterThan(-1);
    expect(onResumeSlice.indexOf('reconcileUnconsumedTipPurchases(')).toBeGreaterThan(-1);
    expect(onResumeSlice.indexOf('scheduleResumeFallback(')).toBeLessThan(
      onResumeSlice.indexOf('reconcileUnconsumedTipPurchases('),
    );
  });

  it('wires the TypeScript bridge and strict channel+platform gate cleanly across mobile and web', () => {
    const mobileBilling = read('packages/mobile/src/native/billing.ts');
    const mobileMain = read('packages/mobile/src/main.tsx');
    const tipJarTs = read('packages/web/src/lib/tipJar.ts');

    expect(mobileBilling).toContain("registerPlugin<MiBillingNativePlugin>('MiBilling')");
    expect(mobileBilling).not.toContain('@miband-pulse/web');
    expect(mobileMain).toContain('registerTipJarAdapter(createNativeTipJarAdapter())');
    expect(tipJarTs).toContain("channel === 'appstore' && platform === 'ios'");
    expect(tipJarTs).toContain("channel === 'playstore' && platform === 'android'");
  });
});
