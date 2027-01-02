import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RateAppCard } from '../components/settings/RateAppCard';
import { FIRST_SEEN_KEY, setAnalyticsEnabled } from '../lib/analytics/identity';
import { setDistributionConfigOverrideForTests } from '../lib/distribution';
import { copy, SUPPORTED_LANGUAGES } from '../lib/i18n';
import { APP_STORE_REVIEW_URL, PLAY_STORE_REVIEW_URL } from '../lib/legalLinks';
import {
  enterSamplePreview,
  exitSamplePreview,
  registerLocalApiAdapter,
  type LocalApiAdapter,
} from '../lib/localAdapter';
import {
  buildStoreReviewPromptSnapshot,
  DAY_MS,
  evaluateStoreReviewPrompt,
  getStoreReviewDisplayName,
  getStoreReviewUrl,
  isStoreReviewEntryEnabled,
  isStoreReviewPromptEnabled,
  loadStoreReviewState,
  markStoreReviewRatedManually,
  markStoreReviewTipPurchased,
  maybeRequestStoreReview,
  normalizeReviewVersion,
  recordStoreReviewActiveDay,
  registerStoreReviewAdapter,
  resetStoreReviewSessionForTests,
  type StoreReviewPromptSnapshot,
  type StoreReviewState,
} from '../lib/storeReview';
import type { DailyOverview } from '../lib/types';

function makeMobileAdapter(platform: 'android' | 'ios'): LocalApiAdapter {
  return {
    mode: 'mobile',
    platform,
    ping: async () => ({
      ok: true,
      service: 'miband-pulse',
      authRequired: false,
      hasPasswordAuth: false,
      authenticated: true,
      multiUser: false,
      userCount: 1,
      user: null,
    }),
    request: async () => ({}) as never,
    getAppVersion: async () => '0.2.8',
  };
}

const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;

function installMemoryStorage(initial?: Record<string, string>) {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => map.set(k, v),
      removeItem: (k: string) => map.delete(k),
    },
  });
  return map;
}

const NOW = Date.UTC(2027, 0, 10, 12, 0, 0);

function makeEligibleState(overrides?: Partial<StoreReviewState>): StoreReviewState {
  return {
    firstSeenAt: NOW - 6 * DAY_MS,
    activeDays: ['2027-01-04', '2027-01-07', '2027-01-10'],
    lastPromptedAt: null,
    lastPromptedVersion: null,
    ratedManuallyAt: null,
    tippedAt: null,
    ...overrides,
  };
}

function makeEligibleSnapshot(
  overrides?: Partial<StoreReviewPromptSnapshot>,
): StoreReviewPromptSnapshot {
  return {
    appVersion: '0.2.8',
    connected: true,
    syncing: false,
    hasError: false,
    hasOpenDialog: false,
    samplePreview: false,
    hasRealData: true,
    healthAlert: false,
    lowRecovery: false,
    travelActive: false,
    ...overrides,
  };
}

afterEach(() => {
  exitSamplePreview();
  resetStoreReviewSessionForTests();
  setDistributionConfigOverrideForTests(null);
  registerLocalApiAdapter(null);
  registerStoreReviewAdapter(null);
  if (prevStorage === undefined) {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  } else {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevStorage });
  }
});

