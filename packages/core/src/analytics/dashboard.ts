import { formatDateInTz } from '../miclient/parsers.js';
import { HeartRateSample, SleepStage } from '../miclient/types.js';
import {
  AsyncPulseDataReader,
  DEFAULT_USER_ID,
  PulseDataReader,
  StoredSleepRow,
  StoredWorkoutRow,
  UserProfileSettings,
} from '../storage/types.js';
import { calculateBmrKcal, calculateHrEnergy } from './energy.js';
import {
  calculateCardioFitness,
  CardioFitnessResult,
  estimateWorkoutVo2Max,
} from './fitness.js';
import { calculateRecovery, RecoveryResult } from './recovery.js';
import {
  calculateSleepAnalysis,
  dedupeStoredSleepRows,
  groupSleepEpisodes,
  SleepAnalysisResult,
} from './sleep.js';
import { calculateDailyStrain, StrainResult } from './strain.js';
import {
  calculateTargetStrain,
  calculateTrainingLoad,
  DailyLoadEntry,
  TargetStrainGuidance,
  TrainingLoadSummary,
} from './trainingLoad.js';

export interface WorkoutSummary extends StoredWorkoutRow {
  spo2Avg: number | null;
  spo2Min: number | null;
  spo2Max: number | null;
  vo2MaxEstimate: number | null;
}

export interface DailyOverview {
  date: string;
  recovery: RecoveryResult;
  strain: StrainResult;
  sleep: SleepAnalysisResult;
  targetStrain: TargetStrainGuidance;
  trainingLoad: TrainingLoadSummary;
  cardioFitness: CardioFitnessResult;
  workouts: WorkoutSummary[];
  /** True when the user has any synced workout in the recent 60-day baseline window. */
  hasRecentWorkouts: boolean;
  /** Number of synced workouts in the rolling 7-day window ending on `date`. */
  recentWorkouts7d: number;
  /** True when any sleep session in the recent 60-day baseline window includes overnight HRV. */
  hasRecentHrv: boolean;
  hrvMs: number | null;
  hrvRange: { min: number; max: number } | null;
  restingHrBpm: number | null;
  spo2Avg: number | null;
  steps: number;
  activeCalories: number;
  caloriesSource: CaloriesSource;
  bmrCalories: number | null;
  totalCalories: number | null;
  stepGoal: number;
  sleepStages: SleepStage[];
  sleepWindow: { startTime: number; endTime: number } | null;
  heartRateSeries: Array<{ ts: number; bpm: number }>;
}

export interface TrendPoint {
  date: string;
  recoveryScore: number | null;
  recoveryZone: RecoveryResult['zone'];
  strainPct: number;
  strainIndex: number;
  rawTrimp: number;
  aerobicMin: number;
  sleepScore: number | null;
  sleepDurationMin: number;
  hrvMs: number | null;
  restingHrBpm: number | null;
  steps: number;
  activeCalories: number;
}

export interface TrendsResponse {
  days: number;
  hrvBaselineMean: number | null;
  hrvBaselineStd: number | null;
  rhrBaselineMean: number | null;
  rhrBaselineStd: number | null;
  trainingLoad: TrainingLoadSummary;
  cardioFitness: CardioFitnessResult;
  avgActiveCalories: number | null;
  bmrCalories: number | null;
  workouts: WorkoutSummary[];
  points: TrendPoint[];
}

export function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function buildDateList(endDate: string, count: number): string[] {
  const dates: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    dates.push(shiftIsoDate(endDate, -i));
  }
  return dates;
}

function extractHrvForDay(sessions: StoredSleepRow[]): {
  avg: number | null;
  range: { min: number; max: number } | null;
} {
  const withHrv = sessions.filter((s) => s.avgHrvMs != null);
  if (withHrv.length === 0) return { avg: null, range: null };
  // Use the longest sleep session with HRV (primary overnight sleep)
  withHrv.sort((a, b) => b.durationMin - a.durationMin);
  const primary = withHrv[0];
  return {
    avg: primary.avgHrvMs,
    range:
      primary.minHrvMs != null && primary.maxHrvMs != null
        ? { min: primary.minHrvMs, max: primary.maxHrvMs }
        : null,
  };
}

const hourFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getLocalHourInTz(epochSec: number, timeZone: string): number {
  let fmt = hourFormatterCache.get(timeZone);
  if (!fmt) {
    if (hourFormatterCache.size >= 64) hourFormatterCache.clear();
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: 'numeric',
      hourCycle: 'h23',
    });
    hourFormatterCache.set(timeZone, fmt);
  }
  const parsed = Number(fmt.format(new Date(epochSec * 1000)));
  return Number.isFinite(parsed) ? parsed : 12;
}

function isPartialDayForHr(
  date: string,
  todayInTz: string,
  hrSamples: HeartRateSample[],
  nowHourInTz: number,
): boolean {
  if (date !== todayInTz) return false;
  if (nowHourInTz < 20) {
    if (hrSamples.length < 2) return true;
    let minTs = hrSamples[0].timestamp;
    let maxTs = hrSamples[0].timestamp;
    for (const s of hrSamples) {
      if (s.timestamp < minTs) minTs = s.timestamp;
      if (s.timestamp > maxTs) maxTs = s.timestamp;
    }
    return maxTs - minTs < 16 * 3600;
  }
  return false;
}

function getPrimaryOvernightEpisode(sessions: StoredSleepRow[]): StoredSleepRow[] | null {
  const episodes = groupSleepEpisodes(sessions);
  const overnight = episodes
    .map((ep) => ({ ep, totalMin: ep.reduce((sum, s) => sum + s.durationMin, 0) }))
    .filter((x) => x.totalMin >= 180)
    .sort((a, b) => b.totalMin - a.totalMin);
  return overnight[0]?.ep ?? null;
}

