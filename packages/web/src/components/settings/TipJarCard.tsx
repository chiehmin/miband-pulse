import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  Check,
  ChevronRight,
  Clock,
  Coffee,
  Loader2,
  X,
} from 'lucide-react';
import { useDismissableOverlay } from '../../hooks/useDismissableOverlay';
import { useSwipeToDismiss } from '../../hooks/useSwipeToDismiss';
import { lockBodyScroll } from '../../lib/bodyScrollLock';
import { type Lang, useCopy } from '../../lib/i18n';
import { markStoreReviewTipPurchased } from '../../lib/storeReview';
import {
  getTipStoreDisplayName,
  isTipJarEnabled,
  loadTipJarProducts,
  purchaseTipProduct,
  type TipJarItem,
  type TipPurchaseOutcome,
} from '../../lib/tipJar';

interface TipJarCardProps {
  lang: Lang;
}

interface TipJarDialogContentProps {
  lang: Lang;
  items: readonly TipJarItem[];
  storeName: 'App Store' | 'Google Play';
  purchasingId: string | null;
  outcome: TipPurchaseOutcome | null;
  onSelectTier: (item: TipJarItem) => void;
  onClose: () => void;
  panelRef?: RefObject<HTMLDivElement | null>;
  handleRef?: RefObject<HTMLDivElement | null>;
}

/**
 * Pure presentation of the tip jar bottom-sheet / modal dialog (exported for SSR snapshot tests).
 */
export function TipJarDialogContent({
  lang,
  items,
  storeName,
  purchasingId,
  outcome,
  onSelectTier,
  onClose,
  panelRef,
  handleRef,
}: TipJarDialogContentProps) {
  const t = useCopy(lang);
  const isBusy = purchasingId !== null;

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="tip-jar-dialog-title"
      data-testid="tip-jar-sheet"
      data-no-swipe="true"
      className="flex max-h-[85vh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl border border-zinc-200/90 bg-white shadow-2xl dark:border-white/10 dark:bg-zinc-900 sm:rounded-2xl"
    >
      <div
        ref={handleRef}
        className="shrink-0 border-b border-zinc-200/80 px-5 pt-2.5 pb-3 dark:border-white/10 sm:pt-4"
      >
        <div
          aria-hidden="true"
          className="mx-auto mb-2 h-1 w-9 rounded-full bg-zinc-300 dark:bg-zinc-700 sm:hidden"
        />
        <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2
            id="tip-jar-dialog-title"
            className="flex items-center gap-1.5 text-sm font-bold tracking-tight text-zinc-900 dark:text-zinc-100"
          >
            <Coffee className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            <span>{t.tipJarBtn}</span>
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
            {t.tipJarSheetDesc}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={isBusy}
          aria-label={t.tipJarCloseLabel}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-800 disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
        >
          <X className="h-4 w-4" />
        </button>
        </div>
      </div>

      <div className="safe-bottom flex-1 space-y-3 overflow-y-auto px-5 pt-3.5">
        {outcome?.status === 'purchased' && (
          <div
            role="status"
            data-testid="tip-jar-status-banner"
            className="flex items-start gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2.5 text-xs leading-relaxed text-emerald-700 dark:text-emerald-300"
          >
            <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t.tipJarSuccessMsg}</span>
          </div>
        )}

        {outcome?.status === 'pending' && (
          <div
            role="status"
            data-testid="tip-jar-status-banner"
            className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs leading-relaxed text-amber-800 dark:text-amber-300"
          >
            <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t.tipJarPendingMsg}</span>
          </div>
        )}

        {outcome?.status === 'error' && outcome.code === 'CONSUME_FAILED' && (
          <div
            role="status"
            data-testid="tip-jar-status-banner"
            className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs leading-relaxed text-amber-800 dark:text-amber-300"
          >
            <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{outcome.message}</span>
          </div>
        )}

        {outcome?.status === 'error' && outcome.code !== 'CONSUME_FAILED' && (
          <div
            role="alert"
            data-testid="tip-jar-status-banner"
            className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 text-xs leading-relaxed text-rose-700 dark:text-rose-300"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{outcome.message}</span>
          </div>
        )}

        <div className="space-y-2">
          {items.map((item) => {
            const isLoadingThis = purchasingId === item.id;
            const isFeatured = Boolean(item.badgeKey);
            const label = t[item.labelKey] || item.storeTitle;
            const description = t[item.descKey] || item.storeDescription;
            const badge = item.badgeKey ? t[item.badgeKey] : undefined;

            return (
              <button
                key={item.id}
                type="button"
                disabled={isBusy}
                data-testid={`tip-jar-tier-${item.suffix}`}
                onClick={() => onSelectTier(item)}
                className={`flex min-h-[3.5rem] w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition active:scale-[0.99] disabled:opacity-60 ${
                  isFeatured
                    ? 'border-amber-500/45 bg-amber-500/[0.08] hover:bg-amber-500/[0.14] dark:border-amber-400/40 dark:bg-amber-400/[0.1] dark:hover:bg-amber-400/[0.16]'
                    : 'border-zinc-200/90 bg-zinc-50/70 hover:bg-zinc-100/90 dark:border-white/10 dark:bg-zinc-950/50 dark:hover:bg-zinc-800/70'
                }`}
              >
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="text-[13px] font-semibold text-zinc-900 dark:text-zinc-100">
                      {label}
                    </span>
                    {badge && (
                      <span className="whitespace-nowrap rounded-md bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-zinc-950 dark:bg-amber-400">
                        {badge}
                      </span>
                    )}
                  </span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-zinc-600 dark:text-zinc-400">
                    {description}
                  </span>
                </span>

                <span
                  className={`inline-flex min-h-[2rem] min-w-[4.75rem] shrink-0 items-center justify-center rounded-lg px-2.5 py-1 text-xs font-bold tabular-nums ${
                    isFeatured
                      ? 'bg-amber-500 text-zinc-950 dark:bg-amber-400'
                      : 'bg-white text-zinc-900 ring-1 ring-zinc-200 dark:bg-zinc-900 dark:text-zinc-100 dark:ring-white/15'
                  }`}
                >
                  {isLoadingThis ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-label={t.tipJarProcessing} />
                  ) : (
                    item.displayPrice
                  )}
                </span>
              </button>
            );
          })}
        </div>

        <p className="pb-1 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
          {t.tipJarFootnote.replace('{store}', storeName)}
        </p>
      </div>
    </div>
  );
}

