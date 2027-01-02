import { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import type { PulseApiClient } from '../lib/api';
import { shiftIsoDate } from '../lib/format';
import { copy, type Lang } from '../lib/i18n';
import type {
  DailyNutritionSummary,
  DailyOverview,
  MealLogRecord,
  RecoveryResult,
} from '../lib/types';
import { DatePickerPopover } from './DatePickerPopover';
import { DateSwipeContainer } from './DateSwipeContainer';
import { MealComposerModal } from './meals/MealComposerModal';
import { MealDetailModal } from './meals/MealDetailModal';
import { MealsHistoryModal } from './meals/MealsHistoryModal';
import { DailyBurnCard } from './today/DailyBurnCard';
import { DaytimeStressCard } from './today/DaytimeStressCard';
import { HeartRateCard } from './today/HeartRateCard';
import { HeroVitalsSection } from './today/HeroVitalsSection';
import { MealsCard } from './today/MealsCard';
import { RecoveryBreakdownCard } from './today/RecoveryBreakdownCard';
import { SleepStagesCard } from './today/SleepStagesCard';
import { TargetStrainCard } from './today/TargetStrainCard';
import { TravelAndHealthBanners } from './today/TravelAndHealthBanners';
import { WorkoutsCard } from './WorkoutsCard';

const EMPTY_MEALS_SUMMARY: DailyNutritionSummary = {
  mealCount: 0,
  calories: 0,
  proteinG: 0,
  carbsG: 0,
  fatG: 0,
  hasCalories: false,
  hasMacros: false,
};

interface TodayViewProps {
  lang: Lang;
  api?: PulseApiClient | null;
  data: DailyOverview | null;
  loading: boolean;
  initialPending?: boolean;
  syncing: boolean;
  selectedDate: string;
  todayDate: string;
  dayZones?: Record<string, RecoveryResult['zone']>;
  mealDates?: Record<string, number>;
  meals?: MealLogRecord[];
  mealsSummary?: DailyNutritionSummary;
  mealsLoading?: boolean;
  mealsError?: string | null;
  mealsRevision?: number;
  onMealMonthChange?: (year: number, monthIndex0: number) => void;
  onMealsMutated?: (affectedDates?: readonly string[], clearAll?: boolean) => void;
  onUnauthorized?: () => void;
  isToday: boolean;
  onShiftDate: (delta: number) => void;
  onSelectDate: (isoDate: string) => void;
  onGoToday: () => void;
  onSyncNow: () => void;
  onGoSettings: () => void;
  onEnterSamplePreview?: () => void;
}

export function TodayView({
  lang,
  api = null,
  data,
  loading,
  initialPending = false,
  syncing,
  selectedDate,
  todayDate,
  dayZones,
  mealDates,
  meals = [],
  mealsSummary = EMPTY_MEALS_SUMMARY,
  mealsLoading = false,
  mealsError = null,
  mealsRevision = 0,
  onMealMonthChange,
  onMealsMutated,
  onUnauthorized,
  isToday,
  onShiftDate,
  onSelectDate,
  onGoToday,
  onSyncNow,
  onGoSettings,
  onEnterSamplePreview,
}: TodayViewProps) {
  const t = copy[lang];
  const activeDate = selectedDate || data?.date || todayDate;
  const prevDate = activeDate ? shiftIsoDate(activeDate, -1) : '';
  const nextDate = activeDate ? shiftIsoDate(activeDate, 1) : '';
  const prevSwipeLabel = prevDate ? prevDate.slice(5) : t.swipePrevDay;
  const nextSwipeLabel =
    nextDate && todayDate && nextDate === todayDate
      ? t.today
      : nextDate
        ? nextDate.slice(5)
        : t.swipeNextDay;

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        (target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable ||
            target.closest('[role="dialog"]'))) ||
        document.querySelector('[role="dialog"]')
      ) {
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        onShiftDate(-1);
      } else if (e.key === 'ArrowRight' && !isToday) {
        e.preventDefault();
        onShiftDate(1);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isToday, onShiftDate]);

  const hideEmptyDisconnected = Boolean(
    data &&
      data.miConnected === false &&
      data.steps === 0 &&
      data.sleep.durationMin === 0 &&
      data.heartRateSeries.length === 0,
  );
  const activeStress = data?.stress && data.stress.sampleCount > 0 ? data.stress : null;

  const [historyOpen, setHistoryOpen] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const [editingMeal, setEditingMeal] = useState<MealLogRecord | null>(null);
  const [detailMeal, setDetailMeal] = useState<MealLogRecord | null>(null);

  // Close all meal modals whenever switching user/session/sample preview.
  useEffect(() => {
    setHistoryOpen(false);
    setComposerOpen(false);
    setEditingMeal(null);
    setDetailMeal(null);
  }, [api]);

  // Single combined body scroll lock while any meal modal is open (avoids LIFO restore drift).
  const anyMealModalOpen = historyOpen || composerOpen || Boolean(detailMeal);
  useEffect(() => {
    if (!anyMealModalOpen || typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [anyMealModalOpen]);

  const handleOpenHistory = useCallback(() => setHistoryOpen(true), []);
  const handleCloseHistory = useCallback(() => setHistoryOpen(false), []);
  const handleCloseDetail = useCallback(() => setDetailMeal(null), []);
  const handleCloseComposer = useCallback(() => {
    setComposerOpen(false);
    setEditingMeal(null);
  }, []);

  const handleOpenAddMeal = useCallback(() => {
    setEditingMeal(null);
    setComposerOpen(true);
  }, []);

  const handleEditMeal = useCallback((meal: MealLogRecord) => {
    setDetailMeal(null);
    setEditingMeal(meal);
    setComposerOpen(true);
  }, []);

  const handleMealSaved = useCallback(
    (saved: MealLogRecord, previousDate?: string) => {
      const affected = previousDate && previousDate !== saved.date
        ? [previousDate, saved.date]
        : [saved.date];
      onMealsMutated?.(affected);
    },
    [onMealsMutated],
  );

  const handleMealDeleted = useCallback(
    (deleted: MealLogRecord) => {
      onMealsMutated?.([deleted.date]);
    },
    [onMealsMutated],
  );

  const mealsCardEl = (
    <MealsCard
      lang={lang}
      api={api}
      meals={meals}
      summary={mealsSummary}
      loading={mealsLoading || (!activeDate && Boolean(api) && (loading || initialPending))}
      error={mealsError}
      totalBurnCalories={data?.totalCalories ?? null}
      hasBmr={data?.bmrCalories != null}
      onAddMeal={handleOpenAddMeal}
      onSelectMeal={setDetailMeal}
      onOpenHistory={handleOpenHistory}
      onGoSettings={onGoSettings}
    />
  );

  return (
    <div className="space-y-4">
      {/* Date header & sync button */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            aria-label={t.swipePrevDay}
            onClick={() => onShiftDate(-1)}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-zinc-200 bg-white text-zinc-700 shadow-xs hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300 dark:shadow-none dark:hover:bg-zinc-800"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <DatePickerPopover
            lang={lang}
            selectedDate={selectedDate}
            todayDate={todayDate}
            isToday={isToday}
            label={(() => {
              const datePart = (selectedDate || data?.date || '').slice(5);
              if (isToday) return datePart ? `${t.today} · ${datePart}` : t.today;
              return selectedDate || data?.date || '—';
            })()}
            dayZones={dayZones}
            mealDates={mealDates}
            onVisibleMonthChange={onMealMonthChange}
            onSelectDate={onSelectDate}
            onGoToday={onGoToday}
          />
          <button
            type="button"
            aria-label={t.swipeNextDay}
            disabled={isToday}
            onClick={() => onShiftDate(1)}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-zinc-200 bg-white text-zinc-700 shadow-xs hover:bg-zinc-100 disabled:opacity-30 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300 dark:shadow-none dark:hover:bg-zinc-800"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          {!isToday && (
            <button
              type="button"
              onClick={onGoToday}
              className="flex h-9 shrink-0 items-center whitespace-nowrap rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-500/20 dark:border-emerald-400/25 dark:bg-emerald-500/15 dark:text-emerald-300 dark:hover:bg-emerald-500/25"
            >
              {t.backToToday}
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={onSyncNow}
          disabled={syncing}
          aria-label={syncing ? t.syncing : t.syncNow}
          className="flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 shadow-xs hover:bg-zinc-100 disabled:opacity-50 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-200 dark:shadow-none dark:hover:bg-zinc-800"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${syncing ? 'animate-spin text-emerald-600 dark:text-emerald-400' : ''}`}
          />
          <span className={!isToday ? 'hidden sm:inline' : ''}>
            {syncing ? t.syncing : t.syncNow}
          </span>
        </button>
      </div>

      {data && data.miConnected === false && (
        <div className="rounded-3xl border border-amber-500/30 bg-amber-500/10 p-5 text-center sm:flex sm:items-center sm:justify-between sm:gap-4 sm:text-left">
          <div className="space-y-1">
            <div className="text-sm font-semibold text-amber-900 dark:text-amber-200">
              {t.miDisconnected}
            </div>
            <p className="text-xs leading-relaxed text-amber-800 dark:text-amber-200/90">
              {t.notConnectedBanner}
            </p>
          </div>
          <div className="mt-3 flex shrink-0 flex-wrap items-center justify-center gap-2 sm:mt-0 sm:justify-end">
            {onEnterSamplePreview && (
              <button
                type="button"
                data-testid="try-sample-data-btn"
                onClick={onEnterSamplePreview}
                className="rounded-xl border border-amber-600/35 bg-amber-500/15 px-3.5 py-2 text-xs font-semibold text-amber-900 transition hover:bg-amber-500/25 dark:border-amber-400/35 dark:text-amber-100"
              >
                {t.trySampleDataBtn}
              </button>
            )}
            <button
              type="button"
              onClick={onGoSettings}
              className="rounded-xl bg-amber-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-amber-400 dark:bg-amber-400"
            >
              {t.goToSettings}
            </button>
          </div>
        </div>
      )}

      {!hideEmptyDisconnected && (
        <DateSwipeContainer
          dateKey={activeDate}
          canGoNext={!isToday}
          prevLabel={prevSwipeLabel}
          nextLabel={nextSwipeLabel}
          atLatestLabel={t.alreadyLatestDay}
          onPrevDay={() => onShiftDate(-1)}
          onNextDay={() => onShiftDate(1)}
        >
          <div
            className={`space-y-4 transition-opacity duration-200 ${loading && data ? 'opacity-65' : ''}`}
          >
            <HeroVitalsSection lang={lang} data={data} loading={loading} />

            <TravelAndHealthBanners
              lang={lang}
              data={data}
              todayDate={todayDate}
              isToday={isToday}
              onSelectDate={onSelectDate}
              onGoToday={onGoToday}
            />

            {data?.targetStrain && <TargetStrainCard lang={lang} target={data.targetStrain} />}

            {data && (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <RecoveryBreakdownCard lang={lang} data={data} />
                <SleepStagesCard
                  lang={lang}
                  sleep={data.sleep}
                  sleepWindow={data.sleepWindow}
                  onGoSettings={onGoSettings}
                />
              </div>
            )}

            {data && (
              <div
                className={
                  activeStress
                    ? 'grid grid-cols-1 gap-4 lg:grid-cols-2 lg:items-stretch'
                    : 'grid grid-cols-1 gap-4'
                }
              >
                <HeartRateCard lang={lang} data={data} />
                {activeStress && (
                  <DaytimeStressCard
                    lang={lang}
                    stress={activeStress}
                    stressSeries={data.stressSeries}
                  />
                )}
              </div>
            )}

            {data && <DailyBurnCard lang={lang} data={data} onGoSettings={onGoSettings} />}

            {mealsCardEl}

            {(data?.workouts?.length ?? 0) > 0 && (
              <WorkoutsCard lang={lang} workouts={data?.workouts ?? []} compact />
            )}
          </div>
        </DateSwipeContainer>
      )}

      {hideEmptyDisconnected && mealsCardEl}

      <MealsHistoryModal
        open={historyOpen}
        dismissEnabled={!detailMeal && !composerOpen}
        lang={lang}
        api={api}
        todayDate={todayDate}
        mealsRevision={mealsRevision}
        onClose={handleCloseHistory}
        onAddMeal={handleOpenAddMeal}
        onSelectMeal={setDetailMeal}
        onJumpToDate={onSelectDate}
        onUnauthorized={onUnauthorized}
      />

      <MealDetailModal
        meal={detailMeal}
        dismissEnabled={!composerOpen}
        lang={lang}
        api={api}
        todayDate={todayDate}
        onClose={handleCloseDetail}
        onEdit={handleEditMeal}
        onDeleted={handleMealDeleted}
        onUnauthorized={onUnauthorized}
      />

      <MealComposerModal
        open={composerOpen}
        lang={lang}
        api={api}
        defaultDate={activeDate}
        todayDate={todayDate}
        editingMeal={editingMeal}
        onClose={handleCloseComposer}
        onSaved={handleMealSaved}
        onUnauthorized={onUnauthorized}
      />
    </div>
  );
}