function getEpisodeWindow(episode: StoredSleepRow[]): { startTime: number; endTime: number } {
  return {
    startTime: Math.min(...episode.map((s) => s.startTime)),
    endTime: Math.max(...episode.map((s) => s.endTime)),
  };
}

function mergeEpisodeStages(episode: StoredSleepRow[]): SleepStage[] {
  const raw = episode
    .flatMap((s) => s.stages)
    .sort((a, b) => a.startTime - b.startTime);
  if (raw.length <= 1) return raw;
  const out: SleepStage[] = [raw[0]];
  for (let i = 1; i < raw.length; i++) {
    const prev = out[out.length - 1];
    const curr = raw[i];
    if (curr.startTime - prev.endTime >= 60) {
      out.push({ startTime: prev.endTime, endTime: curr.startTime, stage: 5 });
    }
    out.push(curr);
  }
  return out;
}

function getOvernightEpisodeAvgHr(sessions: StoredSleepRow[]): number | null {
  const episodes = groupSleepEpisodes(sessions)
    .map((ep) => ({ ep, totalMin: ep.reduce((sum, s) => sum + s.durationMin, 0) }))
    .filter((x) => x.totalMin >= 180)
    .sort((a, b) => b.totalMin - a.totalMin);
  for (const { ep } of episodes) {
    const withHr = ep.filter((s) => s.avgHr != null && s.avgHr >= 25 && s.avgHr <= 220);
    if (withHr.length > 0) {
      const weightSum = withHr.reduce((sum, s) => sum + Math.max(1, s.durationMin), 0);
      const weightedHr = withHr.reduce(
        (sum, s) => sum + (s.avgHr as number) * Math.max(1, s.durationMin),
        0,
      );
      return Math.round(weightedHr / weightSum);
    }
  }
  return null;
}

function groupSleepRowsByDate(sleepRows: StoredSleepRow[]): Map<string, StoredSleepRow[]> {
  const rawByDate = new Map<string, StoredSleepRow[]>();
  for (const row of sleepRows) {
    const arr = rawByDate.get(row.date);
    if (arr) arr.push(row);
    else rawByDate.set(row.date, [row]);
  }
  const dedupedByDate = new Map<string, StoredSleepRow[]>();
  for (const [date, rows] of rawByDate.entries()) {
    dedupedByDate.set(date, dedupeStoredSleepRows(rows));
  }
  return dedupedByDate;
}

function findMissingRhrDateSpans(
  baselineDates: string[],
  hrFetchStart: string,
  rhrMap: Map<string, number>,
  sleepByDate: Map<string, StoredSleepRow[]>,
): Array<[string, string]> {
  const missing: string[] = [];
  for (const d of baselineDates) {
    if (d >= hrFetchStart) continue;
    if (rhrMap.has(d)) continue;
    if (getOvernightEpisodeAvgHr(sleepByDate.get(d) ?? []) != null) continue;
    missing.push(d);
  }
  if (missing.length === 0) return [];
  const spans: Array<[string, string]> = [];
  let spanStart = missing[0];
  let spanEnd = missing[0];
  for (let i = 1; i < missing.length; i++) {
    if (shiftIsoDate(spanEnd, 1) === missing[i]) {
      spanEnd = missing[i];
    } else {
      spans.push([spanStart, spanEnd]);
      spanStart = missing[i];
      spanEnd = missing[i];
    }
  }
  spans.push([spanStart, spanEnd]);
  return spans;
}

function averageSpo2(vals: number[]): number | null {
  if (vals.length === 0) return null;
  return Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10;
}

function resolveRestingHr(
  date: string,
  explicitRhrMap: Map<string, number>,
  sessions: StoredSleepRow[],
  hrSamples: HeartRateSample[],
): number | null {
  const explicit = explicitRhrMap.get(date);
  if (explicit != null) return explicit;
  // Pick the longest overnight sleep episode (>= 3h total, including split nights) with valid average HR.
  const overnightHr = getOvernightEpisodeAvgHr(sessions);
  if (overnightHr != null) {
    return overnightHr;
  }
  // Require >= 6 hours of elapsed HR coverage (independent of 1m/10m/30m sampling rate or
  // 1-second workout bursts) and bucket per minute before taking 10th-percentile RHR.
  if (hrSamples.length >= 12) {
    let minTs = hrSamples[0].timestamp;
    let maxTs = hrSamples[0].timestamp;
    const perMinute = new Map<number, { sum: number; count: number }>();
    for (const s of hrSamples) {
      if (s.timestamp < minTs) minTs = s.timestamp;
      if (s.timestamp > maxTs) maxTs = s.timestamp;
      const minBucket = Math.floor(s.timestamp / 60);
      const cur = perMinute.get(minBucket);
      if (cur) {
        cur.sum += s.bpm;
        cur.count += 1;
      } else {
        perMinute.set(minBucket, { sum: s.bpm, count: 1 });
      }
    }
    if (maxTs - minTs >= 6 * 3600 && perMinute.size >= 12) {
      const sortedBpms = [...perMinute.values()]
        .map((m) => Math.round(m.sum / m.count))
        .sort((a, b) => a - b);
      const p10 = sortedBpms[Math.floor(sortedBpms.length * 0.1)];
      return p10 ?? null;
    }
  }
  return null;
}

function downsampleHr(samples: HeartRateSample[], maxPoints = 180): Array<{ ts: number; bpm: number }> {
  if (samples.length <= maxPoints) {
    return samples.map((s) => ({ ts: s.timestamp, bpm: s.bpm }));
  }
  const bucketSize = Math.ceil(samples.length / maxPoints);
  const out: Array<{ ts: number; bpm: number }> = [];
  for (let i = 0; i < samples.length; i += bucketSize) {
    const slice = samples.slice(i, i + bucketSize);
    const avgBpm = Math.round(slice.reduce((a, s) => a + s.bpm, 0) / slice.length);
    out.push({ ts: slice[Math.floor(slice.length / 2)].timestamp, bpm: avgBpm });
  }
  return out;
}

