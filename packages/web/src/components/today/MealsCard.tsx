import { memo } from 'react';
import { Camera, ChevronRight, UtensilsCrossed } from 'lucide-react';
import type { PulseApiClient } from '../../lib/api';
import { type Lang, useCopy } from '../../lib/i18n';
import type { DailyNutritionSummary, MealLogRecord } from '../../lib/types';
import { Card } from '../ui';
import {
  extractHmForMeal,
  formatTemplate,
  getMealTypeBadgeClass,
  getMealTypeLabel,
  MealPhotoImg,
} from '../meals/mealUtils';

interface MealsCardProps {
  lang: Lang;
  api: PulseApiClient | null;
  meals: MealLogRecord[];
  summary: DailyNutritionSummary;
  loading: boolean;
  error: string | null;
  totalBurnCalories: number | null;
  hasBmr: boolean;
  onAddMeal: () => void;
  onSelectMeal: (meal: MealLogRecord) => void;
  onOpenHistory: () => void;
  onGoSettings?: () => void;
}

export const MealsCard = memo(function MealsCard({
  lang,
  api,
  meals,
  summary,
  loading,
  error,
  totalBurnCalories,
  hasBmr,
  onAddMeal,
  onSelectMeal,
  onOpenHistory,
  onGoSettings,
}: MealsCardProps) {
  const t = useCopy(lang);
  const netCalories =
    summary.hasCalories && totalBurnCalories != null
      ? Math.round(summary.calories - totalBurnCalories)
      : null;
  const fillPct =
    summary.hasCalories && totalBurnCalories != null && totalBurnCalories > 0
      ? Math.min(100, Math.round((summary.calories / totalBurnCalories) * 100))
      : 0;
  const barTone =
    netCalories == null || netCalories <= 100
      ? 'bg-emerald-500 dark:bg-emerald-400'
      : netCalories <= 350
        ? 'bg-amber-500 dark:bg-amber-400'
        : 'bg-rose-500 dark:bg-rose-400';

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <h3 className="flex items-center gap-1.5 whitespace-nowrap text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
            <UtensilsCrossed className="h-3.5 w-3.5 shrink-0 text-orange-500 dark:text-orange-400" />
            <span>{t.mealsTitle}</span>
          </h3>
          {summary.mealCount > 0 && (
            <span className="shrink-0 whitespace-nowrap rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-medium tabular-nums text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
              {formatTemplate(t.mealsCountBadge, { n: summary.mealCount })}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onOpenHistory}
            data-testid="meals-history-btn"
            className="flex h-7 shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-zinc-600 transition hover:bg-zinc-100 hover:text-zinc-900 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <span>{t.mealsHistoryBtn}</span>
            <ChevronRight className="h-3 w-3 opacity-70" />
          </button>
          <button
            type="button"
            onClick={onAddMeal}
            data-testid="add-meal-btn"
            className="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-emerald-500 px-2.5 text-[11px] font-semibold text-zinc-950 transition active:scale-95 hover:bg-emerald-400 dark:bg-emerald-400 dark:hover:bg-emerald-300"
          >
            <Camera className="h-3 w-3" />
            <span>{t.addMealBtn}</span>
          </button>
        </div>
      </div>

      {/* Optional calorie balance strip */}
      {summary.hasCalories && (
        <div className="mt-3 rounded-xl bg-zinc-100/90 p-2.5 dark:bg-zinc-950/75 sm:p-3">
          {totalBurnCalories != null ? (
            <>
              <div className="grid grid-cols-3 gap-2 tabular-nums">
                <div className="min-w-0">
                  <div className="text-[10px] font-medium text-zinc-500 dark:text-zinc-400">
                    {t.mealsIntakeLabel}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-baseline gap-0.5">
                    <span className="text-sm font-bold text-orange-600 dark:text-orange-400 sm:text-base">
                      {summary.calories.toLocaleString()}
                    </span>
                    <span className="text-[10px] text-zinc-500">kcal</span>
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="text-[10px] font-medium text-zinc-500 dark:text-zinc-400">
                    {t.mealsBurnLabel}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-baseline gap-0.5">
                    <span className="text-sm font-bold text-zinc-800 dark:text-zinc-200 sm:text-base">
                      {totalBurnCalories.toLocaleString()}
                    </span>
                    <span className="text-[10px] text-zinc-500">kcal</span>
                  </div>
                </div>
                <div className="min-w-0 text-right">
                  <div className="text-[10px] font-medium text-zinc-500 dark:text-zinc-400">
                    {t.mealsNetLabel}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-baseline justify-end gap-0.5">
                    <span
                      className={`text-sm font-bold sm:text-base ${
                        netCalories != null && netCalories > 350
                          ? 'text-rose-600 dark:text-rose-400'
                          : netCalories != null && netCalories > 100
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-emerald-600 dark:text-emerald-400'
                      }`}
                    >
                      {netCalories != null
                        ? `${netCalories > 0 ? '+' : ''}${netCalories.toLocaleString()}`
                        : '—'}
                    </span>
                    <span className="text-[10px] text-zinc-500">kcal</span>
                  </div>
                </div>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-zinc-200/90 dark:bg-zinc-800">
                <div
                  className={`h-full rounded-full transition-[width] duration-300 ${barTone}`}
                  style={{ width: `${fillPct}%` }}
                />
              </div>
            </>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 tabular-nums">
              <div className="flex items-baseline gap-1.5">
                <span className="text-xs text-zinc-500 dark:text-zinc-400">
                  {t.mealsIntakeLabel}:
                </span>
                <span className="text-base font-bold text-orange-600 dark:text-orange-400">
                  {summary.calories.toLocaleString()}
                </span>
                <span className="text-[10px] font-medium text-zinc-500">kcal</span>
              </div>
              {!hasBmr && onGoSettings && (
                <button
                  type="button"
                  onClick={onGoSettings}
                  className="text-[11px] font-medium text-emerald-600 hover:underline dark:text-emerald-400"
                >
                  {t.setBodyMetricsHint} →
                </button>
              )}
            </div>
          )}

          {summary.hasMacros && (
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
              <span>
                {t.mealMacroProteinShort} <strong className="font-semibold text-zinc-700 dark:text-zinc-200">{summary.proteinG}g</strong>
              </span>
              <span>
                {t.mealMacroCarbsShort} <strong className="font-semibold text-zinc-700 dark:text-zinc-200">{summary.carbsG}g</strong>
              </span>
              <span>
                {t.mealMacroFatShort} <strong className="font-semibold text-zinc-700 dark:text-zinc-200">{summary.fatG}g</strong>
              </span>
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {loading && meals.length === 0 ? (
        <div className="mt-3 space-y-2">
          <div className="h-16 animate-pulse rounded-xl bg-zinc-100 dark:bg-zinc-800/60" />
        </div>
      ) : error && meals.length === 0 ? null : meals.length === 0 ? (
        <button
          type="button"
          onClick={onAddMeal}
          className="mt-3 flex w-full flex-col rounded-2xl border border-dashed border-zinc-300/90 bg-zinc-50/70 px-3.5 py-3 text-left transition hover:border-emerald-500/50 hover:bg-emerald-500/[0.04] dark:border-white/12 dark:bg-zinc-950/40 dark:hover:border-emerald-400/40"
        >
          <div className="flex w-full items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-orange-500/12 text-orange-600 dark:bg-orange-400/12 dark:text-orange-400">
              <Camera className="h-4.5 w-4.5" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                {t.mealsEmptyTitle}
              </div>
              <div className="mt-0.5 text-[11px] leading-snug text-zinc-500 dark:text-zinc-400">
                {t.mealsEmptyHint}
              </div>
            </div>
          </div>
        </button>
      ) : (
        <div
          className={`mt-3 grid gap-2 ${
            meals.length >= 2 ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1'
          }`}
        >
          {meals.map((meal) => {
            const displayTitle = meal.title || getMealTypeLabel(meal.mealType, t);
            return (
              <button
                key={meal.id}
                type="button"
                onClick={() => onSelectMeal(meal)}
                className="group flex w-full flex-col rounded-xl border border-zinc-200/80 bg-zinc-50/60 p-2 text-left transition hover:border-zinc-300 hover:bg-white active:scale-[0.99] dark:border-white/8 dark:bg-zinc-950/60 dark:hover:border-white/15 dark:hover:bg-zinc-900"
              >
                <div className="flex w-full items-center gap-3">
                  <div className="h-14 w-14 shrink-0 overflow-hidden rounded-lg">
                    <MealPhotoImg api={api} meal={meal} variant="thumb" alt={displayTitle} />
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
                    <div className="shrink-0 text-right tabular-nums">
                      <span className="text-xs font-bold text-zinc-800 dark:text-zinc-100">
                        {Math.round(meal.calories).toLocaleString()}
                      </span>
                      <span className="ml-0.5 text-[10px] text-zinc-500">kcal</span>
                    </div>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </Card>
  );
});
