import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TipJarCard, TipJarDialogContent } from '../components/settings/TipJarCard';
import { setDistributionConfigOverrideForTests } from '../lib/distribution';
import { copy, SUPPORTED_LANGUAGES } from '../lib/i18n';
import {
  enterSamplePreview,
  exitSamplePreview,
  registerLocalApiAdapter,
  type LocalApiAdapter,
} from '../lib/localAdapter';
import {
  getTipStoreDisplayName,
  isTipJarEnabled,
  isValidTipProductId,
  loadTipJarProducts,
  mapTipPurchaseErrorMessage,
  purchaseTipProduct,
  registerTipJarAdapter,
  resetTipJarCacheForTests,
  TIP_JAR_PRODUCT_IDS,
  TIP_JAR_TIERS,
  TIP_PRODUCT_ID_PREFIX,
  type TipJarAdapter,
  type TipJarItem,
} from '../lib/tipJar';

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
    getAppVersion: async () => '0.2.7',
  };
}

function makeBillingAdapter(overrides?: Partial<TipJarAdapter>): TipJarAdapter {
  return {
    getTipProducts: vi.fn(async () => ({
      available: true,
      products: [
        {
          id: `${TIP_PRODUCT_ID_PREFIX}beans`,
          title: 'Single Origin',
          description: 'Store beans',
          displayPrice: '$19.99',
          priceMicros: 19_990_000,
          currencyCode: 'usd',
        },
        {
          id: `${TIP_PRODUCT_ID_PREFIX}espresso`,
          title: 'Americano',
          description: 'Store espresso',
          displayPrice: '$2.99',
          priceMicros: 2_990_000,
          currencyCode: 'USD',
        },
        {
          id: `${TIP_PRODUCT_ID_PREFIX}latte`,
          title: 'Latte',
          description: 'Store latte',
          displayPrice: '$4.99',
          priceMicros: 4_990_000,
          currencyCode: 'USD',
        },
        {
          id: `${TIP_PRODUCT_ID_PREFIX}double`,
          title: 'Pour-Over',
          description: 'Store double',
          displayPrice: '$9.99',
          priceMicros: 9_990_000,
          currencyCode: 'USD',
        },
      ],
    })),
    purchaseTip: vi.fn(async ({ productId }) => ({
      status: 'purchased' as const,
      productId,
      transactionId: 'tx-12345',
    })),
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
  exitSamplePreview();
  setDistributionConfigOverrideForTests(null);
  registerLocalApiAdapter(null);
  registerTipJarAdapter(null);
  resetTipJarCacheForTests();
});