export type CaloriesSource = 'heart_rate' | 'device' | 'none';

/**
 * Active calories: prefer the heart-rate Flex-HR/Keytel estimate (needs weight) so
 * non-workout days still reflect daily movement; fall back to Mi Fitness active calories
 * or workout totals. When both exist, take the larger so recorded workouts are never undercounted.
 */
function resolveActiveCalories(
  hr: HeartRateSample[],
  profile: UserProfileSettings,
  restingHr: number | null,
  deviceKcal: number,
  calibratedVo2Max?: number | null,
): { kcal: number; source: CaloriesSource } {
  const est = calculateHrEnergy(hr, profile, restingHr, calibratedVo2Max);
  if (est && est.coverageMinutes >= 30 && est.activeKcal >= deviceKcal) {
    return { kcal: est.activeKcal, source: 'heart_rate' };
  }
  if (deviceKcal > 0) return { kcal: Math.round(deviceKcal), source: 'device' };
  if (est && est.coverageMinutes >= 30) {
    return { kcal: est.activeKcal, source: 'heart_rate' };
  }
  return { kcal: 0, source: 'none' };
}

function summarizeWorkoutSpO2(w: StoredWorkoutRow, windowVals: number[]): WorkoutSummary {
  if (windowVals.length === 0) {
    return { ...w, spo2Avg: null, spo2Min: null, spo2Max: null, vo2MaxEstimate: null };
  }
  const spo2Avg = Math.round((windowVals.reduce((a, b) => a + b, 0) / windowVals.length) * 10) / 10;
  const spo2Min = Math.min(...windowVals);
  const spo2Max = Math.max(...windowVals);
  return { ...w, spo2Avg, spo2Min, spo2Max, vo2MaxEstimate: null };
}

function attachWorkoutVo2Estimates(
  workouts: WorkoutSummary[],
  cardioFitness: CardioFitnessResult,
  profile: UserProfileSettings,
): WorkoutSummary[] {
  if (cardioFitness.restingHrUsed == null) return workouts;
  const ctx = {
    actualAge: cardioFitness.actualAge,
    sex: profile.sex,
    maxHrUsed: cardioFitness.maxHrUsed,
    restingHrUsed: cardioFitness.restingHrUsed,
    weightKg: profile.weightKg,
  };
  return workouts.map((w) => {
    const est = estimateWorkoutVo2Max(w, ctx);
    return est ? { ...w, vo2MaxEstimate: est.vo2Max } : { ...w, vo2MaxEstimate: null };
  });
}

interface DailySnapshot {
  effectiveDate: string;
  todayInTz: string;
  nowHourInTz: number;
  profile: UserProfileSettings;
  sleepRows: StoredSleepRow[];
  rhrMap: Map<string, number>;
  hrByDate: Map<string, HeartRateSample[]>;
  spo2Map: Map<string, number[]>;
  overnightSpo2Vals: number[];
  stepsMap: Map<string, number>;
  caloriesMap: Map<string, number>;
  allRecentWorkouts: StoredWorkoutRow[];
  todayWorkouts: WorkoutSummary[];
}

