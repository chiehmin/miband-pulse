import { useEffect, useRef, useState } from 'react';
import { Trash2, UtensilsCrossed } from 'lucide-react';
import { ApiAuthError, type PulseApiClient } from '../../lib/api';
import { IS_DEMO_MODE } from '../../lib/demoMode';
import { type Lang, useCopy } from '../../lib/i18n';
import { formatBytesCompact } from '../../lib/imageCompress';
import { isSamplePreviewActive, isStandaloneMobile } from '../../lib/localAdapter';
import type { MealStorageInfo } from '../../lib/types';
import { formatTemplate } from '../meals/mealUtils';

interface MealStorageCardProps {
  lang: Lang;
  api: PulseApiClient;
  mealsRevision?: number;
  onMealsCleared?: () => void;
  onUnauthorized?: () => void;
}

export function MealStorageCard({
  lang,
  api,
  mealsRevision = 0,
  onMealsCleared,
  onUnauthorized,
}: MealStorageCardProps) {
  const t = useCopy(lang);
  const [info, setInfo] = useState<MealStorageInfo | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const busyRef = useRef(false);
  const apiRef = useRef(api);
  apiRef.current = api;
  const onUnauthorizedRef = useRef(onUnauthorized);
  onUnauthorizedRef.current = onUnauthorized;
  const onMealsClearedRef = useRef(onMealsCleared);
  onMealsClearedRef.current = onMealsCleared;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      busyRef.current = false;
    };
  }, []);

  // Disarm confirmation & reset transient state whenever switching user/session/sample preview.
  useEffect(() => {
    busyRef.current = false;
    setConfirmClear(false);
    setInfo(null);
    setMessage(null);
    setError(null);
    setBusy(false);
  }, [api]);

  useEffect(() => {
    let active = true;
    const activeApi = api;
    void activeApi
      .getMealStorage()
      .then((res) => {
        if (active && apiRef.current === activeApi) {
          setInfo(res);
          setError(null);
        }
      })
      .catch((err) => {
        if (!active || apiRef.current !== activeApi) return;
        if (err instanceof ApiAuthError) {
          onUnauthorizedRef.current?.();
        } else {
          setMessage(null);
          setError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      active = false;
    };
  }, [api, mealsRevision]);

  const isDemoOrPreview = IS_DEMO_MODE || isSamplePreviewActive();
  const isStandalone = !isDemoOrPreview && isStandaloneMobile();
  const desc = isDemoOrPreview
    ? t.mealStorageDescDemo
    : isStandalone
      ? t.mealStorageDesc
      : t.mealStorageDescServer;
  const confirmTemplate = isDemoOrPreview
    ? t.mealStorageClearConfirmDemo
    : t.mealStorageClearConfirm;

  async function handleClearAll() {
    if (busyRef.current) return;
    busyRef.current = true;
    const activeApi = apiRef.current;
    setConfirmClear(false);
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await activeApi.deleteAllMeals();
      if (!mountedRef.current || apiRef.current !== activeApi) return;
      setInfo({ count: 0, photoCount: 0, photoBytes: 0 });
      setMessage(t.mealStorageClearDone);
      // Parent bumps `mealsRevision`, triggering the single storage refresh effect above.
      onMealsClearedRef.current?.();
    } catch (err) {
      if (!mountedRef.current || apiRef.current !== activeApi) return;
      if (err instanceof ApiAuthError) {
        onUnauthorizedRef.current?.();
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current && apiRef.current === activeApi) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }

  return (
    <div className="rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:col-span-2 md:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
          <UtensilsCrossed className="h-3.5 w-3.5 text-orange-500 dark:text-orange-400" />
          <span>{t.mealStorageTitle}</span>
        </h3>
        {info && (
          <span className="rounded-full bg-zinc-100 px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
            {formatTemplate(t.mealStorageSummary, {
              count: info.count,
              photos: info.photoCount,
              size: formatBytesCompact(info.photoBytes),
            })}
          </span>
        )}
      </div>
      <p className="mt-2 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">{desc}</p>
      {error && (
        <div className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}
      {message && (
        <div className="mt-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
          {message}
        </div>
      )}
      {confirmClear ? (
        <div className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3">
          <p className="text-xs leading-relaxed text-rose-800 dark:text-rose-200">
            {formatTemplate(confirmTemplate, { count: info?.count ?? 0 })}
          </p>
          <div className="mt-2.5 flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleClearAll()}
              className="flex-1 rounded-lg bg-rose-600 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
            >
              {t.mealDeleteConfirmBtn}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmClear(false)}
              className="flex-1 rounded-lg border border-zinc-200 bg-white py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300"
            >
              {t.cancel}
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          disabled={busy || !info || (info.count === 0 && info.photoBytes === 0)}
          onClick={() => setConfirmClear(true)}
          className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-50 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-white/10 dark:bg-zinc-950/70 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          <Trash2 className="h-3.5 w-3.5" />
          <span>{t.mealStorageClearBtn}</span>
        </button>
      )}
    </div>
  );
}
