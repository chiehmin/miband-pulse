import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, Pencil, Sparkles, Trash2, X } from 'lucide-react';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap';
import { useDismissableOverlay } from '../../hooks/useDismissableOverlay';
import { useSwipeToDismiss } from '../../hooks/useSwipeToDismiss';
import { ApiAuthError, type PulseApiClient } from '../../lib/api';
import { type Lang, useCopy } from '../../lib/i18n';
import type { MealLogRecord } from '../../lib/types';
import {
  extractHmForMeal,
  formatMealDateHeading,
  getMealTypeBadgeClass,
  getMealTypeLabel,
  MealPhotoImg,
} from './mealUtils';

interface MealDetailModalProps {
  meal: MealLogRecord | null;
  dismissEnabled?: boolean;
  lang: Lang;
  api: PulseApiClient | null;
  todayDate: string;
  onClose: () => void;
  onEdit: (meal: MealLogRecord) => void;
  onDeleted: (meal: MealLogRecord) => void;
  onUnauthorized?: () => void;
}

export function MealDetailModal({
  meal,
  dismissEnabled = true,
  lang,
  api,
  todayDate,
  onClose,
  onEdit,
  onDeleted,
  onUnauthorized,
}: MealDetailModalProps) {
  const t = useCopy(lang);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<HTMLDivElement | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const deletingRef = useRef(false);
  const deleteSeqRef = useRef(0);
  const apiRef = useRef(api);
  apiRef.current = api;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onDeletedRef = useRef(onDeleted);
  onDeletedRef.current = onDeleted;
  const onUnauthorizedRef = useRef(onUnauthorized);
  onUnauthorizedRef.current = onUnauthorized;
  const activeMealIdRef = useRef<string | null>(meal?.id ?? null);
  activeMealIdRef.current = meal?.id ?? null;

  useEffect(() => {
    deleteSeqRef.current += 1;
    activeMealIdRef.current = meal?.id ?? null;
    deletingRef.current = false;
    setConfirmDelete(false);
    setDeleting(false);
    setError(null);
  }, [meal?.id, api]);

  useEffect(() => {
    return () => {
      deleteSeqRef.current += 1;
      activeMealIdRef.current = null;
      deletingRef.current = false;
    };
  }, []);

  const handleRequestClose = useCallback(() => {
    if (deletingRef.current) return;
    onCloseRef.current();
  }, []);

  useDismissableOverlay({
    open: Boolean(meal) && dismissEnabled,
    onDismiss: handleRequestClose,
    refs: [panelRef],
    stopEscapePropagation: true,
    stopBackImmediatePropagation: true,
  });

  useDialogFocusTrap(Boolean(meal), panelRef, Boolean(meal) && dismissEnabled);

  useSwipeToDismiss({
    enabled: Boolean(meal) && dismissEnabled && !deleting,
    panelRef,
    backdropRef,
    handleRef,
    onDismiss: handleRequestClose,
  });

  if (!meal || typeof document === 'undefined') return null;

  const hasMacros = meal.proteinG != null || meal.carbsG != null || meal.fatG != null;
  const hasValidAiMeta = (() => {
    if (!meal.aiMetaJson) return false;
    try {
      const parsed = JSON.parse(meal.aiMetaJson) as { model?: unknown } | null;
      return Boolean(parsed && typeof parsed.model === 'string' && parsed.model.trim().length > 0);
    } catch {
      return false;
    }
  })();

  async function handleConfirmDelete() {
    if (!api || !meal || deletingRef.current) return;
    deletingRef.current = true;
    const deleteSeq = ++deleteSeqRef.current;
    const activeApi = api;
    const target = meal;
    setDeleting(true);
    setError(null);
    try {
      await activeApi.deleteMeal(target.id);
      if (
        deleteSeqRef.current !== deleteSeq ||
        activeMealIdRef.current !== target.id ||
        apiRef.current !== activeApi
      ) {
        return;
      }
      onDeletedRef.current(target);
      onCloseRef.current();
    } catch (err) {
      if (
        deleteSeqRef.current !== deleteSeq ||
        activeMealIdRef.current !== target.id ||
        apiRef.current !== activeApi
      ) {
        return;
      }
      if (err instanceof ApiAuthError) {
        onCloseRef.current();
        onUnauthorizedRef.current?.();
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (
        deleteSeqRef.current === deleteSeq &&
        activeMealIdRef.current === target.id &&
        apiRef.current === activeApi
      ) {
        deletingRef.current = false;
        setDeleting(false);
      }
    }
  }

  return createPortal(
    <div
      ref={backdropRef}
      className="fixed inset-0 z-[60] flex items-end justify-center overscroll-contain bg-black/65 pt-[env(safe-area-inset-top,0px)] backdrop-blur-[2px] sm:items-center sm:p-4"
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={meal.title || t.mealUntitled}
        className="flex max-h-[min(92dvh,calc(100dvh-env(safe-area-inset-top,0px)-0.5rem))] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-zinc-200/80 bg-white shadow-2xl outline-none dark:border-white/10 dark:bg-zinc-900 sm:max-h-[88dvh] sm:rounded-3xl"
      >
        <div
          ref={handleRef}
          className="shrink-0 border-b border-zinc-200/80 px-4 pt-2 pb-2.5 dark:border-white/10 sm:py-3"
        >
          <div
            aria-hidden="true"
            className="mx-auto mb-1.5 h-1 w-9 rounded-full bg-zinc-300 dark:bg-zinc-700 sm:hidden"
          />
          <div className="flex items-center justify-between">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${getMealTypeBadgeClass(meal.mealType)}`}
            >
              {getMealTypeLabel(meal.mealType, t)}
            </span>
            <span className="truncate text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
              {formatMealDateHeading(meal.date, todayDate, lang, t)} · {extractHmForMeal(meal)}
            </span>
          </div>
          <button
            type="button"
            disabled={deleting}
            onClick={handleRequestClose}
            aria-label={t.mealCloseLabel}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-zinc-800"
          >
            <X className="h-4 w-4" />
          </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain">
          {meal.hasPhoto && (
            <div className="flex items-center justify-center bg-zinc-950">
              <MealPhotoImg
                api={api}
                meal={meal}
                variant="full"
                alt={meal.title || t.mealUntitled}
                className="max-h-[52dvh] w-full object-contain"
                placeholderClassName="flex h-48 w-full items-center justify-center bg-zinc-900 text-zinc-500"
                iconClassName="h-8 w-8"
              />
            </div>
          )}

          <div className="space-y-3 px-4 py-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="break-words text-base font-bold text-zinc-900 dark:text-zinc-100">
                  {meal.title || t.mealUntitled}
                </h2>
                {hasValidAiMeta && (
                  <span className="mt-1 inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:bg-emerald-400/12 dark:text-emerald-300">
                    <Sparkles className="h-2.5 w-2.5" />
                    <span>{t.aiMealBadge}</span>
                  </span>
                )}
              </div>
              {meal.calories != null && (
                <div className="shrink-0 rounded-xl bg-orange-500/12 px-2.5 py-1 text-right tabular-nums dark:bg-orange-400/12">
                  <span className="text-sm font-bold text-orange-700 dark:text-orange-300">
                    {Math.round(meal.calories).toLocaleString()}
                  </span>
                  <span className="ml-0.5 text-[10px] font-medium text-orange-600/80 dark:text-orange-300/80">
                    kcal
                  </span>
                </div>
              )}
            </div>

            {meal.notes && (
              <p className="break-words whitespace-pre-wrap text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
                {meal.notes}
              </p>
            )}

            {hasMacros && (
              <div className="grid grid-cols-3 gap-2 tabular-nums">
                <div className="rounded-xl bg-zinc-100/90 p-2.5 text-center dark:bg-zinc-950/75">
                  <div className="text-[10px] text-zinc-500 dark:text-zinc-400">
                    {t.mealMacroProteinShort}
                  </div>
                  <div className="mt-0.5 text-sm font-bold text-zinc-900 dark:text-zinc-100">
                    {meal.proteinG != null ? `${meal.proteinG}g` : '—'}
                  </div>
                </div>
                <div className="rounded-xl bg-zinc-100/90 p-2.5 text-center dark:bg-zinc-950/75">
                  <div className="text-[10px] text-zinc-500 dark:text-zinc-400">
                    {t.mealMacroCarbsShort}
                  </div>
                  <div className="mt-0.5 text-sm font-bold text-zinc-900 dark:text-zinc-100">
                    {meal.carbsG != null ? `${meal.carbsG}g` : '—'}
                  </div>
                </div>
                <div className="rounded-xl bg-zinc-100/90 p-2.5 text-center dark:bg-zinc-950/75">
                  <div className="text-[10px] text-zinc-500 dark:text-zinc-400">
                    {t.mealMacroFatShort}
                  </div>
                  <div className="mt-0.5 text-sm font-bold text-zinc-900 dark:text-zinc-100">
                    {meal.fatG != null ? `${meal.fatG}g` : '—'}
                  </div>
                </div>
              </div>
            )}

            {error && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                {error}
              </div>
            )}

            {confirmDelete && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3">
                <p className="text-xs leading-relaxed text-rose-800 dark:text-rose-200">
                  {t.mealDeleteConfirm}
                </p>
                <div className="mt-2.5 flex items-center gap-2">
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={() => void handleConfirmDelete()}
                    className="flex flex-1 items-center justify-center gap-1 rounded-lg bg-rose-600 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                  >
                    {deleting && <Loader2 className="h-3 w-3 animate-spin" />}
                    <span>{deleting ? t.mealDeletingBtn : t.mealDeleteConfirmBtn}</span>
                  </button>
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={() => setConfirmDelete(false)}
                    className="flex-1 rounded-lg border border-zinc-200 bg-white py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300"
                  >
                    {t.cancel}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2 border-t border-zinc-200/80 px-4 pt-3 pb-[calc(env(safe-area-inset-bottom,0px)+0.75rem)] dark:border-white/10 sm:pb-3">
          <button
            type="button"
            disabled={deleting}
            onClick={() => {
              if (!deletingRef.current) onEdit(meal);
            }}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-white py-2.5 text-xs font-semibold text-zinc-800 hover:bg-zinc-50 disabled:opacity-50 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
          >
            <Pencil className="h-3.5 w-3.5" />
            <span>{t.mealEditBtn}</span>
          </button>
          <button
            type="button"
            disabled={deleting}
            onClick={() => setConfirmDelete(true)}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 py-2.5 text-xs font-semibold text-rose-700 hover:bg-rose-500/20 disabled:opacity-50 dark:text-rose-300"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>{t.mealDeleteBtn}</span>
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