function computeDailyOverview(snapshot: DailySnapshot): DailyOverview {
  const {
    effectiveDate,
    todayInTz,
    nowHourInTz,
    profile,
    sleepRows,
    rhrMap,
    hrByDate,
    spo2Map,
    overnightSpo2Vals,
    stepsMap,
    caloriesMap,
    allRecentWorkouts,
    todayWorkouts,
  } = snapshot;
  const yesterday = shiftIsoDate(effectiveDate, -1);

  const sleepByDate = groupSleepRowsByDate(sleepRows);

  // Rolling 60-day baseline windows (excluding targetDate itself), shared identically with buildTrends.
  const baselineDates = buildDateList(shiftIsoDate(effectiveDate, -1), 60);
  const baselineHrvValues: number[] = [];
  const baselineRhrValues: number[] = [];
  for (const date of baselineDates) {
    const sessions = sleepByDate.get(date) ?? [];
    const hrv = extractHrvForDay(sessions).avg;
    if (hrv != null) baselineHrvValues.push(hrv);
    const rhr = resolveRestingHr(date, rhrMap, sessions, hrByDate.get(date) ?? []);
    if (rhr != null) baselineRhrValues.push(rhr);
  }

  // Yesterday strain & sleep deficit for dynamic Sleep Need
  const ySessions = sleepByDate.get(yesterday) ?? [];
  const yHr = hrByDate.get(yesterday) ?? [];
  const yRhr = resolveRestingHr(yesterday, rhrMap, ySessions, yHr);
  const yStrain = calculateDailyStrain(yHr, {
    age: profile.age,
    sex: profile.sex,
    customMaxHr: profile.customMaxHr,
    restingHr: yRhr,
  });
  const ySleep = calculateSleepAnalysis(ySessions, profile.baseSleepNeedMin);

  // Today metrics (only carry over sleep debt if yesterday had an actual overnight sleep)
  const todaySessions = sleepByDate.get(effectiveDate) ?? [];
  const todayHr = hrByDate.get(effectiveDate) ?? [];
  const todayHrv = extractHrvForDay(todaySessions);
  const todayRhr = resolveRestingHr(effectiveDate, rhrMap, todaySessions, todayHr);
  const todaySleep = calculateSleepAnalysis(
    todaySessions,
    profile.baseSleepNeedMin,
    ySleep.hasOvernight ? ySleep.debtMin : 0,
    yStrain.strainPct,
  );

  // Prefer overnight sleep SpO2 for Recovery penalty so daytime wrist motion doesn't skew morning score.
  const todaySpo2Vals = spo2Map.get(effectiveDate) ?? [];
  const recoverySpo2Avg =
    overnightSpo2Vals.length > 0 ? averageSpo2(overnightSpo2Vals) : averageSpo2(todaySpo2Vals);
  const spo2Avg = recoverySpo2Avg;

  const todayStrain = calculateDailyStrain(todayHr, {
    age: profile.age,
    sex: profile.sex,
    customMaxHr: profile.customMaxHr,
    restingHr: todayRhr,
  });

  const todayRecovery = calculateRecovery({
    hrvMs: todayHrv.avg,
    restingHrBpm: todayRhr,
    sleepScore: todaySleep.score,
    spo2Avg: recoverySpo2Avg,
    baselineHrvValues,
    baselineRhrValues,
  });

  // 28-day acute/chronic Training Load Balance & Recovery-guided Target Strain
  const loadDates = buildDateList(effectiveDate, 28);
  const loadEntries: DailyLoadEntry[] = loadDates.map((d) => {
    if (d === effectiveDate) {
      return {
        date: d,
        rawTrimp: todayStrain.rawTrimp,
        strainPct: todayStrain.strainPct,
        aerobicMin:
          todayStrain.zones.zone2 +
          todayStrain.zones.zone3 +
          todayStrain.zones.zone4 +
          todayStrain.zones.zone5,
        hasHrData: todayHr.length > 0,
        isPartialDay: isPartialDayForHr(d, todayInTz, todayHr, nowHourInTz),
      };
    }
    if (d === yesterday) {
      return {
        date: d,
        rawTrimp: yStrain.rawTrimp,
        strainPct: yStrain.strainPct,
        aerobicMin:
          yStrain.zones.zone2 +
          yStrain.zones.zone3 +
          yStrain.zones.zone4 +
          yStrain.zones.zone5,
        hasHrData: yHr.length > 0,
        isPartialDay: isPartialDayForHr(d, todayInTz, yHr, nowHourInTz),
      };
    }
    const dayHr = hrByDate.get(d) ?? [];
    if (dayHr.length === 0) {
      return { date: d, rawTrimp: 0, strainPct: 0, aerobicMin: 0, hasHrData: false };
    }
    const dayRhr = resolveRestingHr(d, rhrMap, sleepByDate.get(d) ?? [], dayHr);
    const dayStrain = calculateDailyStrain(dayHr, {
      age: profile.age,
      sex: profile.sex,
      customMaxHr: profile.customMaxHr,
      restingHr: dayRhr,
    });
    return {
      date: d,
      rawTrimp: dayStrain.rawTrimp,
      strainPct: dayStrain.strainPct,
      aerobicMin:
        dayStrain.zones.zone2 +
        dayStrain.zones.zone3 +
        dayStrain.zones.zone4 +
        dayStrain.zones.zone5,
      hasHrData: true,
      isPartialDay: isPartialDayForHr(d, todayInTz, dayHr, nowHourInTz),
    };
  });
  const trainingLoad = calculateTrainingLoad(loadEntries);
  const targetStrain = calculateTargetStrain({
    recoveryScore: todayRecovery.score,
    recoveryZone: todayRecovery.zone,
    currentStrainPct: todayStrain.strainPct,
    trainingLoad,
  });

  const primaryEpisode = getPrimaryOvernightEpisode(todaySessions);
  const fallbackSleep = [...todaySessions].sort((a, b) => b.durationMin - a.durationMin)[0] ?? null;
  const sleepStages = primaryEpisode ? mergeEpisodeStages(primaryEpisode) : (fallbackSleep?.stages ?? []);
  const sleepWindow = primaryEpisode
    ? getEpisodeWindow(primaryEpisode)
    : fallbackSleep
      ? { startTime: fallbackSleep.startTime, endTime: fallbackSleep.endTime }
      : null;

  const cardioFitness = calculateCardioFitness({
    age: profile.age,
    sex: profile.sex,
    customMaxHr: profile.customMaxHr,
    weightKg: profile.weightKg,
    restingHrBaseline: todayRecovery.rhrBaseline?.mean ?? todayRhr,
    workouts: allRecentWorkouts,
  });

  const enrichedTodayWorkouts = attachWorkoutVo2Estimates(todayWorkouts, cardioFitness, profile);
  const calibratedVo2 =
    cardioFitness.method === 'running_calibrated' || cardioFitness.method === 'walking_calibrated'
      ? cardioFitness.vo2Max
      : null;
  const workoutKcalFallback = todayWorkouts.reduce((sum, w) => sum + (w.calories ?? 0), 0);
  const { kcal: activeCalories, source: caloriesSource } = resolveActiveCalories(
    todayHr,
    profile,
    todayRhr,
    Math.max(caloriesMap.get(effectiveDate) ?? 0, workoutKcalFallback),
    calibratedVo2,
  );
  const bmrCalories = calculateBmrKcal(profile);
  const totalCalories = bmrCalories != null ? bmrCalories + activeCalories : null;

  const sevenDayStart = shiftIsoDate(effectiveDate, -6);
  const recentWorkouts7d = allRecentWorkouts.filter(
    (w) => w.date >= sevenDayStart && w.date <= effectiveDate,
  ).length;
  const hasRecentHrv = sleepRows.some((s) => s.avgHrvMs != null);

  return {
    date: effectiveDate,
    recovery: todayRecovery,
    strain: todayStrain,
    sleep: todaySleep,
    targetStrain,
    trainingLoad,
    cardioFitness,
    workouts: enrichedTodayWorkouts,
    hasRecentWorkouts: allRecentWorkouts.length > 0,
    recentWorkouts7d,
    hasRecentHrv,
    hrvMs: todayHrv.avg,
    hrvRange: todayHrv.range,
    restingHrBpm: todayRhr,
    spo2Avg,
    steps: stepsMap.get(effectiveDate) ?? 0,
    activeCalories,
    caloriesSource,
    bmrCalories,
    totalCalories,
    stepGoal: profile.stepGoal,
    sleepStages,
    sleepWindow,
    heartRateSeries: downsampleHr(todayHr),
  };
}

