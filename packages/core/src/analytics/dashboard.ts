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
import { calculateCardioFitness, CardioFitnessResult } from './fitness.js';
import { calculateRecovery, RecoveryResult } from './recovery.js';
import { calculateSleepAnalysis, SleepAnalysisResult } from './sleep.js';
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

function resolveRestingHr(
  date: string,
  explicitRhrMap: Map<string, number>,
  sessions: StoredSleepRow[],
  hrSamples: HeartRateSample[],
): number | null {
  const explicit = explicitRhrMap.get(date);
  if (explicit != null) return explicit;
  // Only fall back to sleep average HR from an actual overnight sleep (>= 3h), never short naps
  const overnightAvgHr = sessions.find((s) => s.durationMin >= 180 && s.avgHr != null)?.avgHr;
  if (overnightAvgHr != null) return overnightAvgHr;
  // Require ~6h+ of HR samples before inferring 10th-percentile resting HR so partial awake days
  // (e.g. just after midnight before sleeping) don't fabricate an elevated RHR.
  if (hrSamples.length >= 360) {
    const sortedBpms = hrSamples.map((s) => s.bpm).sort((a, b) => a - b);
    const p10 = sortedBpms[Math.floor(sortedBpms.length * 0.1)];
    return p10 ?? null;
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
): { kcal: number; source: CaloriesSource } {
  const est = calculateHrEnergy(hr, profile, restingHr);
  if (est && est.coverageMinutes >= 30 && est.activeKcal >= deviceKcal) {
    return { kcal: est.activeKcal, source: 'heart_rate' };
  }
  if (deviceKcal > 0) return { kcal: Math.round(deviceKcal), source: 'device' };
  return { kcal: est?.activeKcal ?? 0, source: est ? 'heart_rate' : 'none' };
}

function summarizeWorkoutSpO2(
  w: StoredWorkoutRow,
  windowVals: number[],
  spo2ByDate: Map<string, number[]>,
): WorkoutSummary {
  const vals = windowVals.length > 0 ? windowVals : (spo2ByDate.get(w.date) ?? []);
  if (vals.length === 0) {
    return { ...w, spo2Avg: null, spo2Min: null, spo2Max: null };
  }
  const spo2Avg = Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10;
  const spo2Min = Math.min(...vals);
  const spo2Max = Math.max(...vals);
  return { ...w, spo2Avg, spo2Min, spo2Max };
}

interface DailySnapshot {
  effectiveDate: string;
  todayInTz: string;
  profile: UserProfileSettings;
  sleepRows: StoredSleepRow[];
  rhrMap: Map<string, number>;
  hrByDate: Map<string, HeartRateSample[]>;
  spo2Map: Map<string, number[]>;
  stepsMap: Map<string, number>;
  caloriesMap: Map<string, number>;
  allRecentWorkouts: StoredWorkoutRow[];
  todayWorkouts: WorkoutSummary[];
}

function computeDailyOverview(snapshot: DailySnapshot): DailyOverview {
  const {
    effectiveDate,
    todayInTz,
    profile,
    sleepRows,
    rhrMap,
    hrByDate,
    spo2Map,
    stepsMap,
    caloriesMap,
    allRecentWorkouts,
    todayWorkouts,
  } = snapshot;
  const yesterday = shiftIsoDate(effectiveDate, -1);

  const sleepByDate = new Map<string, StoredSleepRow[]>();
  for (const row of sleepRows) {
    let arr = sleepByDate.get(row.date);
    if (!arr) {
      arr = [];
      sleepByDate.set(row.date, arr);
    }
    arr.push(row);
  }

  // Baseline windows (exclude targetDate itself so today is compared against prior history)
  const baselineHrvValues: number[] = [];
  const baselineRhrValues: number[] = [];
  for (const [date, sessions] of sleepByDate.entries()) {
    if (date >= effectiveDate) continue;
    const hrv = extractHrvForDay(sessions).avg;
    if (hrv != null) baselineHrvValues.push(hrv);
    const rhr = resolveRestingHr(date, rhrMap, sessions, []);
    if (rhr != null) baselineRhrValues.push(rhr);
  }
  for (const [date, bpm] of rhrMap.entries()) {
    if (date >= effectiveDate) continue;
    if (!sleepByDate.has(date)) baselineRhrValues.push(bpm);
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

  // Today metrics (only carry over sleep debt if yesterday had an actual overnight sleep >= 3h)
  const todaySessions = sleepByDate.get(effectiveDate) ?? [];
  const todayHr = hrByDate.get(effectiveDate) ?? [];
  const todayHrv = extractHrvForDay(todaySessions);
  const todayRhr = resolveRestingHr(effectiveDate, rhrMap, todaySessions, todayHr);
  const todaySleep = calculateSleepAnalysis(
    todaySessions,
    profile.baseSleepNeedMin,
    ySleep.durationMin >= 180 ? ySleep.debtMin : 0,
    yStrain.strainPct,
  );

  const todaySpo2Vals = spo2Map.get(effectiveDate) ?? [];
  const spo2Avg =
    todaySpo2Vals.length > 0
      ? Math.round((todaySpo2Vals.reduce((a, b) => a + b, 0) / todaySpo2Vals.length) * 10) / 10
      : null;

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
    spo2Avg,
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
        isPartialDay: d === todayInTz && todayHr.length < 960,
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
      isPartialDay: d === todayInTz && dayHr.length < 960,
    };
  });
  const trainingLoad = calculateTrainingLoad(loadEntries);
  const targetStrain = calculateTargetStrain({
    recoveryScore: todayRecovery.score,
    recoveryZone: todayRecovery.zone,
    currentStrainPct: todayStrain.strainPct,
    trainingLoad,
  });

  const primarySleep = [...todaySessions].sort((a, b) => b.durationMin - a.durationMin)[0] ?? null;

  const cardioFitness = calculateCardioFitness({
    age: profile.age,
    sex: profile.sex,
    customMaxHr: profile.customMaxHr,
    restingHrBaseline: todayRecovery.rhrBaseline?.mean ?? todayRhr,
    workouts: allRecentWorkouts,
  });

  const workoutKcalFallback = todayWorkouts.reduce((sum, w) => sum + (w.calories ?? 0), 0);
  const { kcal: activeCalories, source: caloriesSource } = resolveActiveCalories(
    todayHr,
    profile,
    todayRhr,
    caloriesMap.get(effectiveDate) || workoutKcalFallback,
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
    workouts: todayWorkouts,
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
    sleepStages: primarySleep?.stages ?? [],
    sleepWindow: primarySleep
      ? { startTime: primarySleep.startTime, endTime: primarySleep.endTime }
      : null,
    heartRateSeries: downsampleHr(todayHr),
  };
}

