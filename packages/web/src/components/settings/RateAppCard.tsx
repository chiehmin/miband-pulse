import { ExternalLink, Star } from 'lucide-react';
import { type Lang, useCopy } from '../../lib/i18n';
import {
  getStoreReviewDisplayName,
  getStoreReviewUrl,
  isStoreReviewEntryEnabled,
  markStoreReviewRatedManually,
} from '../../lib/storeReview';

interface RateAppCardProps {
  lang: Lang;
}

/**
 * Permanent manual store-review entry rendered in Settings strictly on native
 * App Store / Google Play builds. Links directly to the store's review page
 * (never to the throttled native `requestReview` API, per Apple HIG & Play guidance)
 * and marks `ratedManuallyAt` on click so automatic prompts stop interrupting.
 */
export function RateAppCard({ lang }: RateAppCardProps) {
  const t = useCopy(lang);
  if (!isStoreReviewEntryEnabled()) return null;
  const reviewUrl = getStoreReviewUrl();
  if (!reviewUrl) return null;

  const storeName = getStoreReviewDisplayName();

  return (
    <section
      aria-label={t.rateAppTitle}
      data-testid="settings-rate-app-section"
      className="rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:col-span-2 md:flex md:items-center md:justify-between md:gap-5 md:p-5"
    >
      <div className="min-w-0">
        <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-100">
          <Star className="h-3.5 w-3.5 shrink-0 text-amber-500 dark:text-amber-400" aria-hidden="true" />
          <span>{t.rateAppTitle}</span>
        </h3>
        <p className="mt-1.5 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
          {t.rateAppDesc.replace('{store}', storeName)}
        </p>
      </div>
      <a
        href={reviewUrl}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="settings-rate-app-btn"
        onClick={() => markStoreReviewRatedManually()}
        className="mt-3 flex w-full shrink-0 items-center justify-center gap-2 rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-2.5 text-xs font-semibold text-zinc-800 transition active:scale-[0.99] hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-800 dark:border-white/10 dark:bg-zinc-950/70 dark:text-zinc-100 dark:hover:border-amber-400/35 dark:hover:bg-amber-400/10 dark:hover:text-amber-300 md:mt-0 md:w-auto"
      >
        <Star className="h-3.5 w-3.5 text-amber-500 dark:text-amber-400" aria-hidden="true" />
        <span>{t.rateAppBtn.replace('{store}', storeName)}</span>
        <ExternalLink className="h-3.5 w-3.5 opacity-70" aria-hidden="true" />
      </a>
    </section>
  );
}