interface TrendsSnapshot {
  clampedDays: number;
  endDate: string;
  todayInTz: string;
  nowHourInTz: number;
  dates: string[];
  profile: UserProfileSettings;
  sleepRows: StoredSleepRow[];
  rhrMap: Map<string, number>;
  hrByDate: Map<string, HeartRateSample[]>;
  spo2ByDate: Map<string, number[]>;
  overnightSpo2ByDate: Map<string, number[]>;
  stepsMap: Map<string, number>;
  caloriesMap: Map<string, number>;
  allWorkouts: StoredWorkoutRow[];
  rangeWorkouts: WorkoutSummary[];
}

function computeTrends(snapshot: TrendsSnapshot): TrendsResponse {
  const {
    clampedDays,
    endDate,
    todayInTz,
    nowHourInTz,
    dates,
    profile,
    sleepRows,
    rhrMap,
    hrByDate,
    spo2ByDate,
    overnightSpo2ByDate,
    stepsMap,
    caloriesMap,
    allWorkouts,
    rangeWorkouts,
  } = snapshot;

  const workoutCalsByDate = new Map<string, number>();
  for (const w of allWorkouts) {
    if (w.calories != null && w.calories > 0) {
      workoutCalsByDate.set(w.date, (workoutCalsByDate.get(w.date) ?? 0) + w.calories);
    }
  }

  const sleepByDate = groupSleepRowsByDate(sleepRows);

  const allDatesInFetch = buildDateList(endDate, clampedDays + 60);
  const dailyHrv = new Map<string, number>();
  const dailyRhr = new Map<string, number>();
  for (const d of allDatesInFetch) {
    const sess = sleepByDate.get(d) ?? [];
    const hrv = extractHrvForDay(sess).avg;
    if (hrv != null) dailyHrv.set(d, hrv);
    const rhr = resolveRestingHr(d, rhrMap, sess, hrByDate.get(d) ?? []);
    if (rhr != null) dailyRhr.set(d, rhr);
  }

  // Compute Cardio Fitness using the exact same 60-day RHR baseline ending on endDate
  // as buildDailyOverview so VO2 max & Fitness Age never jump when toggling 7D / 30D / 60D.
  const fitnessWindowStart = shiftIsoDate(endDate, -60);
  const endRhrBaselineVals: number[] = [];
  for (const [bd, val] of dailyRhr.entries()) {
    if (bd >= fitnessWindowStart && bd < endDate && Number.isFinite(val) && val >= 30 && val <= 130) {
      endRhrBaselineVals.push(val);
    }
  }
  const fitnessRhrBaseline =
    endRhrBaselineVals.length > 0
      ? Math.round((endRhrBaselineVals.reduce((a, b) => a + b, 0) / endRhrBaselineVals.length) * 10) /
        10
      : (dailyRhr.get(endDate) ?? null);

  const cardioFitness = calculateCardioFitness({
    age: profile.age,
    sex: profile.sex,
    customMaxHr: profile.customMaxHr,
    weightKg: profile.weightKg,
    restingHrBaseline: fitnessRhrBaseline,
    workouts: allWorkouts.filter((w) => w.date >= fitnessWindowStart),
  });
  const enrichedRangeWorkouts = attachWorkoutVo2Estimates(rangeWorkouts, cardioFitness, profile);
  const calibratedVo2 =
    cardioFitness.method === 'running_calibrated' || cardioFitness.method === 'walking_calibrated'
      ? cardioFitness.vo2Max
      : null;

  // Match Today's 1-day lookback sleep debt + 60-day rolling baselines + overnight SpO2
  // so every date has identical Recovery, Sleep, Strain & Active Calories across Today and Trends.
  const prev0 = shiftIsoDate(dates[0], -1);
  const prev0Hr = hrByDate.get(prev0) ?? [];
  const prev0Rhr = dailyRhr.get(prev0) ?? resolveRestingHr(prev0, rhrMap, sleepByDate.get(prev0) ?? [], prev0Hr);
  let prevStrain = calculateDailyStrain(prev0Hr, {
    age: profile.age,
    sex: profile.sex,
    customMaxHr: profile.customMaxHr,
    restingHr: prev0Rhr,
  });

  const points: TrendPoint[] = dates.map((d) => {
    const baselineStart = shiftIsoDate(d, -60);
    const baseHrv: number[] = [];
    const baseRhr: number[] = [];
    for (const [bd, val] of dailyHrv.entries()) {
      if (bd >= baselineStart && bd < d) baseHrv.push(val);
    }
    for (const [bd, val] of dailyRhr.entries()) {
      if (bd >= baselineStart && bd < d) baseRhr.push(val);
    }

    const prevDate = shiftIsoDate(d, -1);
    const prevBaseSleep = calculateSleepAnalysis(
      sleepByDate.get(prevDate) ?? [],
      profile.baseSleepNeedMin,
    );

    const sess = sleepByDate.get(d) ?? [];
    const hr = hrByDate.get(d) ?? [];
    const hrvMs = dailyHrv.get(d) ?? null;
    const restingHrBpm = dailyRhr.get(d) ?? null;
    const sleep = calculateSleepAnalysis(
      sess,
      profile.baseSleepNeedMin,
      prevBaseSleep.hasOvernight ? prevBaseSleep.debtMin : 0,
      prevStrain.strainPct,
    );
    const strain = calculateDailyStrain(hr, {
      age: profile.age,
      sex: profile.sex,
      customMaxHr: profile.customMaxHr,
      restingHr: restingHrBpm,
    });
    const overnightSpo2 = overnightSpo2ByDate.get(d) ?? [];
    const spo2Avg =
      overnightSpo2.length > 0
        ? averageSpo2(overnightSpo2)
        : averageSpo2(spo2ByDate.get(d) ?? []);
    const recovery = calculateRecovery({
      hrvMs,
      restingHrBpm,
      sleepScore: sleep.score,
      spo2Avg,
      baselineHrvValues: baseHrv,
      baselineRhrValues: baseRhr,
    });

    prevStrain = strain;

    return {
      date: d,
      recoveryScore: recovery.score,
      recoveryZone: recovery.zone,
      strainPct: strain.strainPct,
      strainIndex: strain.strainIndex,
      rawTrimp: strain.rawTrimp,
      aerobicMin:
        strain.zones.zone2 + strain.zones.zone3 + strain.zones.zone4 + strain.zones.zone5,
      sleepScore: sleep.score,
      sleepDurationMin: sleep.durationMin,
      hrvMs,
      restingHrBpm,
      steps: stepsMap.get(d) ?? 0,
      activeCalories: resolveActiveCalories(
        hr,
        profile,
        restingHrBpm,
        Math.max(caloriesMap.get(d) ?? 0, workoutCalsByDate.get(d) ?? 0),
        calibratedVo2,
      ).kcal,
    };
  });

  // Compute 28-day Training Load Balance ending at endDate
  const pointMap = new Map(points.map((p) => [p.date, p]));
  const loadEntries: DailyLoadEntry[] = buildDateList(endDate, 28).map((d) => {
    const hr = hrByDate.get(d) ?? [];
    const existing = pointMap.get(d);
    if (existing) {
      return {
        date: d,
        rawTrimp: existing.rawTrimp,
        strainPct: existing.strainPct,
        aerobicMin: existing.aerobicMin,
        hasHrData: hr.length > 0,
        isPartialDay: isPartialDayForHr(d, todayInTz, hr, nowHourInTz),
      };
    }
    if (hr.length === 0) {
      return { date: d, rawTrimp: 0, strainPct: 0, aerobicMin: 0, hasHrData: false };
    }
    const rhr = dailyRhr.get(d) ?? resolveRestingHr(d, rhrMap, sleepByDate.get(d) ?? [], hr);
    const s = calculateDailyStrain(hr, {
      age: profile.age,
      sex: profile.sex,
      customMaxHr: profile.customMaxHr,
      restingHr: rhr,
    });
    return {
      date: d,
      rawTrimp: s.rawTrimp,
      strainPct: s.strainPct,
      aerobicMin: s.zones.zone2 + s.zones.zone3 + s.zones.zone4 + s.zones.zone5,
      hasHrData: true,
      isPartialDay: isPartialDayForHr(d, todayInTz, hr, nowHourInTz),
    };
  });
  const trainingLoad = calculateTrainingLoad(loadEntries);

  const hrvList = points.map((p) => p.hrvMs).filter((v): v is number => v != null);
  const rhrList = points.map((p) => p.restingHrBpm).filter((v): v is number => v != null);
  const meanOf = (arr: number[]) =>
    arr.length > 0 ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : null;
  const stdOf = (arr: number[], m: number | null) => {
    if (arr.length < 2 || m == null) return null;
    const v = arr.reduce((a, x) => a + (x - m) ** 2, 0) / (arr.length - 1);
    return Math.round(Math.sqrt(v) * 10) / 10;
  };

  const hrvBaselineMean = meanOf(hrvList);
  const rhrBaselineMean = meanOf(rhrList);

  const calVals = points.map((p) => p.activeCalories).filter((v) => v > 0);
  const avgActiveCalories =
    calVals.length > 0 ? Math.round(calVals.reduce((a, b) => a + b, 0) / calVals.length) : null;
  const bmrCalories = calculateBmrKcal(profile);

  return {
    days: clampedDays,
    hrvBaselineMean,
    hrvBaselineStd: stdOf(hrvList, hrvBaselineMean),
    rhrBaselineMean,
    rhrBaselineStd: stdOf(rhrList, rhrBaselineMean),
    trainingLoad,
    cardioFitness,
    avgActiveCalories,
    bmrCalories,
    workouts: enrichedRangeWorkouts,
    points,
  };
}

