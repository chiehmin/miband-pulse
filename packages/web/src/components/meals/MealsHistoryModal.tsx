import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Camera,
  ChevronRight,
  LayoutGrid,
  List,
  Loader2,
  Search,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap';
import { useDismissableOverlay } from '../../hooks/useDismissableOverlay';
import { useSwipeToDismiss } from '../../hooks/useSwipeToDismiss';
import { ApiAuthError, type PulseApiClient } from '../../lib/api';
import { type Lang, useCopy } from '../../lib/i18n';
import {
  MEAL_TYPES,
  type MealHistoryCursor,
  type MealLogRecord,
  type MealType,
} from '../../lib/types';
import {
  extractHmForMeal,
  formatMealDateHeading,
  getMealTypeBadgeClass,
  getMealTypeLabel,
  MealPhotoImg,
} from './mealUtils';

const PAGE_SIZE = 30;

interface MealsHistoryModalProps {
  open: boolean;
  dismissEnabled: boolean;
  lang: Lang;
  api: PulseApiClient | null;
  todayDate: string;
  mealsRevision: number;
  onClose: () => void;
  onAddMeal: () => void;
  onSelectMeal: (meal: MealLogRecord) => void;
  onJumpToDate: (isoDate: string) => void;
  onUnauthorized?: () => void;
}

