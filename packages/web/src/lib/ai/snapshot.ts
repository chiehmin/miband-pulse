import { formatClockHmWithOffset } from '../format';
import type { Lang } from '../i18n';
import type { DailyOverview, TrendPoint, TrendsResponse, WorkoutSummary } from '../types';

const MAX_RECENT_DAYS = 30;
const MAX_RECENT_WORKOUTS = 24;
const MAX_SUMMARY_SPORTS = 8;
const MAX_LABEL_LEN = 64;

function sanitizeLabel(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .replace(/[^\w -]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_LABEL_LEN);
}

function roundOpt(v: number | null | undefined, digits = 1): number | null {
  if (v == null || !Number.isFinite(v)) return null;
  const f = 10 ** digits;
  const r = Math.round(v * f) / f;
  return r === 0 ? 0 : r;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function hasTrendPointData(pt: TrendPoint): boolean {
  return (
    (isFiniteNum(pt.steps) && pt.steps > 0) ||
    (isFiniteNum(pt.sleepDurationMin) && pt.sleepDurationMin > 0) ||
    (isFiniteNum(pt.activeCalories) && pt.activeCalories > 0) ||
    isFiniteNum(pt.recoveryScore) ||
    isFiniteNum(pt.sleepScore) ||
    isFiniteNum(pt.hrvMs) ||
    isFiniteNum(pt.restingHrBpm) ||
    isFiniteNum(pt.spo2Avg) ||
    isFiniteNum(pt.stressAvg) ||
    (isFiniteNum(pt.rawTrimp) && pt.rawTrimp > 0)
  );
}

function hasDayData(day: DailyOverview | null): boolean {
  if (!day) return false;
  return (
    (isFiniteNum(day.steps) && day.steps > 0) ||
    (isFiniteNum(day.activeCalories) && day.activeCalories > 0) ||
    (isFiniteNum(day.sleep.durationMin) && day.sleep.durationMin > 0) ||
    day.heartRateSeries.length > 0 ||
    day.workouts.length > 0 ||
    isFiniteNum(day.hrvMs) ||
    isFiniteNum(day.restingHrBpm) ||
    isFiniteNum(day.spo2Avg) ||
    isFiniteNum(day.recovery.score) ||
    isFiniteNum(day.sleep.score) ||
    day.stress.sampleCount > 0
  );
}

function summarizeMetric(
  points: readonly TrendPoint[],
  pick: (pt: TrendPoint) => number | null | undefined,
  options: {
    digits?: number;
    minValue?: number;
    maxValue?: number;
    positiveOnly?: boolean;
    includeRange?: boolean;
    includeRecent7d?: boolean;
  } = {},
): Record<string, number> | null {
  const digits = options.digits ?? 1;
  const minValue = options.minValue ?? 0;
  const maxValue = options.maxValue;
  const positiveOnly = options.positiveOnly === true;
  const includeRange = options.includeRange !== false;
  const isValid = (v: number | null | undefined): v is number =>
    isFiniteNum(v) &&
    v >= minValue &&
    (maxValue === undefined || v <= maxValue) &&
    (!positiveOnly || v > 0);
  let sum = 0;
  let count = 0;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const pt of points) {
    const v = pick(pt);
    if (!isValid(v)) continue;
    sum += v;
    count += 1;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (count === 0) return null;
  const out: Record<string, number> = {
    count,
    avg: roundOpt(sum / count, digits) ?? 0,
  };
  if (includeRange) {
    out.min = roundOpt(min, digits) ?? 0;
    out.max = roundOpt(max, digits) ?? 0;
  }
  if (options.includeRecent7d !== false && points.length > 7) {
    let rSum = 0;
    let rCount = 0;
    for (const pt of points.slice(-7)) {
      const v = pick(pt);
      if (!isValid(v)) continue;
      rSum += v;
      rCount += 1;
    }
    if (rCount > 0) {
      out.recent7dAvg = roundOpt(rSum / rCount, digits) ?? 0;
    }
  }
  return out;
}

function summarizeWorkoutsWindow(
  workouts: readonly WorkoutSummary[],
  shownCount: number,
): Record<string, unknown> {
  let totalDurationSec = 0;
  let totalDistanceM = 0;
  let hasDistance = false;
  let totalCalories = 0;
  let hasCalories = false;
  const bySportMap = new Map<
    string,
    { count: number; durationSec: number; distanceM: number; hasDistance: boolean }
  >();
  for (const w of workouts) {
    const dur = isFiniteNum(w.durationSec) && w.durationSec >= 0 ? w.durationSec : 0;
    const dist = isFiniteNum(w.distanceM) && w.distanceM >= 0 ? w.distanceM : null;
    const cal = isFiniteNum(w.calories) && w.calories >= 0 ? w.calories : null;
    totalDurationSec += dur;
    if (dist !== null) {
      totalDistanceM += dist;
      hasDistance = true;
    }
    if (cal !== null) {
      totalCalories += cal;
      hasCalories = true;
    }
    const sport = sanitizeLabel(w.sportKey) || sanitizeLabel(w.category) || 'other';
    const prev = bySportMap.get(sport) ?? {
      count: 0,
      durationSec: 0,
      distanceM: 0,
      hasDistance: false,
    };
    prev.count += 1;
    prev.durationSec += dur;
    if (dist !== null) {
      prev.distanceM += dist;
      prev.hasDistance = true;
    }
    bySportMap.set(sport, prev);
  }
  const bySport = [...bySportMap.entries()]
    .sort(
      (a, b) =>
        b[1].count - a[1].count ||
        b[1].durationSec - a[1].durationSec ||
        (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0),
    )
    .slice(0, MAX_SUMMARY_SPORTS)
    .map(([sport, agg]) => ({
      sport,
      count: agg.count,
      durationMin: Math.round(agg.durationSec / 60),
      distanceKm: agg.hasDistance ? roundOpt(agg.distanceM / 1000, 2) : null,
    }));
  const otherSportsCount = Math.max(0, bySportMap.size - bySport.length);
  return {
    totalCount: workouts.length,
    shownCount,
    totalDurationMin: Math.round(totalDurationSec / 60),
    totalDistanceKm: hasDistance ? roundOpt(totalDistanceM / 1000, 2) : null,
    totalCalories: hasCalories ? Math.round(totalCalories) : null,
    bySport,
    ...(otherSportsCount > 0 ? { otherSportsCount } : {}),
  };
}

function summarizeWorkout(w: WorkoutSummary): Record<string, unknown> {
  const validTz =
    w.tzOffsetMin != null &&
    Number.isFinite(w.tzOffsetMin) &&
    w.tzOffsetMin >= -720 &&
    w.tzOffsetMin <= 840;
  const startLocal = validTz
    ? `${w.date} ${formatClockHmWithOffset(w.startTime, w.tzOffsetMin)}`
    : w.date;
  return {
    startLocal,
    sport: sanitizeLabel(w.sportKey),
    category: sanitizeLabel(w.category),
    durationMin: Math.round(w.durationSec / 60),
    distanceKm: w.distanceM != null ? roundOpt(w.distanceM / 1000, 2) : null,
    calories: w.calories != null ? Math.round(w.calories) : null,
    avgHr: w.avgHr != null ? Math.round(w.avgHr) : null,
    maxHr: w.maxHr != null ? Math.round(w.maxHr) : null,
    aerobicEffect: roundOpt(w.aerobicEffect, 1),
    anaerobicEffect: roundOpt(w.anaerobicEffect, 1),
    elevationGainM: w.elevationGainM != null ? Math.round(w.elevationGainM) : null,
    heatStress: w.heatStressLevel ?? null,
    vo2Estimate: roundOpt(w.vo2MaxEstimate, 1),
  };
}

/**
 * Builds a PII-free, aggregated health summary for BYOK AI chat.
 *
 * Explicitly excludes `userId`, usernames, emails, `did`/`sn`/`mac`, device aliases,
 * `miConnected`, `syncStatus`, raw HR/stress/hourly-step series, `sleepStages`,
 * `weatherCityId`, GPS coordinates, and chronological `actualAge`.
 *
 * Returns `null` when both `day` and `trends` contain no recorded physiological data
 * (e.g. disconnected zeroed payloads from `/api/dashboard/today`).
 */
export function buildHealthSnapshot(
  day: DailyOverview | null,
  trends: TrendsResponse | null,
  lang: Lang,
  options: { isToday?: boolean } = {},
): Record<string, unknown> | null {
  const allPoints = trends?.points ?? [];
  const recentPoints = allPoints.slice(-MAX_RECENT_DAYS);
  const allowedDates = new Set(recentPoints.map((p) => p.date));
  const inWindowWorkouts = (trends?.workouts ?? []).filter(
    (w) => allowedDates.size === 0 || allowedDates.has(w.date),
  );
  const trendsHaveData = recentPoints.some(hasTrendPointData) || inWindowWorkouts.length > 0;
  const dayHasData = hasDayData(day);

  if (!dayHasData && !trendsHaveData) {
    return null;
  }

  const reportDate = day?.date ?? recentPoints[recentPoints.length - 1]?.date ?? '';
  const snapshot: Record<string, unknown> = {
    schemaVersion: 1,
    lang,
    reportDate,
    isToday: options.isToday ?? true,
  };

  if (day) {
    snapshot.day = {
      recovery: {
        score: day.recovery.score,
        zone: day.recovery.zone,
        calibrating: day.recovery.calibrating,
        hrvDeltaPct: roundOpt(day.recovery.hrvDeltaPct, 1),
        rhrDeltaBpm: roundOpt(day.recovery.rhrDeltaBpm, 1),
        spo2Penalty: day.recovery.spo2Penalty,
      },
      vitals: {
        hrvMs: roundOpt(day.hrvMs, 1),
        hrvRange: day.hrvRange
          ? { min: roundOpt(day.hrvRange.min, 1), max: roundOpt(day.hrvRange.max, 1) }
          : null,
        restingHrBpm: roundOpt(day.restingHrBpm, 1),
        spo2Avg: roundOpt(day.spo2Avg, 1),
      },
      sleep: {
        score: day.sleep.score,
        hasOvernight: day.sleep.hasOvernight,
        durationMin: Math.round(day.sleep.durationMin),
        primaryDurationMin:
          day.sleep.primaryDurationMin != null ? Math.round(day.sleep.primaryDurationMin) : null,
        napMin: day.sleep.napMin != null ? Math.round(day.sleep.napMin) : 0,
        sleepNeedMin: Math.round(day.sleep.sleepNeedMin),
        debtMin: Math.round(day.sleep.debtMin),
        efficiencyPct: roundOpt(day.sleep.efficiency, 1),
        deepMin: Math.round(day.sleep.deepMin),
        lightMin: Math.round(day.sleep.lightMin),
        remMin: Math.round(day.sleep.remMin),
        awakeMin: Math.round(day.sleep.awakeMin),
        restorativePct: roundOpt(day.sleep.restorativePct, 1),
        breathRate: roundOpt(day.sleep.breathRate, 1),
        breathStatus: day.sleep.breathStatus ?? null,
      },
      strain: {
        strainPct: roundOpt(day.strain.strainPct, 1),
        strainIndex: roundOpt(day.strain.strainIndex, 1),
        rawTrimp: roundOpt(day.strain.rawTrimp, 1),
        avgBpm: roundOpt(day.strain.avgBpm, 0),
        peakBpm: roundOpt(day.strain.peakBpm, 0),
        zonesMin: day.strain.zones,
      },
      targetStrain: {
        minPct: day.targetStrain.minPct,
        maxPct: day.targetStrain.maxPct,
        progressStatus: day.targetStrain.progressStatus,
        loadAdjustment: day.targetStrain.loadAdjustment,
        adviceCode: day.targetStrain.adviceCode,
      },
      activity: {
        steps: Math.round(day.steps),
        stepGoal: Math.round(day.stepGoal),
        activeCalories: Math.round(day.activeCalories),
        caloriesSource: day.caloriesSource,
        totalCalories: day.totalCalories != null ? Math.round(day.totalCalories) : null,
        recentWorkouts7d: day.recentWorkouts7d,
      },
      stress:
        day.stress.sampleCount > 0
          ? {
              avg: roundOpt(day.stress.avg, 1),
              max: roundOpt(day.stress.max, 0),
              level: day.stress.level,
              highStressMin: Math.round(day.stress.highStressMin),
              relaxedMin: Math.round(day.stress.relaxedMin),
              balanceScore: day.stress.balanceScore,
              source: day.stress.source ?? null,
            }
          : null,
      healthMonitor: {
        status: day.healthMonitor.status,
        flaggedCount: day.healthMonitor.flaggedCount,
        reasonCodes: day.healthMonitor.reasonCodes,
        recommendRest: day.healthMonitor.recommendRest,
      },
      trainingLoad: {
        acuteTrimp7d: roundOpt(day.trainingLoad.acuteTrimp7d, 1),
        chronicTrimp28d: roundOpt(day.trainingLoad.chronicTrimp28d, 1),
        acwr: roundOpt(day.trainingLoad.acwr, 2),
        status: day.trainingLoad.status,
        calibrating: day.trainingLoad.calibrating,
        weeklyTrimpTotal: roundOpt(day.trainingLoad.weeklyTrimpTotal, 1),
        weeklyAerobicMin: Math.round(day.trainingLoad.weeklyAerobicMin),
        weeklyAerobicGoalMin: Math.round(day.trainingLoad.weeklyAerobicGoalMin),
      },
      cardioFitness:
        day.cardioFitness.vo2Max != null
          ? {
              vo2Max: roundOpt(day.cardioFitness.vo2Max, 1),
              rating: day.cardioFitness.rating,
              // Omit `fitnessAge` so `fitnessAge - ageDeltaYears` cannot expose `actualAge`.
              ageDeltaYears: day.cardioFitness.ageDelta,
              method: day.cardioFitness.method,
            }
          : null,
      travel: day.travelStatus.active
        ? {
            circadianShiftHours: day.travelStatus.circadianShiftHours,
            direction: day.travelStatus.direction,
            daysSinceArrival: day.travelStatus.daysSinceArrival,
            remainingAdaptationDays: day.travelStatus.remainingAdaptationDays,
          }
        : null,
    };
  }

  if (trends && trendsHaveData) {
    // `trends.workouts` is normally newest-first; sort explicitly descending and take latest 24.
    const sortedWorkouts = [...inWindowWorkouts]
      .sort((a, b) => b.startTime - a.startTime)
      .slice(0, MAX_RECENT_WORKOUTS)
      .map(summarizeWorkout);

    const pointsDays = recentPoints.length;
    const fullRangeDays = trends.days;

    snapshot.trends = {
      pointsDays,
      fullRangeDays,
      hrvBaselineMean: roundOpt(trends.hrvBaselineMean, 1),
      rhrBaselineMean: roundOpt(trends.rhrBaselineMean, 1),
      hrvStatus: trends.hrvStatus
        ? {
            status: trends.hrvStatus.status,
            rolling7dGeoMean: roundOpt(trends.hrvStatus.rolling7dGeoMean, 1),
            baselineGeoMean: roundOpt(trends.hrvStatus.baselineGeoMean, 1),
            deltaPct: roundOpt(trends.hrvStatus.deltaPct, 1),
          }
        : null,
      // Ranges align with `packages/core/src/analytics/comparison.ts` so AI summaries match UI baselines
      // (overnight-eligible sleep >= 180 min excludes nap-only days; strain requires strainPct > 0 or rawTrimp > 0).
      windowSummary: {
        days: pointsDays,
        recovery: summarizeMetric(recentPoints, (pt) => pt.recoveryScore, {
          digits: 1,
          minValue: 0,
          maxValue: 100,
        }),
        strainPct: summarizeMetric(
          recentPoints,
          (pt) =>
            isFiniteNum(pt.strainPct) &&
            pt.strainPct >= 0 &&
            (pt.strainPct > 0 || (isFiniteNum(pt.rawTrimp) && pt.rawTrimp > 0))
              ? pt.strainPct
              : null,
          { digits: 1, minValue: 0 },
        ),
        sleepScore: summarizeMetric(recentPoints, (pt) => pt.sleepScore, {
          digits: 1,
          minValue: 0,
          maxValue: 100,
        }),
        sleepMin: summarizeMetric(recentPoints, (pt) => pt.sleepDurationMin, {
          digits: 0,
          minValue: 180,
        }),
        hrvMs: summarizeMetric(recentPoints, (pt) => pt.hrvMs, {
          digits: 1,
          minValue: 5,
          maxValue: 300,
        }),
        rhr: summarizeMetric(recentPoints, (pt) => pt.restingHrBpm, {
          digits: 1,
          minValue: 30,
          maxValue: 130,
        }),
        spo2: summarizeMetric(recentPoints, (pt) => pt.spo2Avg, {
          digits: 1,
          minValue: 70,
          maxValue: 100,
          includeRecent7d: false,
        }),
        stressAvg: summarizeMetric(recentPoints, (pt) => pt.stressAvg, {
          digits: 1,
          minValue: 1,
          maxValue: 100,
          includeRecent7d: false,
        }),
        steps: summarizeMetric(recentPoints, (pt) => pt.steps, {
          digits: 0,
          positiveOnly: true,
          includeRange: false,
        }),
        activeCal: summarizeMetric(recentPoints, (pt) => pt.activeCalories, {
          digits: 0,
          positiveOnly: true,
          includeRange: false,
        }),
        workouts: summarizeWorkoutsWindow(inWindowWorkouts, sortedWorkouts.length),
      },
      fullRangeAggregates: {
        rangeDays: fullRangeDays,
        avgActiveCalories: roundOpt(trends.avgActiveCalories, 0),
        avgStress: roundOpt(trends.avgStress, 1),
        stressHrvCorrelation: trends.stressHrvCorrelation
          ? {
              pairedDays: trends.stressHrvCorrelation.pairedDays,
              hrvDiffPct: roundOpt(trends.stressHrvCorrelation.hrvDiffPct, 1),
            }
          : null,
      },
      points: recentPoints.map((pt) => ({
        date: pt.date,
        recovery: pt.recoveryScore,
        zone: pt.recoveryZone,
        strainPct: roundOpt(pt.strainPct, 0),
        sleepScore: pt.sleepScore,
        sleepMin: Math.round(pt.sleepDurationMin),
        hrvMs: roundOpt(pt.hrvMs, 1),
        rhr: roundOpt(pt.restingHrBpm, 0),
        spo2: roundOpt(pt.spo2Avg, 1),
        stressAvg: roundOpt(pt.stressAvg, 0),
        steps: Math.round(pt.steps),
        activeCal: Math.round(pt.activeCalories),
      })),
      recentWorkouts: sortedWorkouts,
    };
  }

  return snapshot;
}