export function buildDailyOverview(
  db: PulseDataReader,
  targetDate: string,
  timeZone: string,
  userId = DEFAULT_USER_ID,
): DailyOverview {
  const nowSec = Math.floor(Date.now() / 1000);
  const todayInTz = formatDateInTz(nowSec, timeZone);
  const nowHourInTz = getLocalHourInTz(nowSec, timeZone);
  const effectiveDate = targetDate || todayInTz;
  const profile = db.getUserProfile(userId);

  const baselineStart = shiftIsoDate(effectiveDate, -60);
  const loadStart = shiftIsoDate(effectiveDate, -27);

  const sleepRows = db.getSleepSessionsByDateRange(baselineStart, effectiveDate, userId);
  const rhrMap = db.getRestingHrRange(baselineStart, effectiveDate, userId);
  const hrByDate = db.getHeartRateByDateRange(loadStart, effectiveDate, userId);
  const spo2Map = db.getSpO2ByDateRange(effectiveDate, effectiveDate, userId);
  const stepsMap = db.getStepsByDateRange(effectiveDate, effectiveDate, userId);
  const caloriesMap = db.getCaloriesByDateRange(effectiveDate, effectiveDate, userId);
  const allRecentWorkouts = db.getWorkoutsByDateRange(baselineStart, effectiveDate, userId);

  const sleepByDateForFetch = groupSleepRowsByDate(sleepRows);
  const missingRhrSpans = findMissingRhrDateSpans(
    buildDateList(shiftIsoDate(effectiveDate, -1), 60),
    loadStart,
    rhrMap,
    sleepByDateForFetch,
  );
  for (const [spanStart, spanEnd] of missingRhrSpans) {
    const extraHr = db.getHeartRateByDateRange(spanStart, spanEnd, userId);
    for (const [d, samples] of extraHr.entries()) {
      if (!hrByDate.has(d)) hrByDate.set(d, samples);
    }
  }

  const primaryOvernightEp = getPrimaryOvernightEpisode(
    sleepByDateForFetch.get(effectiveDate) ?? [],
  );
  const overnightWindow = primaryOvernightEp ? getEpisodeWindow(primaryOvernightEp) : null;
  const overnightSpo2Vals = overnightWindow
    ? db.getSpO2SamplesByTimestampRange(overnightWindow.startTime, overnightWindow.endTime, userId)
    : [];

  const todayWorkouts = allRecentWorkouts
    .filter((w) => w.date === effectiveDate)
    .map((w) => {
      const windowVals = db.getSpO2SamplesByTimestampRange(
        w.startTime - 1800,
        w.endTime + 1800,
        userId,
      );
      return summarizeWorkoutSpO2(w, windowVals);
    });

  return computeDailyOverview({
    effectiveDate,
    todayInTz,
    nowHourInTz,
    profile,
    sleepRows,
    rhrMap,
    hrByDate,
    spo2Map,
    overnightSpo2Vals,
    stepsMap,
    caloriesMap,
    allRecentWorkouts,
    todayWorkouts,
  });
}

