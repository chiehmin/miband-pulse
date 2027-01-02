import { IS_DEMO_MODE } from './demoMode';
import { isSamplePreviewActive, isStandaloneMobile } from './localAdapter';

export type DistributionChannel = 'sideload' | 'web' | 'playstore' | 'appstore' | 'disabled';

const VALID_CHANNELS: ReadonlySet<DistributionChannel> = new Set([
  'sideload',
  'web',
  'playstore',
  'appstore',
]);

const FALSY_VALUES = new Set(['false', '0', 'off', 'no']);
const TRUTHY_VALUES = new Set(['true', '1', 'on', 'yes']);

/**
 * Sentinel returned when an explicit non-empty `VITE_DISTRIBUTION_CHANNEL` does not match
 * any known channel (e.g. a typo such as `"play-store"`). Because it is not in
 * `VALID_CHANNELS`, `isSelfUpdateEnabled` and `isDonateEnabled` both fail closed.
 */
const DISABLED_DISTRIBUTION_CHANNEL: DistributionChannel = 'disabled';

/**
 * Store-managed channels where in-app self-updating and external donation links MUST be
 * disabled to comply with Google Play and Apple App Store distribution policies.
 */
export const STORE_MANAGED_CHANNELS: ReadonlySet<DistributionChannel> = new Set([
  'playstore',
  'appstore',
]);

const IS_TEST_ENV = import.meta.env.MODE === 'test';

/**
 * Compile-time constant so Vite/Rollup tree-shakes self-update network calls and
 * external donation URLs/cards out of Play Store and App Store production bundles.
 * Disabled in Vitest (`MODE === 'test'`) so tests can exercise all channels via overrides.
 */
export const IS_STORE_BUILD: boolean =
  !IS_TEST_ENV &&
  (import.meta.env.VITE_DISTRIBUTION_CHANNEL === 'playstore' ||
    import.meta.env.VITE_DISTRIBUTION_CHANNEL === 'appstore');

/**
 * Compile-time guard allowing Rollup/Vite to tree-shake store-only UI (IAP tip jar,
 * store review card/prompt) out of web, public Demo, and sideload production bundles
 * while staying active in tests.
 */
export const CAN_SHOW_STORE_UI_BUILD: boolean = IS_TEST_ENV || IS_STORE_BUILD;
export const CAN_SHOW_TIP_JAR_BUILD: boolean = CAN_SHOW_STORE_UI_BUILD;

export interface DistributionConfigTestOverride {
  channel?: DistributionChannel | string | null;
  enableSelfUpdate?: string | boolean | null;
  hideDonate?: string | boolean | null;
  isNative?: boolean | null;
  demoMode?: boolean | null;
}

let testOverride: DistributionConfigTestOverride | null = null;

/**
 * Test hook to simulate build-time distribution env flags (`VITE_DISTRIBUTION_CHANNEL`,
 * `VITE_ENABLE_SELF_UPDATE`, `VITE_HIDE_DONATE`, `VITE_DEMO_MODE`) without mutating
 * module-level constants. Ignored outside Vitest (`MODE !== 'test'`).
 */
export function setDistributionConfigOverrideForTests(
  override: DistributionConfigTestOverride | null,
): void {
  if (!IS_TEST_ENV) return;
  testOverride = override;
}

function normalizeChannel(raw: unknown): DistributionChannel | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toLowerCase();
  if (VALID_CHANNELS.has(cleaned as DistributionChannel)) {
    return cleaned as DistributionChannel;
  }
  return null;
}

function readEnvSelfUpdateFlag(): string | boolean | undefined {
  if (IS_TEST_ENV && testOverride && 'enableSelfUpdate' in testOverride) {
    return testOverride.enableSelfUpdate ?? undefined;
  }
  // Literal `import.meta.env.VITE_*` read so Vite can statically substitute it at build time.
  const raw: unknown = import.meta.env.VITE_ENABLE_SELF_UPDATE;
  return typeof raw === 'boolean' || typeof raw === 'string' ? raw : undefined;
}

function readEnvHideDonateFlag(): string | boolean | undefined {
  if (IS_TEST_ENV && testOverride && 'hideDonate' in testOverride) {
    return testOverride.hideDonate ?? undefined;
  }
  const raw: unknown = import.meta.env.VITE_HIDE_DONATE;
  return typeof raw === 'boolean' || typeof raw === 'string' ? raw : undefined;
}

function isEffectiveDemoMode(): boolean {
  if (IS_TEST_ENV && testOverride && typeof testOverride.demoMode === 'boolean') {
    return testOverride.demoMode;
  }
  return IS_DEMO_MODE || isSamplePreviewActive();
}

/**
 * Returns `true` for the public static web Demo build (excluding the in-app "Try Sample Data"
 * preview inside a real store build so reviewers can still inspect and test native IAPs).
 */