interface TrendsSnapshot {
  clampedDays: number;
  endDate: string;
  todayInTz: string;
  dates: string[];
  profile: UserProfileSettings;
  sleepRows: StoredSleepRow[];
  rhrMap: Map<string, number>;
  hrByDate: Map<string, HeartRateSample[]>;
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
    dates,
    profile,
    sleepRows,
    rhrMap,
    hrByDate,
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

  const sleepByDate = new Map<string, StoredSleepRow[]>();
  for (const row of sleepRows) {
    let arr = sleepByDate.get(row.date);
    if (!arr) {
      arr = [];
      sleepByDate.set(row.date, arr);
    }
    arr.push(row);
  }

  const allDatesInFetch = buildDateList(endDate, clampedDays + 30);
  const dailyHrv = new Map<string, number>();
  const dailyRhr = new Map<string, number>();
  for (const d of allDatesInFetch) {
    const sess = sleepByDate.get(d) ?? [];
    const hrv = extractHrvForDay(sess).avg;
    if (hrv != null) dailyHrv.set(d, hrv);
    const rhr = resolveRestingHr(d, rhrMap, sess, hrByDate.get(d) ?? []);
    if (rhr != null) dailyRhr.set(d, rhr);
  }

  // Track previous day's strain & sleep debt so Trends matches Today's dynamic Sleep Need
  const prev0 = shiftIsoDate(dates[0], -1);
  const prev0Sess = sleepByDate.get(prev0) ?? [];
  const prev0Hr = hrByDate.get(prev0) ?? [];
  const prev0Rhr = dailyRhr.get(prev0) ?? resolveRestingHr(prev0, rhrMap, prev0Sess, prev0Hr);
  let prevSleep = calculateSleepAnalysis(prev0Sess, profile.baseSleepNeedMin);
  let prevStrain = calculateDailyStrain(prev0Hr, {
    age: profile.age,
    sex: profile.sex,
    customMaxHr: profile.customMaxHr,
    restingHr: prev0Rhr,
  });

