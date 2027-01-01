import { CAN_SHOW_TIP_JAR_BUILD, isPublicDemoMode, resolveDistributionChannel } from './distribution';
import { copy, type CopyKey, type Lang } from './i18n';
import { getLocalApiAdapter, isStandaloneMobile } from './localAdapter';

export const TIP_PRODUCT_ID_PREFIX = 'dev.cmwang.mibandpulse.tip.';
const TIP_PRODUCT_ID_RE = /^dev\.cmwang\.mibandpulse\.tip\.[a-z0-9_]{1,40}$/;

export interface NativeTipProduct {
  id: string;
  title?: string;
  description?: string;
  displayPrice: string;
  priceMicros?: number;
  currencyCode?: string;
}

export interface NativeTipProductsResult {
  available: boolean;
  products: NativeTipProduct[];
}

export interface NativeTipPurchaseResult {
  status: 'purchased' | 'pending' | 'cancelled';
  productId?: string;
  transactionId?: string;
}

export interface TipJarAdapter {
  getTipProducts(options: { productIds: string[] }): Promise<NativeTipProductsResult>;
  purchaseTip(options: { productId: string }): Promise<NativeTipPurchaseResult>;
}

export type TipTierSuffix = 'espresso' | 'latte' | 'double' | 'beans';

export interface TipTierDefinition {
  readonly id: string;
  readonly suffix: TipTierSuffix;
  readonly labelKey: CopyKey;
  readonly descKey: CopyKey;
  readonly badgeKey?: CopyKey;
}

/**
 * Canonical consumable IAP product catalog shared across App Store Connect and Google Play Console.
 * Always display the localized `displayPrice` returned by StoreKit 2 / Google Play Billing —
 * never hardcode prices in UI copy.
 */
export const TIP_JAR_TIERS: readonly TipTierDefinition[] = [
  {
    id: `${TIP_PRODUCT_ID_PREFIX}espresso`,
    suffix: 'espresso',
    labelKey: 'tipJarTierEspressoLabel',
    descKey: 'tipJarTierEspressoDesc',
  },
  {
    id: `${TIP_PRODUCT_ID_PREFIX}latte`,
    suffix: 'latte',
    labelKey: 'tipJarTierLatteLabel',
    descKey: 'tipJarTierLatteDesc',
    badgeKey: 'tipJarPopularBadge',
  },
  {
    id: `${TIP_PRODUCT_ID_PREFIX}double`,
    suffix: 'double',
    labelKey: 'tipJarTierDoubleLabel',
    descKey: 'tipJarTierDoubleDesc',
  },
  {
    id: `${TIP_PRODUCT_ID_PREFIX}beans`,
    suffix: 'beans',
    labelKey: 'tipJarTierBeansLabel',
    descKey: 'tipJarTierBeansDesc',
  },
] as const;

const TIER_BY_ID: ReadonlyMap<string, TipTierDefinition> = new Map(
  TIP_JAR_TIERS.map((tier) => [tier.id, tier]),
);

export const TIP_JAR_PRODUCT_IDS: readonly string[] = TIP_JAR_TIERS.map((tier) => tier.id);

export interface TipJarItem {
  id: string;
  suffix: TipTierSuffix;
  labelKey: CopyKey;
  descKey: CopyKey;
  badgeKey?: CopyKey;
  storeTitle: string;
  storeDescription: string;
  displayPrice: string;
  priceMicros?: number;
  currencyCode?: string;
}

export type TipPurchaseOutcome =
  | { status: 'purchased'; productId: string; transactionId?: string }
  | { status: 'pending'; productId: string }
  | { status: 'cancelled'; productId: string }
  | { status: 'error'; productId: string; code?: string; message: string };

const EMPTY_RETRY_COOLDOWN_MS = 30_000;

let activeTipJarAdapter: TipJarAdapter | null = null;
let cachedItems: TipJarItem[] | null = null;
let lastEmptyAttemptAt = 0;
let inFlightLoad: Promise<TipJarItem[]> | null = null;

export function registerTipJarAdapter(adapter: TipJarAdapter | null): void {
  activeTipJarAdapter = adapter;
}