export function isPublicDemoMode(): boolean {
  if (IS_TEST_ENV && testOverride && typeof testOverride.demoMode === 'boolean') {
    return testOverride.demoMode;
  }
  return IS_DEMO_MODE;
}

function isEffectiveNativeApp(nativeOverride?: boolean): boolean {
  if (nativeOverride !== undefined) return nativeOverride;
  if (IS_TEST_ENV && testOverride && typeof testOverride.isNative === 'boolean') {
    return testOverride.isNative;
  }
  return isStandaloneMobile();
}

/**
 * Resolves the active distribution channel from `VITE_DISTRIBUTION_CHANNEL`
 * (or the explicit argument), defaulting to `'sideload'` on Capacitor native builds
 * and `'web'` in browser / PWA / self-hosted environments.
 *
 * Fails closed to `'disabled'` when an explicit non-empty value is unrecognized
 * so a typo (e.g. `'play-store'`) cannot accidentally enable self-update or donations.
 */
export function resolveDistributionChannel(
  envChannel?: string | null,
  nativeOverride?: boolean,
): DistributionChannel {
  const candidate =
    envChannel !== undefined
      ? envChannel
      : IS_TEST_ENV && testOverride && 'channel' in testOverride
        ? testOverride.channel
        : import.meta.env.VITE_DISTRIBUTION_CHANNEL;

  const parsed = normalizeChannel(candidate);
  if (parsed) return parsed;

  if (typeof candidate === 'string' && candidate.trim().length > 0) {
    return DISABLED_DISTRIBUTION_CHANNEL;
  }

  return isEffectiveNativeApp(nativeOverride) ? 'sideload' : 'web';
}

export function isStoreManagedChannel(channel?: DistributionChannel): boolean {
  if (IS_STORE_BUILD && channel === undefined) return true;
  const effective = channel ?? resolveDistributionChannel();
  return STORE_MANAGED_CHANNELS.has(effective);
}

/**
 * Returns whether external third-party account/billing console links (e.g. BYOK AI
 * provider "Get API key" URLs) may be shown. Fails closed on store-managed channels
 * (`playstore`, `appstore`) AND unrecognized channels (`disabled`) for Apple 3.1.1 /
 * Google Play Payments compliance.
 */
export function isExternalAccountLinksEnabled(channel?: DistributionChannel): boolean {
  if (IS_STORE_BUILD) return false;
  const effective = channel ?? resolveDistributionChannel();
  return effective === 'web' || effective === 'sideload';
}

/**
 * Returns whether the in-app GitHub Releases update checker & UI should be enabled.
 *
 * - Always `false` for `'playstore'`, `'appstore'`, and unrecognized (`'disabled'`) channels.
 * - Always `false` in Demo mode.
 * - Always `false` when `VITE_ENABLE_SELF_UPDATE` is `'false'`, `'0'`, `'off'`, or `'no'`.
 * - Note: reading/displaying the installed app version stays enabled across all channels.
 */
export function isSelfUpdateEnabled(
  channel?: DistributionChannel,
  envFlag?: string | boolean,
): boolean {
  if (IS_STORE_BUILD) return false;
  if (isEffectiveDemoMode()) return false;

  const effectiveChannel = channel ?? resolveDistributionChannel();
  if (STORE_MANAGED_CHANNELS.has(effectiveChannel) || !VALID_CHANNELS.has(effectiveChannel)) {
    return false;
  }

  const rawFlag = envFlag !== undefined ? envFlag : readEnvSelfUpdateFlag();
  if (typeof rawFlag === 'boolean') return rawFlag;
  if (typeof rawFlag === 'string') {
    const normalized = rawFlag.trim().toLowerCase();
    if (FALSY_VALUES.has(normalized)) return false;
    if (TRUTHY_VALUES.has(normalized)) return true;
  }

  return effectiveChannel === 'sideload' || effectiveChannel === 'web';
}

/**
 * Returns whether external donation/sponsor links & cards should be shown in-app.
 *
 * - Always `false` for `'playstore'`, `'appstore'`, and unrecognized (`'disabled'`) channels.
 * - `false` when `VITE_HIDE_DONATE` is `'true'`, `'1'`, `'on'`, or `'yes'`.
 * - `true` by default for `'sideload'` and `'web'` (including public web Demo).
 */
export function isDonateEnabled(
  channel?: DistributionChannel,
  hideDonateFlag?: string | boolean,
): boolean {
  if (IS_STORE_BUILD) return false;

  const effectiveChannel = channel ?? resolveDistributionChannel();
  if (STORE_MANAGED_CHANNELS.has(effectiveChannel) || !VALID_CHANNELS.has(effectiveChannel)) {
    return false;
  }

  const rawHide = hideDonateFlag !== undefined ? hideDonateFlag : readEnvHideDonateFlag();
  if (rawHide === true) return false;
  if (typeof rawHide === 'string' && TRUTHY_VALUES.has(rawHide.trim().toLowerCase())) {
    return false;
  }

  return true;
}