export async function buildDailyOverviewAsync(
  db: AsyncPulseDataReader,
  targetDate: string,
  timeZone: string,
  userId = DEFAULT_USER_ID,
): Promise<DailyOverview> {
  const nowSec = Math.floor(Date.now() / 1000);
  const todayInTz = formatDateInTz(nowSec, timeZone);
  const nowHourInTz = getLocalHourInTz(nowSec, timeZone);
  const effectiveDate = targetDate || todayInTz;
  const baselineStart = shiftIsoDate(effectiveDate, -60);
  const loadStart = shiftIsoDate(effectiveDate, -27);

  const [
    profile,
    sleepRows,
    rhrMap,
    hrByDate,
    spo2Map,
    stepsMap,
    caloriesMap,
    allRecentWorkouts,
  ] = await Promise.all([
    db.getUserProfile(userId),
    db.getSleepSessionsByDateRange(baselineStart, effectiveDate, userId),
    db.getRestingHrRange(baselineStart, effectiveDate, userId),
    db.getHeartRateByDateRange(loadStart, effectiveDate, userId),
    db.getSpO2ByDateRange(effectiveDate, effectiveDate, userId),
    db.getStepsByDateRange(effectiveDate, effectiveDate, userId),
    db.getCaloriesByDateRange(effectiveDate, effectiveDate, userId),
    db.getWorkoutsByDateRange(baselineStart, effectiveDate, userId),
  ]);

  const sleepByDateForFetch = groupSleepRowsByDate(sleepRows);
  const missingRhrSpans = findMissingRhrDateSpans(
    buildDateList(shiftIsoDate(effectiveDate, -1), 60),
    loadStart,
    rhrMap,
    sleepByDateForFetch,
  );
  const extraHrMaps = await Promise.all(
    missingRhrSpans.map(([spanStart, spanEnd]) =>
      db.getHeartRateByDateRange(spanStart, spanEnd, userId),
    ),
  );
  for (const extraHr of extraHrMaps) {
    for (const [d, samples] of extraHr.entries()) {
      if (!hrByDate.has(d)) hrByDate.set(d, samples);
    }
  }

  const primaryOvernightEp = getPrimaryOvernightEpisode(
    sleepByDateForFetch.get(effectiveDate) ?? [],
  );
  const overnightWindow = primaryOvernightEp ? getEpisodeWindow(primaryOvernightEp) : null;
  const rawTodayWorkouts = allRecentWorkouts.filter((w) => w.date === effectiveDate);
  const [overnightSpo2Vals, todayWorkouts] = await Promise.all([
    overnightWindow
      ? db.getSpO2SamplesByTimestampRange(overnightWindow.startTime, overnightWindow.endTime, userId)
      : Promise.resolve([]),
    Promise.all(
      rawTodayWorkouts.map(async (w) => {
        const windowVals = await db.getSpO2SamplesByTimestampRange(
          w.startTime - 1800,
          w.endTime + 1800,
          userId,
        );
        return summarizeWorkoutSpO2(w, windowVals);
      }),
    ),
  ]);

  return computeDailyOverview({
    effectiveDate,
    todayInTz,
    nowHourInTz,
    profile,
    sleepRows,
    rhrMap,
    hrByDate,
    spo2Map,
    overnightSpo2Vals,
    stepsMap,
    caloriesMap,
    allRecentWorkouts,
    todayWorkouts,
  });
}

