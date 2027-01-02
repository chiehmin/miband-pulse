import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Camera, ChevronDown, ImagePlus, Loader2, RefreshCw, Sparkles, Trash2, X } from 'lucide-react';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap';
import { useDismissableOverlay } from '../../hooks/useDismissableOverlay';
import { useMealPhotoSrc } from '../../hooks/useMealPhotoSrc';
import { useSwipeToDismiss } from '../../hooks/useSwipeToDismiss';
import { formatAiError, isAiCancelledError } from '../../lib/ai/errors';
import { ApiAuthError, type PulseApiClient } from '../../lib/api';
import { IS_DEMO_MODE } from '../../lib/demoMode';
import { type CopyDict, type Lang, useCopy } from '../../lib/i18n';
import {
  compressMealImageFromBlob,
  compressMealImageFromUrl,
  MealImageError,
  type CompressedMealPhoto,
} from '../../lib/imageCompress';
import { isSamplePreviewActive, isStandaloneMobile } from '../../lib/localAdapter';
import { getMealMediaAdapter } from '../../lib/mealMedia';
import { type AiMealConfidence, MEAL_TYPES, type MealLogRecord, type MealType } from '../../lib/types';
import {
  buildEatenTimestampForDate,
  defaultMealTypeForHm,
  extractHmForMeal,
  getCurrentLocalHm,
  getCurrentLocalIsoDate,
  getMealTypeLabel,
} from './mealUtils';

interface MealComposerModalProps {
  open: boolean;
  lang: Lang;
  api: PulseApiClient | null;
  defaultDate: string;
  todayDate: string;
  editingMeal: MealLogRecord | null;
  aiVisionModel?: string | null;
  onClose: () => void;
  onSaved: (meal: MealLogRecord, previousDate?: string) => void;
  onUnauthorized?: () => void;
}

const useIsomorphicLayoutEffect = typeof document !== 'undefined' ? useLayoutEffect : useEffect;

function mapImageError(err: unknown, t: CopyDict): string {
  if (err instanceof MealImageError) {
    if (err.code === 'too_large') return t.mealErrImageTooLarge;
    return t.mealErrImageDecode;
  }
  return err instanceof Error && err.message ? err.message : t.mealErrImageDecode;
}

