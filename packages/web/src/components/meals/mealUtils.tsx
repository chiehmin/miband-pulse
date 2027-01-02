import { inferMealTypeFromHour } from '@miband-pulse/core';
import { UtensilsCrossed } from 'lucide-react';
import { useMealPhotoSrc } from '../../hooks/useMealPhotoSrc';
import type { PulseApiClient } from '../../lib/api';
import { formatClockHmWithOffset, shiftIsoDate } from '../../lib/format';
import { isChineseLang, type CopyDict, type Lang } from '../../lib/i18n';
import type { MealLogRecord, MealType } from '../../lib/types';

export function getMealTypeLabel(type: MealType, t: CopyDict): string {
  switch (type) {
    case 'breakfast':
      return t.mealTypeBreakfast;
    case 'lunch':
      return t.mealTypeLunch;
    case 'dinner':
      return t.mealTypeDinner;
    case 'snack':
      return t.mealTypeSnack;
  }
}

export function getMealTypeBadgeClass(type: MealType): string {
  switch (type) {
    case 'breakfast':
      return 'bg-amber-500/12 text-amber-700 ring-1 ring-amber-500/25 dark:bg-amber-400/12 dark:text-amber-300 dark:ring-amber-400/25';
    case 'lunch':
      return 'bg-emerald-500/12 text-emerald-700 ring-1 ring-emerald-500/25 dark:bg-emerald-400/12 dark:text-emerald-300 dark:ring-emerald-400/25';
    case 'dinner':
      return 'bg-indigo-500/12 text-indigo-700 ring-1 ring-indigo-500/25 dark:bg-indigo-400/12 dark:text-indigo-300 dark:ring-indigo-400/25';
    case 'snack':
      return 'bg-violet-500/12 text-violet-700 ring-1 ring-violet-500/25 dark:bg-violet-400/12 dark:text-violet-300 dark:ring-violet-400/25';
  }
}

export function getCurrentLocalHm(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

export function getCurrentLocalIsoDate(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export function defaultMealTypeForHm(hhmm: string): MealType {
  const hour = Number(hhmm.split(':')[0]);
  return inferMealTypeFromHour(Number.isFinite(hour) ? hour : new Date().getHours());
}

/**
 * Converts a local calendar date (`YYYY-MM-DD`) and clock time (`HH:MM`) into
 * a Unix epoch-second timestamp paired with the device's UTC offset in minutes.
 */
export function buildEatenTimestampForDate(
  isoDate: string,
  hhmm: string,
): { eatenTs: number; tzOffsetMin: number } {
  const [y, m, d] = isoDate.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  const safeH = Number.isFinite(hh) ? Math.min(23, Math.max(0, Math.floor(hh))) : 12;
  const safeM = Number.isFinite(mm) ? Math.min(59, Math.max(0, Math.floor(mm))) : 0;
  const localDate = new Date(y, m - 1, d, safeH, safeM, 0, 0);
  const tzOffsetMin = -localDate.getTimezoneOffset();
  const eatenTs = Math.floor(localDate.getTime() / 1000);
  return { eatenTs, tzOffsetMin };
}

export function extractHmForMeal(meal: MealLogRecord): string {
  return formatClockHmWithOffset(meal.eatenTs, meal.tzOffsetMin);
}

export function formatMealDateHeading(
  isoDate: string,
  todayDate: string,
  lang: Lang,
  t: CopyDict,
): string {
  if (!isoDate) return '';
  if (todayDate && isoDate === todayDate) {
    return `${t.today} · ${isoDate.slice(5)}`;
  }
  if (todayDate && isoDate === shiftIsoDate(todayDate, -1)) {
    return `${t.mealYesterday} · ${isoDate.slice(5)}`;
  }
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (isChineseLang(lang)) {
    const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
    return `${isoDate} 週${weekdays[dt.getUTCDay()]}`.replace(
      '週',
      lang === 'zh-CN' ? '周' : '週',
    );
  }
  return dt.toLocaleDateString('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: todayDate && todayDate.slice(0, 4) === isoDate.slice(0, 4) ? undefined : 'numeric',
  });
}

export function formatTemplate(template: string, vars: Record<string, string | number>): string {
  let out = template;
  for (const [k, v] of Object.entries(vars)) {
    out = out.replaceAll(`{${k}}`, String(v));
  }
  return out;
}

interface MealPhotoImgProps {
  api: PulseApiClient | null;
  meal: MealLogRecord;
  variant?: 'thumb' | 'full';
  alt: string;
  className?: string;
  placeholderClassName?: string;
  iconClassName?: string;
}

export function MealPhotoImg({
  api,
  meal,
  variant = 'thumb',
  alt,
  className = 'h-full w-full object-cover',
  placeholderClassName = 'flex h-full w-full items-center justify-center bg-zinc-100 text-zinc-400 dark:bg-zinc-800/80 dark:text-zinc-500',
  iconClassName = 'h-5 w-5',
}: MealPhotoImgProps) {
  const src = useMealPhotoSrc(api, meal, variant);
  if (!meal.hasPhoto || !src) {
    return (
      <div className={placeholderClassName} aria-hidden="true">
        <UtensilsCrossed className={iconClassName} />
      </div>
    );
  }
  return <img src={src} alt={alt} loading="lazy" decoding="async" className={className} />;
}