describe('store review eligibility, cooldowns, and Settings entry card', () => {
  it('enables review entry strictly for matching store channel + platform and disables auto-prompt in sample preview', async () => {
    setDistributionConfigOverrideForTests({ channel: 'appstore' });
    expect(isStoreReviewEntryEnabled()).toBe(false);
    expect(getStoreReviewUrl()).toBeNull();

    // iOS App Store
    registerLocalApiAdapter(makeMobileAdapter('ios'));
    setDistributionConfigOverrideForTests({ channel: 'appstore', isNative: true });
    expect(isStoreReviewEntryEnabled()).toBe(true);
    expect(isStoreReviewPromptEnabled()).toBe(true);
    expect(getStoreReviewDisplayName()).toBe('App Store');
    expect(getStoreReviewUrl()).toBe(APP_STORE_REVIEW_URL);

    // Sample preview blocks automatic prompt while keeping manual Settings entry intact
    expect(await enterSamplePreview()).toBe(true);
    expect(isStoreReviewEntryEnabled()).toBe(true);
    expect(isStoreReviewPromptEnabled()).toBe(false);
    expect(exitSamplePreview()).toBe(true);

    // Mismatched & non-store channels fail closed
    for (const channel of ['playstore', 'sideload', 'web', 'disabled', 'app-store']) {
      setDistributionConfigOverrideForTests({ channel, isNative: true });
      expect(isStoreReviewEntryEnabled()).toBe(false);
      expect(isStoreReviewPromptEnabled()).toBe(false);
      expect(getStoreReviewUrl()).toBeNull();
    }

    // Public web demo fails closed
    setDistributionConfigOverrideForTests({ channel: 'appstore', isNative: true, demoMode: true });
    expect(isStoreReviewEntryEnabled()).toBe(false);

    // Android Play Store
    registerLocalApiAdapter(makeMobileAdapter('android'));
    setDistributionConfigOverrideForTests({ channel: 'playstore', isNative: true });
    expect(isStoreReviewEntryEnabled()).toBe(true);
    expect(isStoreReviewPromptEnabled()).toBe(true);
    expect(getStoreReviewDisplayName()).toBe('Google Play');
    expect(getStoreReviewUrl()).toBe(PLAY_STORE_REVIEW_URL);

    setDistributionConfigOverrideForTests({ channel: 'appstore', isNative: true });
    expect(isStoreReviewEntryEnabled()).toBe(false);
  });

  it('normalizes semver strings and records distinct active days independently of analytics opt-out', () => {
    const earlier = NOW - 12 * DAY_MS;
    installMemoryStorage({ [FIRST_SEEN_KEY]: String(earlier) });
    registerLocalApiAdapter(makeMobileAdapter('ios'));
    setDistributionConfigOverrideForTests({ channel: 'appstore', isNative: true });
    setAnalyticsEnabled(false);

    expect(normalizeReviewVersion('v0.2.8-nightly+191.abc')).toBe('0.2.8');
    expect(normalizeReviewVersion('0.3.0')).toBe('0.3.0');
    expect(normalizeReviewVersion('')).toBe('0.0.0');

    // Duplicate same day only counts once, and seeds earlier firstSeenAt
    recordStoreReviewActiveDay(NOW - 2 * DAY_MS, '2027-01-08');
    recordStoreReviewActiveDay(NOW - 2 * DAY_MS, '2027-01-08');
    for (let i = 1; i <= 16; i++) {
      const day = String(i).padStart(2, '0');
      recordStoreReviewActiveDay(NOW, `2027-01-${day}`);
    }
    const state = loadStoreReviewState();
    expect(state?.firstSeenAt).toBe(earlier);
    expect(state?.activeDays).toHaveLength(14);
    expect(state?.activeDays[0]).toBe('2027-01-03');
    expect(state?.activeDays[13]).toBe('2027-01-16');
  });

  it('evaluates all gentle timing, health, error, cooldown, per-version, and post-tip guards', () => {
    expect(evaluateStoreReviewPrompt(makeEligibleSnapshot(), makeEligibleState(), NOW)).toEqual({
      eligible: true,
      reason: 'eligible',
    });

    const blocked: Array<[Partial<StoreReviewPromptSnapshot>, Partial<StoreReviewState> | null, string]> = [
      [{}, null, 'no_state'],
      [{}, { ratedManuallyAt: NOW - DAY_MS }, 'rated_manually'],
      [{ appVersion: '0.2.9-nightly+190' }, {}, 'nightly_build'],
      [{ samplePreview: true }, {}, 'sample_preview'],
      [{ connected: false }, {}, 'not_connected'],
      [{ syncing: true }, {}, 'syncing'],
      [{ hasError: true }, {}, 'has_error'],
      [{ hasOpenDialog: true }, {}, 'dialog_open'],
      [{ hasRealData: false }, {}, 'no_real_data'],
      [{ healthAlert: true }, {}, 'health_alert'],
      [{ lowRecovery: true }, {}, 'low_recovery'],
      [{ travelActive: true }, {}, 'travel_active'],
      [{ appVersion: '0.2.8' }, { lastPromptedVersion: '0.2.8', lastPromptedAt: NOW - 120 * DAY_MS }, 'already_prompted_version'],
      [{ appVersion: '0.2.9' }, { lastPromptedVersion: '0.2.8', lastPromptedAt: NOW - 89 * DAY_MS }, 'cooldown'],
      [{}, { firstSeenAt: NOW - 4 * DAY_MS }, 'install_too_new'],
      [{}, { activeDays: ['2027-01-05', '2027-01-10'] }, 'insufficient_active_days'],
    ];

    for (const [snapPatch, statePatch, expectedReason] of blocked) {
      const res = evaluateStoreReviewPrompt(
        makeEligibleSnapshot(snapPatch),
        statePatch === null ? null : makeEligibleState(statePatch),
        NOW,
      );
      expect(res, expectedReason).toEqual({ eligible: false, reason: expectedReason });
    }

    // Newer version past 90-day cooldown is eligible again
    expect(
      evaluateStoreReviewPrompt(
        makeEligibleSnapshot({ appVersion: '0.2.9' }),
        makeEligibleState({ lastPromptedVersion: '0.2.8', lastPromptedAt: NOW - 90 * DAY_MS }),
        NOW,
      ),
    ).toEqual({ eligible: true, reason: 'eligible' });

    // Post-tip fast-track skips initial age/active-day wait, still honoring health/cooldown/manual
    expect(
      evaluateStoreReviewPrompt(
        makeEligibleSnapshot(),
        makeEligibleState({ firstSeenAt: NOW, activeDays: ['2027-01-10'], tippedAt: NOW - 1000 }),
        NOW,
      ),
    ).toEqual({ eligible: true, reason: 'eligible_after_tip' });

    expect(
      evaluateStoreReviewPrompt(
        makeEligibleSnapshot({ lowRecovery: true }),
        makeEligibleState({ firstSeenAt: NOW, activeDays: ['2027-01-10'], tippedAt: NOW - 1000 }),
        NOW,
      ).reason,
    ).toBe('low_recovery');
  });

  it('builds prompt snapshot accurately from DailyOverview health/recovery/travel signals', () => {
    const baseOverview = {
      miConnected: true,
      syncing: false,
      syncStatus: { lastSyncStatus: 'ok' },
      recovery: { score: 78, zone: 'green' },
      healthMonitor: { status: 'normal', recommendRest: false },
      travelStatus: { active: false },
      sleep: { hasOvernight: true, durationMin: 420 },
      heartRateSeries: [],
      steps: 0,
    } as unknown as DailyOverview;

    expect(
      buildStoreReviewPromptSnapshot({
        dayData: baseOverview,
        syncing: false,
        hasActionError: false,
        samplePreview: false,
        hasOpenDialog: false,
        appVersion: '0.2.8',
      }),
    ).toMatchObject({
      connected: true,
      hasRealData: true,
      healthAlert: false,
      lowRecovery: false,
      travelActive: false,
      hasError: false,
    });

    expect(
      buildStoreReviewPromptSnapshot({
        dayData: {
          ...baseOverview,
          syncStatus: { lastSyncStatus: 'error' },
          recovery: { score: 44, zone: 'yellow' },
          healthMonitor: { status: 'watch', recommendRest: true },
          travelStatus: { active: true },
          sleep: { hasOvernight: false, durationMin: 0 },
        } as unknown as DailyOverview,
        syncing: false,
        hasActionError: false,
        samplePreview: false,
        hasOpenDialog: false,
        appVersion: '0.2.8',
      }),
    ).toMatchObject({
      hasRealData: true,
      healthAlert: true,
      lowRecovery: true,
      travelActive: true,
      hasError: true,
    });

    expect(
      buildStoreReviewPromptSnapshot({
        dayData: {
          ...baseOverview,
          recovery: { score: null, zone: 'pending' },
          sleep: { hasOvernight: false, durationMin: 0 },
          heartRateSeries: [],
          steps: 0,
        } as unknown as DailyOverview,
        syncing: false,
        hasActionError: false,
        samplePreview: false,
        hasOpenDialog: false,
        appVersion: '0.2.8',
      }).hasRealData,
    ).toBe(false);
  });

  it('requests native review at most once per session, records cooldown on success, and respects manual rating', async () => {
    installMemoryStorage();
    registerLocalApiAdapter(makeMobileAdapter('android'));
    setDistributionConfigOverrideForTests({ channel: 'playstore', isNative: true });

    recordStoreReviewActiveDay(NOW - 10 * DAY_MS, '2027-01-01');
    recordStoreReviewActiveDay(NOW - 5 * DAY_MS, '2027-01-05');
    recordStoreReviewActiveDay(NOW, '2027-01-10');

    const requestReview = vi.fn().mockResolvedValueOnce({ requested: false });
    registerStoreReviewAdapter({ requestReview });

    // requested: false does NOT burn the 90-day cooldown, but stops retrying this session
    expect(await maybeRequestStoreReview(makeEligibleSnapshot(), NOW)).toBe(false);
    expect(loadStoreReviewState()?.lastPromptedAt).toBeNull();
    expect(await maybeRequestStoreReview(makeEligibleSnapshot(), NOW)).toBe(false);
    expect(requestReview).toHaveBeenCalledTimes(1);

    // Next session with requested: true records timestamp + version
    resetStoreReviewSessionForTests();
    requestReview.mockResolvedValueOnce({ requested: true });
    expect(await maybeRequestStoreReview(makeEligibleSnapshot(), NOW)).toBe(true);
    expect(loadStoreReviewState()).toMatchObject({
      lastPromptedAt: NOW,
      lastPromptedVersion: '0.2.8',
    });

    // Manual rating permanently suppresses future prompts even on a newer version after cooldown
    markStoreReviewRatedManually(NOW + 100 * DAY_MS);
    markStoreReviewTipPurchased(NOW + 100 * DAY_MS);
    resetStoreReviewSessionForTests();
    expect(
      await maybeRequestStoreReview(makeEligibleSnapshot({ appVersion: '0.3.0' }), NOW + 200 * DAY_MS),
    ).toBe(false);
    expect(requestReview).toHaveBeenCalledTimes(2);
  });

  it('renders RateAppCard only on matching store builds across all locales without forbidden URLs', () => {
    registerLocalApiAdapter(makeMobileAdapter('android'));
    setDistributionConfigOverrideForTests({ channel: 'sideload', isNative: true });
    expect(renderToStaticMarkup(createElement(RateAppCard, { lang: 'en' }))).toBe('');

    for (const [channel, platform, expectedUrl, expectedStore] of [
      ['appstore', 'ios', APP_STORE_REVIEW_URL, 'App Store'],
      ['playstore', 'android', PLAY_STORE_REVIEW_URL, 'Google Play'],
    ] as const) {
      registerLocalApiAdapter(makeMobileAdapter(platform));
      setDistributionConfigOverrideForTests({ channel, isNative: true });
      for (const { code: lang } of SUPPORTED_LANGUAGES) {
        const html = renderToStaticMarkup(createElement(RateAppCard, { lang }));
        expect(html).toContain('data-testid="settings-rate-app-section"');
        expect(html).toContain(copy[lang].rateAppTitle);
        expect(html).toContain(expectedStore);
        expect(html).toContain(expectedUrl);
        expect(html.toLowerCase()).not.toContain('paypal');
        expect(html).not.toContain('github.com');
      }
    }
  });
});