  const points: TrendPoint[] = dates.map((d) => {
    const baselineStart = shiftIsoDate(d, -45);
    const baseHrv: number[] = [];
    const baseRhr: number[] = [];
    for (const [bd, val] of dailyHrv.entries()) {
      if (bd >= baselineStart && bd < d) baseHrv.push(val);
    }
    for (const [bd, val] of dailyRhr.entries()) {
      if (bd >= baselineStart && bd < d) baseRhr.push(val);
    }

    const sess = sleepByDate.get(d) ?? [];
    const hr = hrByDate.get(d) ?? [];
    const hrvMs = dailyHrv.get(d) ?? null;
    const restingHrBpm = dailyRhr.get(d) ?? null;
    const sleep = calculateSleepAnalysis(
      sess,
      profile.baseSleepNeedMin,
      prevSleep.durationMin >= 180 ? prevSleep.debtMin : 0,
      prevStrain.strainPct,
    );
    const strain = calculateDailyStrain(hr, {
      age: profile.age,
      sex: profile.sex,
      customMaxHr: profile.customMaxHr,
      restingHr: restingHrBpm,
    });
    const recovery = calculateRecovery({
      hrvMs,
      restingHrBpm,
      sleepScore: sleep.score,
      baselineHrvValues: baseHrv,
      baselineRhrValues: baseRhr,
    });

    prevSleep = sleep;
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
        caloriesMap.get(d) || workoutCalsByDate.get(d) || 0,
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
        isPartialDay: d === todayInTz && hr.length < 960,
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
      isPartialDay: d === todayInTz && hr.length < 960,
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

  const fitnessWindowStart = shiftIsoDate(endDate, -60);
  const cardioFitness = calculateCardioFitness({
    age: profile.age,
    sex: profile.sex,
    customMaxHr: profile.customMaxHr,
    restingHrBaseline: rhrBaselineMean,
    workouts: allWorkouts.filter((w) => w.date >= fitnessWindowStart),
  });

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
    workouts: rangeWorkouts,
    points,
  };
}

export function buildDailyOverview(
  db: PulseDataReader,
  targetDate: string,
  timeZone: string,
  userId = DEFAULT_USER_ID,
): DailyOverview {
  const todayInTz = formatDateInTz(Math.floor(Date.now() / 1000), timeZone);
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

  const todayWorkouts = allRecentWorkouts
    .filter((w) => w.date === effectiveDate)
    .map((w) => {
      const windowVals = db.getSpO2SamplesByTimestampRange(
        w.startTime - 1800,
        w.endTime + 1800,
        userId,
      );
      return summarizeWorkoutSpO2(w, windowVals, spo2Map);
    });

  return computeDailyOverview({
    effectiveDate,
    todayInTz,
    profile,
    sleepRows,
    rhrMap,
    hrByDate,
    spo2Map,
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
  const todayInTz = formatDateInTz(Math.floor(Date.now() / 1000), timeZone);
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

  const rawTodayWorkouts = allRecentWorkouts.filter((w) => w.date === effectiveDate);
  const todayWorkouts = await Promise.all(
    rawTodayWorkouts.map(async (w) => {
      const windowVals = await db.getSpO2SamplesByTimestampRange(
        w.startTime - 1800,
        w.endTime + 1800,
        userId,
      );
      return summarizeWorkoutSpO2(w, windowVals, spo2Map);
    }),
  );

  return computeDailyOverview({
    effectiveDate,
    todayInTz,
    profile,
    sleepRows,
    rhrMap,
    hrByDate,
    spo2Map,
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
  const fetchStart = shiftIsoDate(dates[0], -30);
  const loadStart = shiftIsoDate(endDate, -27);
  const prevStart = shiftIsoDate(dates[0], -1);
  const hrFetchStart = loadStart < prevStart ? loadStart : prevStart;
  const todayInTz = formatDateInTz(Math.floor(Date.now() / 1000), timeZone);

  const sleepRows = db.getSleepSessionsByDateRange(fetchStart, endDate, userId);
  const rhrMap = db.getRestingHrRange(fetchStart, endDate, userId);
  const hrByDate = db.getHeartRateByDateRange(hrFetchStart, endDate, userId);
  const stepsMap = db.getStepsByDateRange(dates[0], endDate, userId);
  const caloriesMap = db.getCaloriesByDateRange(dates[0], endDate, userId);

  const fitnessWindowStart = shiftIsoDate(endDate, -60);
  const workoutFetchStart = fitnessWindowStart < dates[0] ? fitnessWindowStart : dates[0];
  const allWorkouts = db.getWorkoutsByDateRange(workoutFetchStart, endDate, userId);
  const spo2ByDate = db.getSpO2ByDateRange(dates[0], endDate, userId);
  const rangeWorkouts = allWorkouts
    .filter((w) => w.date >= dates[0] && w.date <= endDate)
    .map((w) => {
      const windowVals = db.getSpO2SamplesByTimestampRange(
        w.startTime - 1800,
        w.endTime + 1800,
        userId,
      );
      return summarizeWorkoutSpO2(w, windowVals, spo2ByDate);
    });

  return computeTrends({
    clampedDays,
    endDate,
    todayInTz,
    dates,
    profile,
    sleepRows,
    rhrMap,
    hrByDate,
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
  const fetchStart = shiftIsoDate(dates[0], -30);
  const loadStart = shiftIsoDate(endDate, -27);
  const prevStart = shiftIsoDate(dates[0], -1);
  const hrFetchStart = loadStart < prevStart ? loadStart : prevStart;
  const todayInTz = formatDateInTz(Math.floor(Date.now() / 1000), timeZone);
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

  const rawRangeWorkouts = allWorkouts.filter((w) => w.date >= dates[0] && w.date <= endDate);
  const rangeWorkouts = await Promise.all(
    rawRangeWorkouts.map(async (w) => {
      const windowVals = await db.getSpO2SamplesByTimestampRange(
        w.startTime - 1800,
        w.endTime + 1800,
        userId,
      );
      return summarizeWorkoutSpO2(w, windowVals, spo2ByDate);
    }),
  );

  return computeTrends({
    clampedDays,
    endDate,
    todayInTz,
    dates,
    profile,
    sleepRows,
    rhrMap,
    hrByDate,
    stepsMap,
    caloriesMap,
    allWorkouts,
    rangeWorkouts,
  });
}