describe('tip jar product catalog & store-channel gating', () => {
  it('validates product IDs strictly under the dev.cmwang.mibandpulse.tip. prefix', () => {
    for (const id of TIP_JAR_PRODUCT_IDS) {
      expect(isValidTipProductId(id)).toBe(true);
    }
    expect(isValidTipProductId(`${TIP_PRODUCT_ID_PREFIX}a_1`)).toBe(true);
    expect(isValidTipProductId('dev.cmwang.minptt.tip.espresso')).toBe(false);
    expect(isValidTipProductId(`${TIP_PRODUCT_ID_PREFIX}`)).toBe(false);
    expect(isValidTipProductId(`${TIP_PRODUCT_ID_PREFIX}Espresso`)).toBe(false);
    expect(isValidTipProductId(`${TIP_PRODUCT_ID_PREFIX}a-b`)).toBe(false);
    expect(isValidTipProductId(`${TIP_PRODUCT_ID_PREFIX}${'a'.repeat(41)}`)).toBe(false);
    expect(isValidTipProductId(null)).toBe(false);
    expect(isValidTipProductId(123)).toBe(false);
  });

  it('enables tip jar strictly for matching native store channel and platform (fail-closed)', async () => {
    // Web (no local adapter)
    setDistributionConfigOverrideForTests({ channel: 'appstore' });
    expect(isTipJarEnabled()).toBe(false);
    setDistributionConfigOverrideForTests({ channel: 'playstore' });
    expect(isTipJarEnabled()).toBe(false);

    // iOS
    registerLocalApiAdapter(makeMobileAdapter('ios'));
    setDistributionConfigOverrideForTests({ channel: 'appstore', isNative: true });
    expect(isTipJarEnabled()).toBe(true);
    expect(getTipStoreDisplayName()).toBe('App Store');

    // Cross-platform mismatch must fail closed
    setDistributionConfigOverrideForTests({ channel: 'playstore', isNative: true });
    expect(isTipJarEnabled()).toBe(false);

    // Sideload / web / unknown channel must fail closed
    for (const channel of ['sideload', 'web', 'disabled', 'play-store']) {
      setDistributionConfigOverrideForTests({ channel, isNative: true });
      expect(isTipJarEnabled()).toBe(false);
    }

    // Public web demo must fail closed
    setDistributionConfigOverrideForTests({ channel: 'appstore', isNative: true, demoMode: true });
    expect(isTipJarEnabled()).toBe(false);

    // In-app "Try Sample Data" preview inside a real store build stays eligible for reviewers
    setDistributionConfigOverrideForTests({ channel: 'appstore', isNative: true, demoMode: false });
    expect(await enterSamplePreview()).toBe(true);
    expect(isTipJarEnabled()).toBe(true);
    expect(exitSamplePreview()).toBe(true);

    // Android
    registerLocalApiAdapter(makeMobileAdapter('android'));
    setDistributionConfigOverrideForTests({ channel: 'playstore', isNative: true });
    expect(isTipJarEnabled()).toBe(true);
    expect(getTipStoreDisplayName()).toBe('Google Play');

    setDistributionConfigOverrideForTests({ channel: 'appstore', isNative: true });
    expect(isTipJarEnabled()).toBe(false);
  });

  it('never calls the billing adapter when ineligible or unregistered', async () => {
    const billing = makeBillingAdapter();
    registerTipJarAdapter(billing);
    registerLocalApiAdapter(makeMobileAdapter('android'));
    setDistributionConfigOverrideForTests({ channel: 'sideload', isNative: true });

    expect(await loadTipJarProducts()).toEqual([]);
    expect(billing.getTipProducts).not.toHaveBeenCalled();

    const res = await purchaseTipProduct(`${TIP_PRODUCT_ID_PREFIX}espresso`, 'en');
    expect(res).toMatchObject({ status: 'error', code: 'BILLING_UNAVAILABLE' });
    expect(billing.purchaseTip).not.toHaveBeenCalled();

    // Missing adapter on eligible build returns [] safely
    setDistributionConfigOverrideForTests({ channel: 'playstore', isNative: true });
    registerTipJarAdapter(null);
    expect(await loadTipJarProducts()).toEqual([]);
  });

  it('orders products canonically, drops invalid entries, deduplicates in-flight loads, and caches hits', async () => {
    registerLocalApiAdapter(makeMobileAdapter('ios'));
    setDistributionConfigOverrideForTests({ channel: 'appstore', isNative: true });

    const getTipProducts = vi.fn(async () => ({
      available: true,
      products: [
        { id: `${TIP_PRODUCT_ID_PREFIX}beans`, displayPrice: ' $19.99 ', currencyCode: 'usd' },
        { id: `${TIP_PRODUCT_ID_PREFIX}unknown_tier`, displayPrice: '$1.00' },
        { id: 'dev.cmwang.other.tip.espresso', displayPrice: '$1.00' },
        { id: `${TIP_PRODUCT_ID_PREFIX}double`, displayPrice: '   ' },
        { id: `${TIP_PRODUCT_ID_PREFIX}espresso`, displayPrice: '$2.99', priceMicros: 2_990_000 },
        { id: `${TIP_PRODUCT_ID_PREFIX}latte`, displayPrice: '$4.99' },
      ],
    }));
    registerTipJarAdapter(makeBillingAdapter({ getTipProducts }));

    const [a, b] = await Promise.all([loadTipJarProducts(), loadTipJarProducts()]);
    expect(getTipProducts).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
    expect(a.map((item) => item.suffix)).toEqual(['espresso', 'latte', 'beans']);
    expect(a[2]?.displayPrice).toBe('$19.99');
    expect(a[2]?.currencyCode).toBe('USD');
    expect(a[1]?.badgeKey).toBe('tipJarPopularBadge');

    // Subsequent call uses session cache
    const c = await loadTipJarProducts();
    expect(getTipProducts).toHaveBeenCalledTimes(1);
    expect(c).toEqual(a);

    // Force bypasses cache
    await loadTipJarProducts({ force: true });
    expect(getTipProducts).toHaveBeenCalledTimes(2);
  });

  it('applies a 30-second cooldown after empty/unavailable/error responses', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));

    registerLocalApiAdapter(makeMobileAdapter('android'));
    setDistributionConfigOverrideForTests({ channel: 'playstore', isNative: true });

    const getTipProducts = vi
      .fn<TipJarAdapter['getTipProducts']>()
      .mockResolvedValueOnce({ available: false, products: [] })
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({
        available: true,
        products: [{ id: `${TIP_PRODUCT_ID_PREFIX}espresso`, displayPrice: '$2.99' }],
      });
    registerTipJarAdapter(makeBillingAdapter({ getTipProducts }));

    expect(await loadTipJarProducts()).toEqual([]);
    expect(getTipProducts).toHaveBeenCalledTimes(1);

    // Within 30s cooldown — does not re-query
    vi.advanceTimersByTime(15_000);
    expect(await loadTipJarProducts()).toEqual([]);
    expect(getTipProducts).toHaveBeenCalledTimes(1);

    // Past 30s — retries and handles thrown rejection cleanly
    vi.advanceTimersByTime(16_000);
    expect(await loadTipJarProducts()).toEqual([]);
    expect(getTipProducts).toHaveBeenCalledTimes(2);

    // Past next 30s — succeeds
    vi.advanceTimersByTime(31_000);
    const items = await loadTipJarProducts();
    expect(items).toHaveLength(1);
    expect(getTipProducts).toHaveBeenCalledTimes(3);
  });

  it('handles purchased, pending, cancelled, REQUEST_CANCELLED, invalid ID, and error codes across all locales', async () => {
    registerLocalApiAdapter(makeMobileAdapter('ios'));
    setDistributionConfigOverrideForTests({ channel: 'appstore', isNative: true });

    const purchaseTip = vi.fn<TipJarAdapter['purchaseTip']>();
    registerTipJarAdapter(makeBillingAdapter({ purchaseTip }));

    // Invalid ID never calls native plugin
    const bad = await purchaseTipProduct('dev.cmwang.mibandpulse.tip.not_in_catalog', 'en');
    expect(bad).toEqual({
      status: 'error',
      productId: 'dev.cmwang.mibandpulse.tip.not_in_catalog',
      code: 'INVALID_ARGUMENT',
      message: copy.en.tipJarErrInvalid,
    });
    expect(purchaseTip).not.toHaveBeenCalled();

    const id = `${TIP_PRODUCT_ID_PREFIX}latte`;

    purchaseTip.mockResolvedValueOnce({ status: 'purchased', productId: id, transactionId: ' 99 ' });
    expect(await purchaseTipProduct(id, 'zh-TW')).toEqual({
      status: 'purchased',
      productId: id,
      transactionId: '99',
    });

    purchaseTip.mockResolvedValueOnce({ status: 'pending', productId: id });
    expect(await purchaseTipProduct(id, 'zh-TW')).toEqual({ status: 'pending', productId: id });

    purchaseTip.mockResolvedValueOnce({ status: 'cancelled', productId: id });
    expect(await purchaseTipProduct(id, 'zh-TW')).toEqual({ status: 'cancelled', productId: id });

    purchaseTip.mockRejectedValueOnce(Object.assign(new Error('reset'), { code: 'REQUEST_CANCELLED' }));
    expect(await purchaseTipProduct(id, 'zh-TW')).toEqual({ status: 'cancelled', productId: id });

    purchaseTip.mockRejectedValueOnce(Object.assign(new Error('net'), { code: 'NETWORK_ERROR' }));
    expect(await purchaseTipProduct(id, 'zh-CN')).toEqual({
      status: 'error',
      productId: id,
      code: 'NETWORK_ERROR',
      message: copy['zh-CN'].tipJarErrNetwork,
    });

    for (const { code: lang } of SUPPORTED_LANGUAGES) {
      expect(mapTipPurchaseErrorMessage('BILLING_UNAVAILABLE', lang)).toContain('App Store');
      expect(mapTipPurchaseErrorMessage('CONSUME_FAILED', lang)).toBe(copy[lang].tipJarErrConsumeFailed);
      expect(mapTipPurchaseErrorMessage('UNKNOWN', lang)).toBe(copy[lang].tipJarErrGeneric);
    }

    registerLocalApiAdapter(makeMobileAdapter('android'));
    expect(mapTipPurchaseErrorMessage('BILLING_UNAVAILABLE', 'en')).toContain('Google Play');
  });

  it('renders TipJarCard as null before store products load and renders localized TipJarDialogContent without external payment URLs', () => {
    registerLocalApiAdapter(makeMobileAdapter('ios'));
    setDistributionConfigOverrideForTests({ channel: 'appstore', isNative: true });
    expect(renderToStaticMarkup(createElement(TipJarCard, { lang: 'en' }))).toBe('');

    const sampleItems: TipJarItem[] = TIP_JAR_TIERS.map((tier, idx) => ({
      id: tier.id,
      suffix: tier.suffix,
      labelKey: tier.labelKey,
      descKey: tier.descKey,
      ...(tier.badgeKey ? { badgeKey: tier.badgeKey } : {}),
      storeTitle: tier.suffix,
      storeDescription: '',
      displayPrice: ['$2.99', '$4.99', '$9.99', '$19.99'][idx]!,
      currencyCode: 'USD',
    }));

    for (const { code: lang } of SUPPORTED_LANGUAGES) {
      const t = copy[lang];
      const html = renderToStaticMarkup(
        createElement(TipJarDialogContent, {
          lang,
          items: sampleItems,
          storeName: 'App Store',
          purchasingId: null,
          outcome: { status: 'purchased', productId: sampleItems[1]!.id },
          onSelectTier: () => {},
          onClose: () => {},
        }),
      );
      expect(html).toContain('role="dialog"');
      expect(html).toContain(t.tipJarBtn);
      expect(html).toContain(t.tipJarTierEspressoLabel);
      expect(html).toContain(t.tipJarTierLatteLabel);
      expect(html).toContain(t.tipJarPopularBadge);
      expect(html).toContain(t.tipJarTierDoubleLabel);
      expect(html).toContain(t.tipJarTierBeansLabel);
      expect(html).toContain('$2.99');
      expect(html).toContain('$19.99');
      expect(html).toContain('App Store');
      expect(html).toContain(t.tipJarSuccessMsg);
      expect(html.toLowerCase()).not.toContain('paypal');
      expect(html).not.toContain('github.com');
    }

    // CONSUME_FAILED uses soft status role rather than destructive alert role
    const consumeHtml = renderToStaticMarkup(
      createElement(TipJarDialogContent, {
        lang: 'en',
        items: sampleItems,
        storeName: 'Google Play',
        purchasingId: sampleItems[0]!.id,
        outcome: {
          status: 'error',
          productId: sampleItems[0]!.id,
          code: 'CONSUME_FAILED',
          message: copy.en.tipJarErrConsumeFailed,
        },
        onSelectTier: () => {},
        onClose: () => {},
      }),
    );
    expect(consumeHtml).toContain('role="status"');
    expect(consumeHtml).not.toContain('role="alert"');
    expect(consumeHtml).toContain('disabled=""');
  });
});