export function MealsHistoryModal({
  open,
  dismissEnabled,
  lang,
  api,
  todayDate,
  mealsRevision,
  onClose,
  onAddMeal,
  onSelectMeal,
  onJumpToDate,
  onUnauthorized,
}: MealsHistoryModalProps) {
  const t = useCopy(lang);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onUnauthorizedRef = useRef(onUnauthorized);
  onUnauthorizedRef.current = onUnauthorized;
  const [viewMode, setViewMode] = useState<'timeline' | 'grid'>('timeline');
  const [filterType, setFilterType] = useState<MealType | 'all'>('all');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');

  const [items, setItems] = useState<MealLogRecord[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<MealHistoryCursor | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reqIdRef = useRef(0);
  const apiRef = useRef(api);
  apiRef.current = api;
  const abortRef = useRef<AbortController | null>(null);
  const loadMoreAbortRef = useRef<AbortController | null>(null);
  const loadingMoreRef = useRef(false);
  const loadMoreSeqRef = useRef(0);
  const searchInputValRef = useRef(searchInput);
  searchInputValRef.current = searchInput;
  const [loadedKey, setLoadedKey] = useState<{
    api: PulseApiClient;
    revision: number;
    filterType: MealType | 'all';
    query: string;
  } | null>(null);
  const [syncedApi, setSyncedApi] = useState<PulseApiClient | null>(api);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(searchInput.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Pressing Escape while typing in the search box clears the query first instead of closing.
  useEffect(() => {
    const input = searchInputRef.current;
    if (!open || !input) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape' && searchInputValRef.current) {
        e.stopPropagation();
        e.preventDefault();
        setSearchInput('');
        setDebouncedQuery('');
      }
    };
    input.addEventListener('keydown', onKeyDown);
    return () => input.removeEventListener('keydown', onKeyDown);
  }, [open]);

  const handleCloseStable = useCallback(() => {
    onCloseRef.current();
  }, []);

  useDismissableOverlay({
    open: open && dismissEnabled,
    onDismiss: handleCloseStable,
    refs: [panelRef],
    stopEscapePropagation: true,
    stopBackImmediatePropagation: true,
  });

  const backdropRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<HTMLDivElement | null>(null);

  useDialogFocusTrap(open, panelRef, open && dismissEnabled);

  useSwipeToDismiss({
    enabled: open && dismissEnabled,
    panelRef,
    backdropRef,
    handleRef,
    onDismiss: handleCloseStable,
  });

  // Reset filters, query, and cached pages whenever switching user/session/sample preview.
  useEffect(() => {
    reqIdRef.current += 1;
    loadMoreSeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    loadMoreAbortRef.current?.abort();
    loadMoreAbortRef.current = null;
    loadingMoreRef.current = false;
    setItems([]);
    setHasMore(false);
    setNextCursor(null);
    setLoadedKey(null);
    setLoading(false);
    setLoadingMore(false);
    setError(null);
    setSearchInput('');
    setDebouncedQuery('');
    setFilterType('all');
    setSyncedApi(api);
  }, [api]);

  const fetchFirstPage = useCallback(async () => {
    if (!api || !open) return;
    const activeApi = api;
    const activeFilter = filterType;
    const activeQuery = debouncedQuery;
    const activeRevision = mealsRevision;
    const reqId = ++reqIdRef.current;
    loadMoreSeqRef.current += 1;
    abortRef.current?.abort();
    loadMoreAbortRef.current?.abort();
    loadMoreAbortRef.current = null;
    loadingMoreRef.current = false;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    abortRef.current = controller;

    setLoading(true);
    setLoadingMore(false);
    setError(null);
    try {
      const res = await activeApi.getMealsHistory(
        {
          limit: PAGE_SIZE,
          mealType: activeFilter,
          q: activeQuery || undefined,
        },
        controller?.signal,
      );
      if (reqId !== reqIdRef.current || apiRef.current !== activeApi) return;
      setItems(res.meals);
      setHasMore(res.hasMore);
      setNextCursor(res.nextCursor);
      setLoadedKey({
        api: activeApi,
        revision: activeRevision,
        filterType: activeFilter,
        query: activeQuery,
      });
    } catch (err) {
      if (reqId !== reqIdRef.current || apiRef.current !== activeApi) return;
      if (controller?.signal.aborted) return;
      if (err instanceof ApiAuthError) {
        onCloseRef.current();
        onUnauthorizedRef.current?.();
        return;
      }
      setItems([]);
      setHasMore(false);
      setNextCursor(null);
      setLoadedKey({
        api: activeApi,
        revision: activeRevision,
        filterType: activeFilter,
        query: activeQuery,
      });
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (reqId === reqIdRef.current && apiRef.current === activeApi) setLoading(false);
    }
  }, [api, debouncedQuery, filterType, mealsRevision, open]);

  useEffect(() => {
    if (!open || !api) {
      reqIdRef.current += 1;
      loadMoreSeqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      loadMoreAbortRef.current?.abort();
      loadMoreAbortRef.current = null;
      loadingMoreRef.current = false;
      setLoading(false);
      setLoadingMore(false);
      setItems([]);
      setHasMore(false);
      setNextCursor(null);
      setLoadedKey(null);
      setError(null);
      return;
    }
    // Wait for the `[api]` reset effect's cleared filters/query to commit before fetching,
    // avoiding a wasted/stale-filter request when `api` swaps while the modal stays open.
    if (syncedApi !== api) return;
    void fetchFirstPage();
    return () => {
      reqIdRef.current += 1;
      loadMoreSeqRef.current += 1;
      abortRef.current?.abort();
      loadMoreAbortRef.current?.abort();
      loadingMoreRef.current = false;
    };
  }, [open, api, syncedApi, mealsRevision, fetchFirstPage]);

  async function handleLoadMore() {
    if (!open || !api || !nextCursor || loadingMoreRef.current || loading) return;
    const activeApi = api;
    const reqId = reqIdRef.current;
    const loadSeq = ++loadMoreSeqRef.current;
    loadingMoreRef.current = true;
    loadMoreAbortRef.current?.abort();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    loadMoreAbortRef.current = controller;
    setLoadingMore(true);
    setError(null);
    try {
      const res = await activeApi.getMealsHistory(
        {
          beforeTs: nextCursor.eatenTs,
          beforeId: nextCursor.id,
          limit: PAGE_SIZE,
          mealType: filterType,
          q: debouncedQuery || undefined,
        },
        controller?.signal,
      );
      if (
        reqId !== reqIdRef.current ||
        loadSeq !== loadMoreSeqRef.current ||
        apiRef.current !== activeApi
      ) {
        return;
      }
      setItems((prev) => {
        const seen = new Set(prev.map((m) => m.id));
        const appended = res.meals.filter((m) => !seen.has(m.id));
        return [...prev, ...appended];
      });
      setHasMore(res.hasMore);
      setNextCursor(res.nextCursor);
    } catch (err) {
      if (
        reqId !== reqIdRef.current ||
        loadSeq !== loadMoreSeqRef.current ||
        apiRef.current !== activeApi
      ) {
        return;
      }
      if (controller?.signal.aborted) return;
      if (err instanceof ApiAuthError) {
        onCloseRef.current();
        onUnauthorizedRef.current?.();
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (controller && loadMoreAbortRef.current === controller) {
        loadMoreAbortRef.current = null;
      }
      if (
        reqId === reqIdRef.current &&
        loadSeq === loadMoreSeqRef.current &&
        apiRef.current === activeApi
      ) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }

  const groupedByDate = useMemo(() => {
    const groups: Array<{ date: string; meals: MealLogRecord[]; calories: number; hasCalories: boolean }> = [];
    const byDate = new Map<string, (typeof groups)[number]>();
    for (const meal of items) {
      let g = byDate.get(meal.date);
      if (!g) {
        g = { date: meal.date, meals: [], calories: 0, hasCalories: false };
        byDate.set(meal.date, g);
        groups.push(g);
      }
      g.meals.push(meal);
      if (meal.calories != null) {
        g.calories += meal.calories;
        g.hasCalories = true;
      }
    }
    return groups;
  }, [items]);

  if (!open || typeof document === 'undefined') return null;

  const isCurrentPage = Boolean(
    api &&
      loadedKey &&
      loadedKey.api === api &&
      loadedKey.revision === mealsRevision &&
      loadedKey.filterType === filterType &&
      loadedKey.query === debouncedQuery,
  );
  const showInitialLoading = loading || (Boolean(api) && !isCurrentPage);
  const hasActiveFilter = filterType !== 'all' || Boolean(debouncedQuery);

  return createPortal(
    <div
      ref={backdropRef}
      className="fixed inset-0 z-50 flex items-center justify-center overscroll-contain bg-black/55 backdrop-blur-[2px] sm:p-4"
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={t.mealsHistoryTitle}
        className="flex h-[100dvh] w-full max-w-3xl flex-col overflow-hidden bg-zinc-50 outline-none dark:bg-zinc-950 sm:h-[86dvh] sm:rounded-3xl sm:border sm:border-zinc-200/80 sm:shadow-2xl sm:dark:border-white/10"
      >
        {/* Sticky header (explicit calc so unlayered .safe-header-top never overrides pt-3) */}
        <div
          ref={handleRef}
          className="shrink-0 border-b border-zinc-200/80 bg-white px-4 pt-[calc(env(safe-area-inset-top,0px)+0.45rem)] pb-2.5 dark:border-white/10 dark:bg-zinc-900 sm:pt-3"
        >
          <div
            aria-hidden="true"
            className="mx-auto mb-2 h-1 w-9 rounded-full bg-zinc-300 dark:bg-zinc-700 sm:hidden"
          />
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex min-w-0 items-center gap-1.5 text-sm font-bold text-zinc-900 dark:text-zinc-100 sm:text-base">
              <UtensilsCrossed className="h-4 w-4 shrink-0 text-orange-500 dark:text-orange-400" />
              <span className="truncate">{t.mealsHistoryTitle}</span>
            </h2>
            <div className="flex shrink-0 items-center gap-1.5">
              <div className="flex items-center rounded-lg border border-zinc-200 bg-zinc-100/80 p-0.5 dark:border-white/10 dark:bg-zinc-950">
                <button
                  type="button"
                  aria-pressed={viewMode === 'timeline'}
                  onClick={() => setViewMode('timeline')}
                  aria-label={t.mealsViewTimeline}
                  title={t.mealsViewTimeline}
                  className={`flex h-6.5 w-7 items-center justify-center rounded-md transition ${
                    viewMode === 'timeline'
                      ? 'bg-white text-zinc-900 shadow-2xs dark:bg-zinc-800 dark:text-zinc-100'
                      : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400'
                  }`}
                >
                  <List className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-pressed={viewMode === 'grid'}
                  onClick={() => setViewMode('grid')}
                  aria-label={t.mealsViewGrid}
                  title={t.mealsViewGrid}
                  className={`flex h-6.5 w-7 items-center justify-center rounded-md transition ${
                    viewMode === 'grid'
                      ? 'bg-white text-zinc-900 shadow-2xs dark:bg-zinc-800 dark:text-zinc-100'
                      : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400'
                  }`}
                >
                  <LayoutGrid className="h-3.5 w-3.5" />
                </button>
              </div>
              <button
                type="button"
                onClick={onAddMeal}
                className="flex h-7.5 items-center gap-1 whitespace-nowrap rounded-full bg-emerald-500 px-2.5 text-[11px] font-semibold text-zinc-950 hover:bg-emerald-400 dark:bg-emerald-400"
              >
                <Camera className="h-3 w-3" />
                <span>{t.addMealBtn}</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label={t.mealCloseLabel}
                className="flex h-8 w-8 items-center justify-center rounded-full text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Search box */}
          <div className="relative mt-2.5">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
            <input
              ref={searchInputRef}
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={t.mealsSearchPlaceholder}
              className="w-full rounded-xl border border-zinc-200 bg-zinc-50 py-2 pr-8 pl-8.5 text-xs text-zinc-900 outline-none placeholder:text-zinc-400 focus:border-emerald-500 [&::-webkit-search-cancel-button]:appearance-none dark:border-white/10 dark:bg-zinc-950/80 dark:text-zinc-100 dark:placeholder:text-zinc-500"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => {
                  setSearchInput('');
                  setDebouncedQuery('');
                }}
                aria-label={t.mealClearSearchLabel}
                className="absolute top-1/2 right-2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 dark:hover:bg-zinc-800"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          {/* Meal type filter chips */}
          <div className="mt-2 flex items-center gap-1.5 overflow-x-auto pb-0.5">
            {(['all', ...MEAL_TYPES] as const).map((mt) => {
              const active = filterType === mt;
              return (
                <button
                  key={mt}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFilterType(mt)}
                  className={`shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                    active
                      ? 'bg-emerald-500/15 text-emerald-700 ring-1 ring-emerald-500/35 dark:bg-emerald-400/15 dark:text-emerald-300 dark:ring-emerald-400/30'
                      : 'border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800'
                  }`}
                >
                  {mt === 'all' ? t.mealTypeAll : getMealTypeLabel(mt, t)}
                </button>
              );
            })}
          </div>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto overscroll-contain px-3 pt-3 pb-[calc(env(safe-area-inset-bottom,0px)+1rem)] sm:px-4 sm:pb-4">
          {error && !showInitialLoading && (
            <div className="mb-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}

          {showInitialLoading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-xs text-zinc-500 dark:text-zinc-400">
              <Loader2 className="h-4 w-4 animate-spin text-emerald-500" />
              <span>{t.mealsLoading}</span>
            </div>
          ) : error && items.length === 0 ? null : items.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-zinc-200/70 text-zinc-400 dark:bg-zinc-800 dark:text-zinc-500">
                <UtensilsCrossed className="h-5 w-5" />
              </div>
              <p className="mt-3 text-xs font-medium text-zinc-600 dark:text-zinc-300">
                {hasActiveFilter ? t.mealsHistoryNoMatch : t.mealsHistoryEmpty}
              </p>
            </div>
          ) : viewMode === 'timeline' ? (
            <div className="space-y-4">
              {groupedByDate.map((group) => (
                <section key={group.date}>
                  <button
                    type="button"
                    onClick={() => {
                      onJumpToDate(group.date);
                      onClose();
                    }}
                    className="mb-1.5 flex w-full items-center justify-between gap-2 rounded-lg px-1 py-0.5 text-left transition hover:bg-zinc-200/60 dark:hover:bg-white/5"
                  >
                    <span className="text-xs font-semibold text-zinc-700 dark:text-zinc-200">
                      {formatMealDateHeading(group.date, todayDate, lang, t)}
                    </span>
                    <span className="flex items-center gap-1 text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                      {group.hasCalories &&
                        !hasActiveFilter &&
                        (!hasMore || group.date !== groupedByDate[groupedByDate.length - 1]?.date) && (
                          <span>{Math.round(group.calories).toLocaleString()} kcal</span>
                        )}
                      <span className="text-emerald-600 dark:text-emerald-400">
                        {t.mealsJumpToDayHint}
                      </span>
                      <ChevronRight className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                    </span>
                  </button>
                  <div className="space-y-1.5">
                    {group.meals.map((meal) => (
                      <button
                        key={meal.id}
                        type="button"
                        onClick={() => onSelectMeal(meal)}
                        className="flex w-full flex-col rounded-2xl border border-zinc-200/80 bg-white p-2 text-left transition hover:border-zinc-300 dark:border-white/8 dark:bg-zinc-900/80 dark:hover:border-white/15"
                      >
                        <div className="flex w-full items-center gap-3">
                          <div className="h-14 w-14 shrink-0 overflow-hidden rounded-xl">
                            <MealPhotoImg
                              api={api}
                              meal={meal}
                              variant="thumb"
                              alt={meal.title || t.mealUntitled}
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`shrink-0 whitespace-nowrap rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-none ${getMealTypeBadgeClass(meal.mealType)}`}
                              >
                                {getMealTypeLabel(meal.mealType, t)}
                              </span>
                              <span className="text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                                {extractHmForMeal(meal)}
                              </span>
                            </div>
                            <div className="mt-1 truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                              {meal.title || t.mealUntitled}
                            </div>
                            {meal.notes && (
                              <div className="mt-0.5 truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                                {meal.notes}
                              </div>
                            )}
                          </div>
                          {meal.calories != null && (
                            <div className="shrink-0 pr-1 text-right tabular-nums">
                              <span className="text-xs font-bold text-zinc-800 dark:text-zinc-100">
                                {Math.round(meal.calories).toLocaleString()}
                              </span>
                              <span className="ml-0.5 text-[10px] text-zinc-500">kcal</span>
                            </div>
                          )}
                        </div>
                      </button>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4 sm:gap-2">
              {items.map((meal) => (
                <button
                  key={meal.id}
                  type="button"
                  onClick={() => onSelectMeal(meal)}
                  className="group relative aspect-square overflow-hidden rounded-xl border border-zinc-200/70 bg-white text-left dark:border-white/8 dark:bg-zinc-900"
                >
                  {meal.hasPhoto ? (
                    <MealPhotoImg
                      api={api}
                      meal={meal}
                      variant="thumb"
                      alt={meal.title || t.mealUntitled}
                      className="h-full w-full object-cover transition duration-200 group-hover:scale-105"
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-zinc-100 to-zinc-200/70 p-2 text-center dark:from-zinc-900 dark:to-zinc-800/80">
                      <UtensilsCrossed className="h-5 w-5 text-zinc-400 dark:text-zinc-500" />
                      <span className="mt-1.5 line-clamp-2 text-[10px] font-medium leading-tight text-zinc-700 dark:text-zinc-300">
                        {meal.title || getMealTypeLabel(meal.mealType, t)}
                      </span>
                    </div>
                  )}
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 via-black/35 to-transparent px-1.5 pt-4 pb-1 text-[10px] leading-tight text-white">
                    <div className="flex items-center justify-between gap-1 tabular-nums">
                      <span className="font-medium">{meal.date.slice(5)}</span>
                      {meal.calories != null && (
                        <span className="truncate opacity-90">
                          {Math.round(meal.calories)}
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}

          {hasMore && !showInitialLoading && (
            <div className="mt-4 flex justify-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void handleLoadMore()}
                className="flex items-center gap-1.5 rounded-full border border-zinc-200 bg-white px-5 py-2 text-xs font-semibold text-zinc-700 shadow-2xs hover:bg-zinc-100 disabled:opacity-50 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{loadingMore ? t.mealsLoadingMore : t.mealsLoadMoreBtn}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