export function getTipJarAdapter(): TipJarAdapter | null {
  return activeTipJarAdapter;
}

export function resetTipJarCacheForTests(): void {
  cachedItems = null;
  lastEmptyAttemptAt = 0;
  inFlightLoad = null;
}

export function isValidTipProductId(raw: unknown): raw is string {
  return typeof raw === 'string' && TIP_PRODUCT_ID_RE.test(raw);
}

/**
 * Tip jar is strictly enabled only on native store-distributed builds (`appstore` on iOS,
 * `playstore` on Android). Sideload APKs, unsigned IPAs, Web/PWA, and public Demo builds always
 * return `false` and never invoke JS billing calls or display tip UI. (On iOS, the native plugin
 * starts a passive StoreKit 2 `Transaction.updates` observer on launch per Apple guidance; on
 * Android, `BillingClient` is instantiated strictly on demand.)
 *
 * Inside a real store build, in-app "Try Sample Data" preview remains eligible so App Store /
 * Play Store reviewers exploring without a Xiaomi account can still inspect and test IAPs.
 */
export function isTipJarEnabled(): boolean {
  if (!CAN_SHOW_TIP_JAR_BUILD) return false;
  if (isPublicDemoMode()) return false;
  if (!isStandaloneMobile()) return false;
  const platform = getLocalApiAdapter()?.platform ?? null;
  const channel = resolveDistributionChannel();
  return (
    (channel === 'appstore' && platform === 'ios') ||
    (channel === 'playstore' && platform === 'android')
  );
}

export function getTipStoreDisplayName(): 'App Store' | 'Google Play' {
  return getLocalApiAdapter()?.platform === 'ios' ? 'App Store' : 'Google Play';
}

function normalizeFetchedProducts(rawProducts: unknown): TipJarItem[] {
  if (!Array.isArray(rawProducts)) return [];
  const byId = new Map<string, NativeTipProduct>();
  for (const entry of rawProducts) {
    if (!entry || typeof entry !== 'object') continue;
    const candidate = entry as Partial<NativeTipProduct>;
    if (!isValidTipProductId(candidate.id)) continue;
    if (!TIER_BY_ID.has(candidate.id)) continue;
    const displayPrice =
      typeof candidate.displayPrice === 'string' ? candidate.displayPrice.trim() : '';
    if (!displayPrice) continue;
    byId.set(candidate.id, {
      id: candidate.id,
      title: typeof candidate.title === 'string' ? candidate.title.trim() : '',
      description: typeof candidate.description === 'string' ? candidate.description.trim() : '',
      displayPrice,
      ...(typeof candidate.priceMicros === 'number' && Number.isFinite(candidate.priceMicros)
        ? { priceMicros: candidate.priceMicros }
        : {}),
      ...(typeof candidate.currencyCode === 'string' && candidate.currencyCode.trim()
        ? { currencyCode: candidate.currencyCode.trim().toUpperCase() }
        : {}),
    });
  }

  const ordered: TipJarItem[] = [];
  for (const tier of TIP_JAR_TIERS) {
    const storeProduct = byId.get(tier.id);
    if (!storeProduct) continue;
    ordered.push({
      id: tier.id,
      suffix: tier.suffix,
      labelKey: tier.labelKey,
      descKey: tier.descKey,
      ...(tier.badgeKey ? { badgeKey: tier.badgeKey } : {}),
      storeTitle: storeProduct.title ?? '',
      storeDescription: storeProduct.description ?? '',
      displayPrice: storeProduct.displayPrice,
      ...(storeProduct.priceMicros !== undefined ? { priceMicros: storeProduct.priceMicros } : {}),
      ...(storeProduct.currencyCode ? { currencyCode: storeProduct.currencyCode } : {}),
    });
  }
  return ordered;
}

/**
 * Lazily fetches localized consumable tip products from StoreKit 2 / Google Play Billing.
 * Never throws; returns `[]` when ineligible, offline, or before products are configured in the store.
 */
