import { formatClockHmWithOffset } from '../format';
import type { Lang } from '../i18n';
import type { DailyOverview, TrendPoint, TrendsResponse, WorkoutSummary } from '../types';

const MAX_RECENT_DAYS = 30;
const MAX_RECENT_WORKOUTS = 24;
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
  return Math.round(v * f) / f;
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