export function buildTrends(
  db: PulseDataReader,
  days: number,
  endDate: string,
  userId = DEFAULT_USER_ID,
  timeZone = 'Asia/Taipei',
): TrendsResponse {
  const clampedDays = Math.min(90, Math.max(7, Math.round(days)));
  const profile = db.getUserProfile(userId);
  const dates = buildDateList(endDate, clampedDays);
  const fetchStart = shiftIsoDate(dates[0], -60);
  const loadStart = shiftIsoDate(endDate, -27);
  const prevStart = shiftIsoDate(dates[0], -1);
  const hrFetchStart = loadStart < prevStart ? loadStart : prevStart;
  const nowSec = Math.floor(Date.now() / 1000);
  const todayInTz = formatDateInTz(nowSec, timeZone);
  const nowHourInTz = getLocalHourInTz(nowSec, timeZone);

  const sleepRows = db.getSleepSessionsByDateRange(fetchStart, endDate, userId);
  const rhrMap = db.getRestingHrRange(fetchStart, endDate, userId);
  const hrByDate = db.getHeartRateByDateRange(hrFetchStart, endDate, userId);
  const stepsMap = db.getStepsByDateRange(dates[0], endDate, userId);
  const caloriesMap = db.getCaloriesByDateRange(dates[0], endDate, userId);

  const fitnessWindowStart = shiftIsoDate(endDate, -60);
  const workoutFetchStart = fitnessWindowStart < dates[0] ? fitnessWindowStart : dates[0];
  const allWorkouts = db.getWorkoutsByDateRange(workoutFetchStart, endDate, userId);
  const spo2ByDate = db.getSpO2ByDateRange(dates[0], endDate, userId);

  const sleepByDateForFetch = groupSleepRowsByDate(sleepRows);
  const missingRhrSpans = findMissingRhrDateSpans(
    buildDateList(endDate, clampedDays + 60),
    hrFetchStart,
    rhrMap,
    sleepByDateForFetch,
  );
  for (const [spanStart, spanEnd] of missingRhrSpans) {
    const extraHr = db.getHeartRateByDateRange(spanStart, spanEnd, userId);
    for (const [d, samples] of extraHr.entries()) {
      if (!hrByDate.has(d)) hrByDate.set(d, samples);
    }
  }

  const overnightSpo2ByDate = new Map<string, number[]>();
  for (const d of dates) {
    const primaryEp = getPrimaryOvernightEpisode(sleepByDateForFetch.get(d) ?? []);
    if (primaryEp) {
      const win = getEpisodeWindow(primaryEp);
      overnightSpo2ByDate.set(
        d,
        db.getSpO2SamplesByTimestampRange(win.startTime, win.endTime, userId),
      );
    }
  }

  const rangeWorkouts = allWorkouts
    .filter((w) => w.date >= dates[0] && w.date <= endDate)
    .map((w) => {
      const windowVals = db.getSpO2SamplesByTimestampRange(
        w.startTime - 1800,
        w.endTime + 1800,
        userId,
      );
      return summarizeWorkoutSpO2(w, windowVals);
    });

  return computeTrends({
    clampedDays,
    endDate,
    todayInTz,
    nowHourInTz,
    dates,
    profile,
    sleepRows,
    rhrMap,
    hrByDate,
    spo2ByDate,
    overnightSpo2ByDate,
    stepsMap,
    caloriesMap,
    allWorkouts,
    rangeWorkouts,
  });
}

export async function buildTrendsAsync(
  db: AsyncPulseDataReader,
  days: number,
  endDate: string,
  userId = DEFAULT_USER_ID,
  timeZone = 'Asia/Taipei',
): Promise<TrendsResponse> {
  const clampedDays = Math.min(90, Math.max(7, Math.round(days)));
  const dates = buildDateList(endDate, clampedDays);
  const fetchStart = shiftIsoDate(dates[0], -60);
  const loadStart = shiftIsoDate(endDate, -27);
  const prevStart = shiftIsoDate(dates[0], -1);
  const hrFetchStart = loadStart < prevStart ? loadStart : prevStart;
  const nowSec = Math.floor(Date.now() / 1000);
  const todayInTz = formatDateInTz(nowSec, timeZone);
  const nowHourInTz = getLocalHourInTz(nowSec, timeZone);
  const fitnessWindowStart = shiftIsoDate(endDate, -60);
  const workoutFetchStart = fitnessWindowStart < dates[0] ? fitnessWindowStart : dates[0];

  const [
    profile,
    sleepRows,
    rhrMap,
    hrByDate,
    stepsMap,
    caloriesMap,
    allWorkouts,
    spo2ByDate,
  ] = await Promise.all([
    db.getUserProfile(userId),
    db.getSleepSessionsByDateRange(fetchStart, endDate, userId),
    db.getRestingHrRange(fetchStart, endDate, userId),
    db.getHeartRateByDateRange(hrFetchStart, endDate, userId),
    db.getStepsByDateRange(dates[0], endDate, userId),
    db.getCaloriesByDateRange(dates[0], endDate, userId),
    db.getWorkoutsByDateRange(workoutFetchStart, endDate, userId),
    db.getSpO2ByDateRange(dates[0], endDate, userId),
  ]);

  const sleepByDateForFetch = groupSleepRowsByDate(sleepRows);
  const missingRhrSpans = findMissingRhrDateSpans(
    buildDateList(endDate, clampedDays + 60),
    hrFetchStart,
    rhrMap,
    sleepByDateForFetch,
  );
  const extraHrMaps = await Promise.all(
    missingRhrSpans.map(([spanStart, spanEnd]) =>
      db.getHeartRateByDateRange(spanStart, spanEnd, userId),
    ),
  );
  for (const extraHr of extraHrMaps) {
    for (const [d, samples] of extraHr.entries()) {
      if (!hrByDate.has(d)) hrByDate.set(d, samples);
    }
  }

  const overnightSpo2Entries = await Promise.all(
    dates.map(async (d): Promise<[string, number[]] | null> => {
      const primaryEp = getPrimaryOvernightEpisode(sleepByDateForFetch.get(d) ?? []);
      if (!primaryEp) return null;
      const win = getEpisodeWindow(primaryEp);
      const vals = await db.getSpO2SamplesByTimestampRange(win.startTime, win.endTime, userId);
      return [d, vals];
    }),
  );
  const overnightSpo2ByDate = new Map<string, number[]>();
  for (const entry of overnightSpo2Entries) {
    if (entry) overnightSpo2ByDate.set(entry[0], entry[1]);
  }

  const rawRangeWorkouts = allWorkouts.filter((w) => w.date >= dates[0] && w.date <= endDate);
  const rangeWorkouts = await Promise.all(
    rawRangeWorkouts.map(async (w) => {
      const windowVals = await db.getSpO2SamplesByTimestampRange(
        w.startTime - 1800,
        w.endTime + 1800,
        userId,
      );
      return summarizeWorkoutSpO2(w, windowVals);
    }),
  );

  return computeTrends({
    clampedDays,
    endDate,
    todayInTz,
    nowHourInTz,
    dates,
    profile,
    sleepRows,
    rhrMap,
    hrByDate,
    spo2ByDate,
    overnightSpo2ByDate,
    stepsMap,
    caloriesMap,
    allWorkouts,
    rangeWorkouts,
  });
}