/**
 * Voluntary consumable tip jar rendered in Settings strictly on native App Store / Play Store
 * builds once at least one configured IAP product is returned by StoreKit 2 / Play Billing.
 * Renders `null` on sideload, Web/PWA, public Demo builds, offline startup, or before store
 * products are configured.
 */
export function TipJarCard({ lang }: TipJarCardProps) {
  const t = useCopy(lang);
  const eligible = isTipJarEnabled();
  const [items, setItems] = useState<TipJarItem[]>([]);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [purchasingId, setPurchasingId] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<TipPurchaseOutcome | null>(null);

  const mountedRef = useRef(true);
  const purchasingRef = useRef<string | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    if (!eligible) {
      setItems([]);
      return () => {
        mountedRef.current = false;
      };
    }
    let active = true;
    void loadTipJarProducts().then((loaded) => {
      if (active && mountedRef.current) {
        setItems(loaded);
      }
    });
    return () => {
      active = false;
      mountedRef.current = false;
    };
  }, [eligible]);

  const closeSheet = useCallback(() => {
    if (purchasingRef.current) return;
    setSheetOpen(false);
    setOutcome(null);
  }, []);

  useDismissableOverlay({
    open: sheetOpen,
    onDismiss: closeSheet,
    refs: [panelRef],
    stopEscapePropagation: true,
    stopBackImmediatePropagation: true,
  });

  useEffect(() => {
    if (!sheetOpen) return;
    return lockBodyScroll();
  }, [sheetOpen]);

  const backdropRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<HTMLDivElement | null>(null);
  useSwipeToDismiss({
    enabled: sheetOpen && purchasingId === null,
    panelRef,
    backdropRef,
    handleRef,
    onDismiss: closeSheet,
  });

  const handleSelectTier = useCallback(
    async (item: TipJarItem) => {
      if (purchasingRef.current) return;
      purchasingRef.current = item.id;
      setPurchasingId(item.id);
      setOutcome(null);
      const result = await purchaseTipProduct(item.id, lang);
      purchasingRef.current = null;
      if (!mountedRef.current) return;
      setPurchasingId(null);
      if (result.status === 'cancelled') {
        setOutcome(null);
        return;
      }
      if (result.status === 'purchased') {
        markStoreReviewTipPurchased();
      }
      setOutcome(result);
    },
    [lang],
  );

  if (!eligible || items.length === 0) {
    return null;
  }

  const storeName = getTipStoreDisplayName();

  return (
    <>
      <section
        aria-label={t.tipJarTitle}
        data-testid="settings-tip-jar-section"
        className="rounded-2xl border border-amber-500/25 bg-gradient-to-br from-amber-500/[0.06] via-white to-white p-4 shadow-xs dark:border-amber-400/20 dark:from-amber-400/[0.07] dark:via-zinc-900/75 dark:to-zinc-900/70 dark:shadow-none md:col-span-2 md:flex md:items-center md:justify-between md:gap-5 md:p-5"
      >
        <div className="min-w-0">
          <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-100">
            <Coffee className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            <span>{t.tipJarTitle}</span>
          </h3>
          <p className="mt-1.5 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
            {t.tipJarCardDesc}
          </p>
        </div>
        <button
          type="button"
          data-testid="settings-tip-jar-btn"
          onClick={() => {
            setOutcome(null);
            setSheetOpen(true);
          }}
          className="mt-3 flex w-full shrink-0 items-center justify-center gap-2 rounded-xl border border-amber-500/35 bg-amber-500/15 px-4 py-2.5 text-xs font-semibold text-amber-800 transition active:scale-[0.99] hover:bg-amber-500/25 dark:border-amber-400/30 dark:bg-amber-400/15 dark:text-amber-300 dark:hover:bg-amber-400/25 md:mt-0 md:w-auto"
        >
          <Coffee className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t.tipJarBtn}</span>
          <ChevronRight className="h-3.5 w-3.5 opacity-75" aria-hidden="true" />
        </button>
      </section>

      {sheetOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={backdropRef}
            className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 backdrop-blur-[2px] sm:items-center sm:p-4"
          >
            <TipJarDialogContent
              lang={lang}
              items={items}
              storeName={storeName}
              purchasingId={purchasingId}
              outcome={outcome}
              onSelectTier={(item) => void handleSelectTier(item)}
              onClose={closeSheet}
              panelRef={panelRef}
              handleRef={handleRef}
            />
          </div>,
          document.body,
        )}
    </>
  );
}