export async function loadTipJarProducts(opts?: { force?: boolean }): Promise<TipJarItem[]> {
  const adapter = activeTipJarAdapter;
  if (!isTipJarEnabled() || !adapter || typeof adapter.getTipProducts !== 'function') {
    return [];
  }
  const force = Boolean(opts?.force);
  if (!force) {
    if (cachedItems && cachedItems.length > 0) {
      return cachedItems;
    }
    if (lastEmptyAttemptAt > 0 && Date.now() - lastEmptyAttemptAt < EMPTY_RETRY_COOLDOWN_MS) {
      return [];
    }
    if (inFlightLoad) {
      return inFlightLoad;
    }
  }

  let promise: Promise<TipJarItem[]> | null = null;
  promise = (async () => {
    try {
      const res = await adapter.getTipProducts({ productIds: [...TIP_JAR_PRODUCT_IDS] });
      if (!res || res.available !== true) {
        lastEmptyAttemptAt = Date.now();
        return [];
      }
      const items = normalizeFetchedProducts(res.products);
      if (items.length > 0) {
        cachedItems = items;
        lastEmptyAttemptAt = 0;
      } else {
        lastEmptyAttemptAt = Date.now();
      }
      return items;
    } catch {
      lastEmptyAttemptAt = Date.now();
      return [];
    } finally {
      if (inFlightLoad === promise) {
        inFlightLoad = null;
      }
    }
  })();

  inFlightLoad = promise;
  return promise;
}

function readNativeErrorCode(err: unknown): string | undefined {
  if (err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string') {
    return (err as { code: string }).code;
  }
  return undefined;
}

export function mapTipPurchaseErrorMessage(code: string | undefined, lang: Lang = 'en'): string {
  const t = copy[lang];
  const storeName = getTipStoreDisplayName();
  switch (code) {
    case 'BILLING_UNAVAILABLE':
      return t.tipJarErrUnavailable.replace('{store}', storeName);
    case 'PURCHASE_IN_PROGRESS':
      return t.tipJarErrInProgress;
    case 'PRODUCT_NOT_FOUND':
      return t.tipJarErrNotFound;
    case 'ITEM_ALREADY_OWNED':
      return t.tipJarErrAlreadyOwned;
    case 'CONSUME_FAILED':
      return t.tipJarErrConsumeFailed;
    case 'VERIFICATION_FAILED':
      return t.tipJarErrVerificationFailed;
    case 'NETWORK_ERROR':
      return t.tipJarErrNetwork;
    case 'INVALID_ARGUMENT':
      return t.tipJarErrInvalid;
    default:
      return t.tipJarErrGeneric;
  }
}

export async function purchaseTipProduct(
  productId: string,
  lang: Lang = 'en',
): Promise<TipPurchaseOutcome> {
  if (!isValidTipProductId(productId) || !TIER_BY_ID.has(productId)) {
    return {
      status: 'error',
      productId,
      code: 'INVALID_ARGUMENT',
      message: mapTipPurchaseErrorMessage('INVALID_ARGUMENT', lang),
    };
  }
  const adapter = activeTipJarAdapter;
  if (!isTipJarEnabled() || !adapter || typeof adapter.purchaseTip !== 'function') {
    return {
      status: 'error',
      productId,
      code: 'BILLING_UNAVAILABLE',
      message: mapTipPurchaseErrorMessage('BILLING_UNAVAILABLE', lang),
    };
  }

  try {
    const res = await adapter.purchaseTip({ productId });
    if (res?.status === 'purchased') {
      return {
        status: 'purchased',
        productId,
        ...(typeof res.transactionId === 'string' && res.transactionId.trim()
          ? { transactionId: res.transactionId.trim() }
          : {}),
      };
    }
    if (res?.status === 'pending') {
      return { status: 'pending', productId };
    }
    if (res?.status === 'cancelled') {
      return { status: 'cancelled', productId };
    }
    return {
      status: 'error',
      productId,
      code: 'PURCHASE_FAILED',
      message: mapTipPurchaseErrorMessage('PURCHASE_FAILED', lang),
    };
  } catch (err) {
    const code = readNativeErrorCode(err);
    if (code === 'REQUEST_CANCELLED') {
      return { status: 'cancelled', productId };
    }
    return {
      status: 'error',
      productId,
      code,
      message: mapTipPurchaseErrorMessage(code, lang),
    };
  }
}