export function MealComposerModal({
  open,
  lang,
  api,
  defaultDate,
  todayDate,
  editingMeal,
  aiVisionModel = null,
  onClose,
  onSaved,
  onUnauthorized,
}: MealComposerModalProps) {
  const t = useCopy(lang);
  const tRef = useRef(t);
  tRef.current = t;
  const panelRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const nativeMedia = getMealMediaAdapter();

  const localToday = getCurrentLocalIsoDate();
  const baseMaxDate = todayDate && todayDate > localToday ? todayDate : localToday;
  const effectiveMaxDate =
    editingMeal && editingMeal.date > baseMaxDate ? editingMeal.date : baseMaxDate;

  const [date, setDate] = useState(defaultDate || localToday);
  const [time, setTime] = useState(getCurrentLocalHm());
  const [mealType, setMealType] = useState<MealType>('lunch');
  const [mealTypeTouched, setMealTypeTouched] = useState(false);
  const mealTypeTouchedRef = useRef(false);
  mealTypeTouchedRef.current = mealTypeTouched;
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [calories, setCalories] = useState('');
  const [proteinG, setProteinG] = useState('');
  const [carbsG, setCarbsG] = useState('');
  const [fatG, setFatG] = useState('');
  const [macrosOpen, setMacrosOpen] = useState(false);

  const [newPhoto, setNewPhoto] = useState<CompressedMealPhoto | null>(null);
  const [removeExistingPhoto, setRemoveExistingPhoto] = useState(false);
  const [picking, setPicking] = useState(false);
  const [compressing, setCompressing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [estimating, setEstimating] = useState(false);
  const [pendingAiMetaJson, setPendingAiMetaJson] = useState<string | null | undefined>(undefined);
  const [estimateMeta, setEstimateMeta] = useState<{
    model: string;
    confidence: AiMealConfidence;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const busy = picking || compressing || saving;
  const busyRef = useRef(false);
  const estimateAbortRef = useRef<AbortController | null>(null);
  const apiRef = useRef(api);
  apiRef.current = api;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const onUnauthorizedRef = useRef(onUnauthorized);
  onUnauthorizedRef.current = onUnauthorized;
  const pickIdRef = useRef(0);
  const submitIdRef = useRef(0);
  const prevSessionKeyRef = useRef<string | null>(null);
  const latestDefaultsRef = useRef({ defaultDate, editingMeal });
  latestDefaultsRef.current = { defaultDate, editingMeal };

  useEffect(() => {
    pickIdRef.current += 1;
    submitIdRef.current += 1;
    estimateAbortRef.current?.abort();
    estimateAbortRef.current = null;
    busyRef.current = false;
    setPicking(false);
    setCompressing(false);
    setSaving(false);
    setEstimating(false);
  }, [api]);

  useEffect(() => {
    return () => {
      pickIdRef.current += 1;
      submitIdRef.current += 1;
      estimateAbortRef.current?.abort();
      estimateAbortRef.current = null;
      busyRef.current = false;
    };
  }, []);

  const existingPhotoSrc = useMealPhotoSrc(
    api,
    open && !removeExistingPhoto ? editingMeal : null,
    'full',
  );
  const previewSrc = newPhoto?.photoDataUrl ?? (!removeExistingPhoto ? existingPhotoSrc : null);

  // Initialize form strictly on closed -> open transition or switching editingMeal ID,
  // synchronously before paint so opening Edit never flashes stale/blank fields.
  const sessionKey = open ? (editingMeal?.id ?? '__new__') : null;
  useIsomorphicLayoutEffect(() => {
    if (sessionKey === prevSessionKeyRef.current) return;
    prevSessionKeyRef.current = sessionKey;
    pickIdRef.current += 1;
    submitIdRef.current += 1;
    estimateAbortRef.current?.abort();
    estimateAbortRef.current = null;
    busyRef.current = false;

    if (!sessionKey) {
      setDate('');
      setTime('');
      setMealType('lunch');
      setMealTypeTouched(false);
      setPicking(false);
      setCompressing(false);
      setSaving(false);
      setEstimating(false);
      setPendingAiMetaJson(undefined);
      setEstimateMeta(null);
      setDragging(false);
      setNewPhoto(null);
      setRemoveExistingPhoto(false);
      setError(null);
      setTitle('');
      setNotes('');
      setCalories('');
      setProteinG('');
      setCarbsG('');
      setFatG('');
      setMacrosOpen(false);
      return;
    }

    const { defaultDate: defDate, editingMeal: target } = latestDefaultsRef.current;
    setError(null);
    setPicking(false);
    setCompressing(false);
    setSaving(false);
    setEstimating(false);
    setPendingAiMetaJson(undefined);
    setEstimateMeta(null);
    setDragging(false);
    setNewPhoto(null);
    setRemoveExistingPhoto(false);

    if (target) {
      setDate(target.date);
      setTime(extractHmForMeal(target));
      setMealType(target.mealType);
      setMealTypeTouched(true);
      setTitle(target.title);
      setNotes(target.notes);
      setCalories(target.calories != null ? String(target.calories) : '');
      setProteinG(target.proteinG != null ? String(target.proteinG) : '');
      setCarbsG(target.carbsG != null ? String(target.carbsG) : '');
      setFatG(target.fatG != null ? String(target.fatG) : '');
      setMacrosOpen(target.proteinG != null || target.carbsG != null || target.fatG != null);
    } else {
      const hm = getCurrentLocalHm();
      const nowLocalDate = getCurrentLocalIsoDate();
      // Pair local `hm` with a date <= `nowLocalDate` so a server timezone ahead of the
      // browser cannot combine tomorrow's date with today's clock past `nowSec + 86_400`.
      const initialDate = defDate && defDate <= nowLocalDate ? defDate : nowLocalDate;
      setDate(initialDate);
      setTime(hm);
      setMealType(defaultMealTypeForHm(hm));
      setMealTypeTouched(false);
      setTitle('');
      setNotes('');
      setCalories('');
      setProteinG('');
      setCarbsG('');
      setFatG('');
      setMacrosOpen(false);
    }
  }, [sessionKey]);

  const handleRequestClose = useCallback(() => {
    if (busyRef.current) return;
    estimateAbortRef.current?.abort();
    estimateAbortRef.current = null;
    setEstimating(false);
    onCloseRef.current();
  }, []);

  // Keep overlay active while open so Android hardware back is absorbed (not minimizing the app)
  // while picking/compressing/saving.
  useDismissableOverlay({
    open,
    onDismiss: handleRequestClose,
    refs: [panelRef],
    stopEscapePropagation: true,
    stopBackImmediatePropagation: true,
  });

  const backdropRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<HTMLDivElement | null>(null);

  useDialogFocusTrap(open, panelRef, open);

  useSwipeToDismiss({
    enabled: open && !busy,
    panelRef,
    backdropRef,
    handleRef,
    onDismiss: handleRequestClose,
  });

  if (!open || typeof document === 'undefined') return null;

  const isDemoOrPreview = IS_DEMO_MODE || isSamplePreviewActive();
  const isStandalone = !isDemoOrPreview && isStandaloneMobile();
  const photoHint = isDemoOrPreview
    ? t.mealPickOrDropHintDemo
    : isStandalone
      ? t.mealPickOrDropHintStandalone
      : t.mealPickOrDropHintServer;

  async function processBlob(blob: Blob) {
    if (busyRef.current) return;
    estimateAbortRef.current?.abort();
    estimateAbortRef.current = null;
    setEstimating(false);
    busyRef.current = true;
    const myPickId = ++pickIdRef.current;
    setError(null);
    setCompressing(true);
    try {
      const compressed = await compressMealImageFromBlob(blob);
      if (pickIdRef.current !== myPickId) return;
      setNewPhoto(compressed);
      setRemoveExistingPhoto(false);
      setPendingAiMetaJson(null);
      setEstimateMeta(null);
    } catch (err) {
      if (pickIdRef.current !== myPickId) return;
      setError(mapImageError(err, tRef.current));
    } finally {
      if (pickIdRef.current === myPickId) {
        busyRef.current = false;
        setCompressing(false);
      }
    }
  }

  async function handleNativePick(source: 'camera' | 'photos') {
    if (!nativeMedia || busyRef.current) return;
    estimateAbortRef.current?.abort();
    estimateAbortRef.current = null;
    setEstimating(false);
    busyRef.current = true;
    const myPickId = ++pickIdRef.current;
    setError(null);
    setPicking(true);
    let cleanupTemp: (() => Promise<void>) | undefined;
    try {
      const captured = await nativeMedia.capturePhoto(source);
      if (!captured) return;
      cleanupTemp = captured.cleanup;
      const src = captured.webPath || captured.dataUrl;
      if (!src) return;
      if (pickIdRef.current !== myPickId) return;
      setPicking(false);
      setCompressing(true);
      const compressed = await compressMealImageFromUrl(src);
      if (pickIdRef.current !== myPickId) return;
      setNewPhoto(compressed);
      setRemoveExistingPhoto(false);
      setPendingAiMetaJson(null);
      setEstimateMeta(null);
    } catch (err) {
      if (pickIdRef.current !== myPickId) return;
      setError(mapImageError(err, tRef.current));
    } finally {
      // Always remove raw EXIF-bearing temporary camera files even if cancelled/closed.
      await cleanupTemp?.().catch(() => undefined);
      if (pickIdRef.current === myPickId) {
        busyRef.current = false;
        setPicking(false);
        setCompressing(false);
      }
    }
  }

  function handleFileInputChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || busyRef.current) return;
    void processBlob(file);
  }

  function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    if (busyRef.current) return;
    const file = e.dataTransfer.files?.[0];
    if (!file || !file.type.startsWith('image/')) return;
    void processBlob(file);
  }

  function parseOptionalNumber(raw: string): number | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) && n >= 0 ? n : NaN;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!api || busyRef.current || estimating || estimateAbortRef.current !== null) return;

    const trimmedTitle = title.trim();
    const trimmedNotes = notes.trim();
    const calNum = parseOptionalNumber(calories);
    const pNum = parseOptionalNumber(proteinG);
    const cNum = parseOptionalNumber(carbsG);
    const fNum = parseOptionalNumber(fatG);

    if (
      (calNum !== null && Number.isNaN(calNum)) ||
      (pNum !== null && Number.isNaN(pNum)) ||
      (cNum !== null && Number.isNaN(cNum)) ||
      (fNum !== null && Number.isNaN(fNum))
    ) {
      setError(t.mealValidationNumber);
      return;
    }

    const willHavePhoto = Boolean(newPhoto || (editingMeal?.hasPhoto && !removeExistingPhoto));
    if (!willHavePhoto && !trimmedTitle && !trimmedNotes && calNum === null) {
      setError(t.mealValidationEmpty);
      return;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const isEditing = Boolean(editingMeal);
    const origTime = editingMeal ? extractHmForMeal(editingMeal) : '';
    const fallbackDate = editingMeal?.date ?? effectiveMaxDate;
    const safeDate = date && date <= effectiveMaxDate ? date : fallbackDate;
    const safeTime = time || origTime || '12:00';
    const dateTimeChanged = !editingMeal || safeDate !== editingMeal.date || safeTime !== origTime;

    let timePatch: { eatenTs: number; tzOffsetMin: number } | undefined;
    if (dateTimeChanged) {
      const computed = buildEatenTimestampForDate(safeDate, safeTime);
      if (computed.eatenTs > nowSec + 86_400) {
        setError(t.mealErrFutureTime);
        return;
      }
      timePatch = computed;
    }

    busyRef.current = true;
    const mySubmitId = ++submitIdRef.current;
    const activeApi = api;
    setError(null);
    setSaving(true);
    try {
      const photoPatch = newPhoto
        ? {
            photoDataUrl: newPhoto.photoDataUrl,
            ...(newPhoto.thumbDataUrl ? { thumbDataUrl: newPhoto.thumbDataUrl } : {}),
            photoWidth: newPhoto.width,
            photoHeight: newPhoto.height,
          }
        : removeExistingPhoto
          ? { removePhoto: true }
          : {};

      if (isEditing && editingMeal) {
        const res = await activeApi.updateMeal(editingMeal.id, {
          ...(timePatch ?? {}),
          mealType,
          title: trimmedTitle,
          notes: trimmedNotes,
          calories: calNum,
          proteinG: pNum,
          carbsG: cNum,
          fatG: fNum,
          ...photoPatch,
          ...(pendingAiMetaJson !== undefined ? { aiMetaJson: pendingAiMetaJson } : {}),
        });
        if (submitIdRef.current !== mySubmitId || apiRef.current !== activeApi) return;
        onSavedRef.current(res.meal, editingMeal.date);
      } else {
        const res = await activeApi.createMeal({
          ...(timePatch ?? {}),
          mealType,
          title: trimmedTitle,
          notes: trimmedNotes,
          calories: calNum,
          proteinG: pNum,
          carbsG: cNum,
          fatG: fNum,
          ...(pendingAiMetaJson ? { aiMetaJson: pendingAiMetaJson } : {}),
          ...(newPhoto
            ? {
                photoDataUrl: newPhoto.photoDataUrl,
                ...(newPhoto.thumbDataUrl ? { thumbDataUrl: newPhoto.thumbDataUrl } : {}),
                photoWidth: newPhoto.width,
                photoHeight: newPhoto.height,
              }
            : {}),
        });
        if (submitIdRef.current !== mySubmitId || apiRef.current !== activeApi) return;
        onSavedRef.current(res.meal);
      }
      onCloseRef.current();
    } catch (err) {
      if (submitIdRef.current !== mySubmitId || apiRef.current !== activeApi) return;
      if (err instanceof ApiAuthError) {
        onCloseRef.current();
        onUnauthorizedRef.current?.();
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (submitIdRef.current === mySubmitId && apiRef.current === activeApi) {
        busyRef.current = false;
        setSaving(false);
      }
    }
  }

  return createPortal(
    <div
      ref={backdropRef}
      className="fixed inset-0 z-[70] flex items-end justify-center overscroll-contain bg-black/55 pt-[env(safe-area-inset-top,0px)] backdrop-blur-[2px] sm:items-center sm:p-4"
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={editingMeal ? t.mealComposerEditTitle : t.mealComposerAddTitle}
        className="flex max-h-[min(92dvh,calc(100dvh-env(safe-area-inset-top,0px)-0.5rem))] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-zinc-200/80 bg-white shadow-2xl outline-none dark:border-white/10 dark:bg-zinc-900 sm:max-h-[88dvh] sm:rounded-3xl"
      >
        {/* Header */}
        <div
          ref={handleRef}
          className="shrink-0 border-b border-zinc-200/80 px-4 pt-2 pb-2.5 dark:border-white/10 sm:py-3"
        >
          <div
            aria-hidden="true"
            className="mx-auto mb-1.5 h-1 w-9 rounded-full bg-zinc-300 dark:bg-zinc-700 sm:hidden"
          />
          <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            {editingMeal ? t.mealComposerEditTitle : t.mealComposerAddTitle}
          </h2>
          <button
            type="button"
            onClick={handleRequestClose}
            disabled={busy}
            aria-label={t.mealCloseLabel}
            className="flex h-8 w-8 items-center justify-center rounded-full text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
          </div>
        </div>

        {/* Scrollable form */}
        <form onSubmit={(e) => void handleSubmit(e)} className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 space-y-3.5 overflow-y-auto overscroll-contain px-4 py-3.5">
            {/* Hidden file inputs for Web/PWA */}
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleFileInputChange}
              className="hidden"
              data-testid="meal-file-input"
            />
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={handleFileInputChange}
              className="hidden"
            />

            {/* Photo preview or picker */}
            {previewSrc ? (
              <div className="relative overflow-hidden rounded-2xl border border-zinc-200 bg-zinc-100 dark:border-white/10 dark:bg-zinc-950">
                <img
                  src={previewSrc}
                  alt={title || t.mealsTitle}
                  className="max-h-56 w-full object-cover"
                />
                {(compressing || picking) && (
                  <div className="absolute inset-0 flex items-center justify-center gap-2 bg-black/45 text-xs font-medium text-white">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>{t.mealProcessingPhoto}</span>
                  </div>
                )}
                <div className="absolute right-2 bottom-2 flex flex-wrap items-center justify-end gap-1.5">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (nativeMedia?.isNative) {
                        void handleNativePick('camera');
                      } else {
                        cameraInputRef.current?.click();
                      }
                    }}
                    className="flex items-center gap-1 rounded-full bg-zinc-900/80 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-xs hover:bg-zinc-900 disabled:opacity-50"
                  >
                    <Camera className="h-3 w-3" />
                    <span>{t.mealRetakePhotoBtn}</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (nativeMedia?.isNative) {
                        void handleNativePick('photos');
                      } else {
                        fileInputRef.current?.click();
                      }
                    }}
                    className="flex items-center gap-1 rounded-full bg-zinc-900/80 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-xs hover:bg-zinc-900 disabled:opacity-50"
                  >
                    <RefreshCw className="h-3 w-3" />
                    <span>{t.mealReplacePhotoBtn}</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      estimateAbortRef.current?.abort();
                      estimateAbortRef.current = null;
                      setEstimating(false);
                      setPendingAiMetaJson(null);
                      setEstimateMeta(null);
                      setNewPhoto(null);
                      setRemoveExistingPhoto(true);
                    }}
                    className="flex items-center gap-1 rounded-full bg-rose-600/90 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-xs hover:bg-rose-600 disabled:opacity-50"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>{t.mealRemovePhotoBtn}</span>
                  </button>
                </div>
              </div>
            ) : (
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  if (!busy) setDragging(true);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setDragging(false);
                  }
                }}
                onDrop={handleDrop}
                className={`rounded-2xl border border-dashed p-3.5 text-center transition ${
                  dragging
                    ? 'border-emerald-500 bg-emerald-500/10'
                    : 'border-zinc-300 bg-zinc-50/80 dark:border-white/15 dark:bg-zinc-950/60'
                }`}
              >
                {compressing || picking ? (
                  <div className="flex items-center justify-center gap-2 py-4 text-xs text-zinc-600 dark:text-zinc-300">
                    <Loader2 className="h-4 w-4 animate-spin text-emerald-500" />
                    <span>{t.mealProcessingPhoto}</span>
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          if (nativeMedia?.isNative) {
                            void handleNativePick('camera');
                          } else {
                            cameraInputRef.current?.click();
                          }
                        }}
                        className="flex items-center justify-center gap-1.5 rounded-xl bg-emerald-500/15 py-2.5 text-xs font-semibold text-emerald-700 ring-1 ring-emerald-500/30 transition active:scale-[0.99] hover:bg-emerald-500/20 disabled:opacity-50 dark:bg-emerald-400/15 dark:text-emerald-300 dark:ring-emerald-400/25"
                      >
                        <Camera className="h-4 w-4" />
                        <span>{t.mealTakePhotoBtn}</span>
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          if (nativeMedia?.isNative) {
                            void handleNativePick('photos');
                          } else {
                            fileInputRef.current?.click();
                          }
                        }}
                        className="flex items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-white py-2.5 text-xs font-semibold text-zinc-700 transition active:scale-[0.99] hover:bg-zinc-100 disabled:opacity-50 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                      >
                        <ImagePlus className="h-4 w-4" />
                        <span>{t.mealChoosePhotoBtn}</span>
                      </button>
                    </div>
                    <p className="mt-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                      {photoHint}
                    </p>
                  </>
                )}
              </div>
            )}

            {/* Optional AI photo estimation (shown only when a vision-capable model is configured) */}
            {aiVisionModel && previewSrc && !isDemoOrPreview && (
              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busy || estimating}
                    data-testid="ai-estimate-meal-btn"
                    onClick={() => {
                      if (!api || busyRef.current || estimateAbortRef.current !== null) return;
                      const payload = newPhoto
                        ? { photoDataUrl: newPhoto.photoDataUrl, lang }
                        : editingMeal?.hasPhoto && !removeExistingPhoto
                          ? { mealId: editingMeal.id, lang }
                          : null;
                      if (!payload) return;
                      const activeApi = api;
                      const startSnapshot = {
                        title,
                        calories,
                        proteinG,
                        carbsG,
                        fatG,
                      };
                      const ctrl = new AbortController();
                      estimateAbortRef.current = ctrl;
                      setEstimating(true);
                      setError(null);
                      void activeApi
                        .estimateMealWithAi(payload, ctrl.signal)
                        .then((res) => {
                          if (estimateAbortRef.current !== ctrl || apiRef.current !== activeApi) {
                            return;
                          }
                          const est = res.estimate;
                          if (est.title) {
                            setTitle((prev) => (prev === startSnapshot.title ? est.title : prev));
                          }
                          if (est.mealType && !mealTypeTouchedRef.current) setMealType(est.mealType);
                          if (est.calories != null) {
                            setCalories((prev) =>
                              prev === startSnapshot.calories ? String(est.calories) : prev,
                            );
                          }
                          if (est.proteinG != null) {
                            setProteinG((prev) =>
                              prev === startSnapshot.proteinG ? String(est.proteinG) : prev,
                            );
                          }
                          if (est.carbsG != null) {
                            setCarbsG((prev) =>
                              prev === startSnapshot.carbsG ? String(est.carbsG) : prev,
                            );
                          }
                          if (est.fatG != null) {
                            setFatG((prev) =>
                              prev === startSnapshot.fatG ? String(est.fatG) : prev,
                            );
                          }
                          if (est.proteinG != null || est.carbsG != null || est.fatG != null) {
                            setMacrosOpen(true);
                          }
                          if (est.notes) {
                            setNotes((prev) => (prev.trim() ? prev : est.notes));
                          }
                          setPendingAiMetaJson(
                            JSON.stringify({
                              model: est.model,
                              presetId: est.presetId,
                              confidence: est.confidence,
                              estimatedAt: est.estimatedAt,
                            }),
                          );
                          setEstimateMeta({ model: est.model, confidence: est.confidence });
                        })
                        .catch((err) => {
                          if (estimateAbortRef.current !== ctrl || apiRef.current !== activeApi) {
                            return;
                          }
                          if (isAiCancelledError(err)) return;
                          if (err instanceof ApiAuthError) {
                            onCloseRef.current();
                            onUnauthorizedRef.current?.();
                            return;
                          }
                          setError(formatAiError(err, tRef.current));
                        })
                        .finally(() => {
                          if (estimateAbortRef.current === ctrl) {
                            estimateAbortRef.current = null;
                            setEstimating(false);
                          }
                        });
                    }}
                    className="flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-800 transition hover:bg-emerald-500/15 disabled:opacity-55 dark:border-emerald-400/25 dark:bg-emerald-400/10 dark:text-emerald-300"
                  >
                    {estimating ? (
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5 shrink-0" />
                    )}
                    <span className="truncate">
                      {estimating
                        ? t.aiMealEstimatingBtn
                        : t.aiMealEstimateBtn.replace('{model}', aiVisionModel)}
                    </span>
                  </button>
                  {estimating && (
                    <button
                      type="button"
                      onClick={() => {
                        estimateAbortRef.current?.abort();
                        estimateAbortRef.current = null;
                        setEstimating(false);
                      }}
                      className="shrink-0 whitespace-nowrap rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300"
                    >
                      {t.aiMealEstimateCancelBtn}
                    </button>
                  )}
                </div>
                {estimateMeta && (
                  <p className="text-[11px] leading-snug text-emerald-700 dark:text-emerald-300/90">
                    {t.aiMealEstimateNote
                      .replace('{model}', estimateMeta.model)
                      .replace(
                        '{confidence}',
                        estimateMeta.confidence === 'high'
                          ? t.aiMealConfidenceHigh
                          : estimateMeta.confidence === 'low'
                            ? t.aiMealConfidenceLow
                            : t.aiMealConfidenceMedium,
                      )}
                  </p>
                )}
              </div>
            )}

            {/* Meal type */}
            <div>
              <span className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                {t.mealTypeLabel}
              </span>
              <div className="mt-1.5 grid grid-cols-4 gap-1.5">
                {MEAL_TYPES.map((mt) => {
                  const active = mealType === mt;
                  return (
                    <button
                      key={mt}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setMealType(mt);
                        setMealTypeTouched(true);
                      }}
                      className={`whitespace-nowrap rounded-xl py-1.5 text-xs font-medium transition ${
                        active
                          ? 'bg-emerald-500/15 text-emerald-700 ring-1 ring-emerald-500/35 dark:bg-emerald-400/15 dark:text-emerald-300 dark:ring-emerald-400/30'
                          : 'border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-950/60 dark:text-zinc-300 dark:hover:bg-zinc-800'
                      }`}
                    >
                      {getMealTypeLabel(mt, t)}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Date & Time */}
            <div className="grid grid-cols-2 gap-2.5">
              <label className="block min-w-0">
                <span className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                  {t.mealDateLabel}
                </span>
                <input
                  type="date"
                  value={date}
                  max={effectiveMaxDate}
                  onChange={(e) => setDate(e.target.value)}
                  className="mt-1 block min-h-[34px] w-full min-w-0 max-w-full appearance-none rounded-xl border border-zinc-200 bg-zinc-50/70 px-3 py-2 text-xs text-zinc-900 outline-none focus:border-emerald-500 dark:border-white/10 dark:bg-zinc-950/70 dark:text-zinc-100"
                />
              </label>
              <label className="block min-w-0">
                <span className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                  {t.mealTimeLabel}
                </span>
                <input
                  type="time"
                  value={time}
                  onChange={(e) => {
                    const nextHm = e.target.value;
                    setTime(nextHm);
                    if (!mealTypeTouched && nextHm) {
                      setMealType(defaultMealTypeForHm(nextHm));
                    }
                  }}
                  className="mt-1 block min-h-[34px] w-full min-w-0 max-w-full appearance-none rounded-xl border border-zinc-200 bg-zinc-50/70 px-3 py-2 text-xs text-zinc-900 outline-none focus:border-emerald-500 dark:border-white/10 dark:bg-zinc-950/70 dark:text-zinc-100"
                />
              </label>
            </div>

            {/* Title */}
            <label className="block">
              <span className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                {t.mealTitleLabel}
              </span>
              <input
                type="text"
                value={title}
                maxLength={120}
                placeholder={t.mealTitlePlaceholder}
                onChange={(e) => setTitle(e.target.value)}
                data-testid="meal-title-input"
                className="mt-1 w-full rounded-xl border border-zinc-200 bg-zinc-50/70 px-3 py-2 text-xs text-zinc-900 outline-none placeholder:text-zinc-400 focus:border-emerald-500 dark:border-white/10 dark:bg-zinc-950/70 dark:text-zinc-100 dark:placeholder:text-zinc-500"
              />
            </label>

            {/* Calories */}
            <label className="block">
              <span className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                {t.mealCaloriesLabel}
              </span>
              <div className="relative mt-1">
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={20000}
                  step={1}
                  value={calories}
                  placeholder="0"
                  onChange={(e) => setCalories(e.target.value)}
                  data-testid="meal-calories-input"
                  className="w-full rounded-xl border border-zinc-200 bg-zinc-50/70 py-2 pr-12 pl-3 text-xs tabular-nums text-zinc-900 outline-none placeholder:text-zinc-400 focus:border-emerald-500 dark:border-white/10 dark:bg-zinc-950/70 dark:text-zinc-100 dark:placeholder:text-zinc-500"
                />
                <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[11px] text-zinc-400">
                  kcal
                </span>
              </div>
            </label>

            {/* Notes */}
            <label className="block">
              <span className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                {t.mealNotesLabel}
              </span>
              <textarea
                rows={2}
                value={notes}
                maxLength={1000}
                placeholder={t.mealNotesPlaceholder}
                onChange={(e) => setNotes(e.target.value)}
                className="mt-1 w-full resize-none rounded-xl border border-zinc-200 bg-zinc-50/70 px-3 py-2 text-xs text-zinc-900 outline-none placeholder:text-zinc-400 focus:border-emerald-500 dark:border-white/10 dark:bg-zinc-950/70 dark:text-zinc-100 dark:placeholder:text-zinc-500"
              />
            </label>

            {/* Collapsible Macros */}
            <div>
              <button
                type="button"
                aria-expanded={macrosOpen}
                onClick={() => setMacrosOpen((v) => !v)}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
              >
                <span>{t.mealMacrosToggle}</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform ${macrosOpen ? 'rotate-180' : ''}`}
                />
              </button>
              {macrosOpen && (
                <div className="mt-2 grid grid-cols-3 gap-2">
                  <label className="block min-w-0">
                    <span className="block truncate text-[10px] font-medium text-zinc-500 dark:text-zinc-400">
                      {t.mealMacroProteinLabel}
                    </span>
                    <input
                      type="number"
                      inputMode="decimal"
                      min={0}
                      max={2000}
                      step="0.1"
                      value={proteinG}
                      onChange={(e) => setProteinG(e.target.value)}
                      className="mt-1 w-full min-w-0 rounded-xl border border-zinc-200 bg-zinc-50/70 px-2.5 py-1.5 text-xs tabular-nums text-zinc-900 outline-none focus:border-emerald-500 dark:border-white/10 dark:bg-zinc-950/70 dark:text-zinc-100"
                    />
                  </label>
                  <label className="block min-w-0">
                    <span className="block truncate text-[10px] font-medium text-zinc-500 dark:text-zinc-400">
                      {t.mealMacroCarbsLabel}
                    </span>
                    <input
                      type="number"
                      inputMode="decimal"
                      min={0}
                      max={2000}
                      step="0.1"
                      value={carbsG}
                      onChange={(e) => setCarbsG(e.target.value)}
                      className="mt-1 w-full min-w-0 rounded-xl border border-zinc-200 bg-zinc-50/70 px-2.5 py-1.5 text-xs tabular-nums text-zinc-900 outline-none focus:border-emerald-500 dark:border-white/10 dark:bg-zinc-950/70 dark:text-zinc-100"
                    />
                  </label>
                  <label className="block min-w-0">
                    <span className="block truncate text-[10px] font-medium text-zinc-500 dark:text-zinc-400">
                      {t.mealMacroFatLabel}
                    </span>
                    <input
                      type="number"
                      inputMode="decimal"
                      min={0}
                      max={2000}
                      step="0.1"
                      value={fatG}
                      onChange={(e) => setFatG(e.target.value)}
                      className="mt-1 w-full min-w-0 rounded-xl border border-zinc-200 bg-zinc-50/70 px-2.5 py-1.5 text-xs tabular-nums text-zinc-900 outline-none focus:border-emerald-500 dark:border-white/10 dark:bg-zinc-950/70 dark:text-zinc-100"
                    />
                  </label>
                </div>
              )}
            </div>
          </div>

          {/* Sticky error banner above footer so photo/validation errors are always visible */}
          {error && (
            <div
              role="alert"
              className="mx-4 mb-2 shrink-0 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 [overflow-wrap:anywhere] dark:text-rose-300"
            >
              {error}
            </div>
          )}

          {/* Footer actions */}
          <div className="flex shrink-0 items-center gap-2 border-t border-zinc-200/80 px-4 pt-3 pb-[calc(env(safe-area-inset-bottom,0px)+0.75rem)] dark:border-white/10 sm:pb-3">
            <button
              type="button"
              onClick={handleRequestClose}
              disabled={busy}
              className="flex-1 rounded-xl border border-zinc-200 bg-white py-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              disabled={busy || estimating}
              data-testid="meal-save-btn"
              className="flex flex-[2] items-center justify-center gap-1.5 rounded-xl bg-emerald-500 py-2.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50 dark:bg-emerald-400 dark:hover:bg-emerald-300"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{saving ? t.mealSavingBtn : t.mealSaveBtn}</span>
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
