import { formatDateInTz } from '../miclient/parsers.js';
import { HeartRateSample, SleepStage } from '../miclient/types.js';
import { DEFAULT_USER_ID, PulseDatabase, StoredSleepRow } from '../storage/db.js';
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

export interface DailyOverview {
  date: string;
  recovery: RecoveryResult;
  strain: StrainResult;
  sleep: SleepAnalysisResult;
  targetStrain: TargetStrainGuidance;
  trainingLoad: TrainingLoadSummary;
  hrvMs: number | null;
  hrvRange: { min: number; max: number } | null;
  restingHrBpm: number | null;
  spo2Avg: number | null;
  steps: number;
  sleepStages: SleepStage[];
  sleepWindow: { startTime: number; endTime: number } | null;
  heartRateSeries: Array<{ ts: number; bpm: number }>;
}

export interface TrendPoint {
  date: string;
  recoveryScore: number | null;
  recoveryZone: RecoveryResult['zone'];
  strainPct: number;
  strainWhoop: number;
  rawTrimp: number;
  aerobicMin: number;
  sleepScore: number | null;
  sleepDurationMin: number;
  hrvMs: number | null;
  restingHrBpm: number | null;
  steps: number;
}

export interface TrendsResponse {
  days: number;
  hrvBaselineMean: number | null;
  hrvBaselineStd: number | null;
  rhrBaselineMean: number | null;
  rhrBaselineStd: number | null;
  trainingLoad: TrainingLoadSummary;
  points: TrendPoint[];
}

function shiftDate(isoDate: string, deltaDays: number): string {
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
    dates.push(shiftDate(endDate, -i));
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
  const sleepAvgHr = sessions.find((s) => s.avgHr != null)?.avgHr;
  if (sleepAvgHr != null) return sleepAvgHr;
  if (hrSamples.length >= 20) {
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

export function buildDailyOverview(
  db: PulseDatabase,
  targetDate: string,
  timeZone: string,
  userId = DEFAULT_USER_ID,
): DailyOverview {
  const effectiveDate = targetDate || formatDateInTz(Math.floor(Date.now() / 1000), timeZone);
  const profile = db.getUserProfile(userId);

  const baselineStart = shiftDate(effectiveDate, -60);
  const loadStart = shiftDate(effectiveDate, -27);
  const yesterday = shiftDate(effectiveDate, -1);

  const sleepRows = db.getSleepSessionsByDateRange(baselineStart, effectiveDate, userId);
  const rhrMap = db.getRestingHrRange(baselineStart, effectiveDate, userId);
  const hrByDate = db.getHeartRateByDateRange(loadStart, effectiveDate, userId);
  const spo2Map = db.getSpO2ByDateRange(effectiveDate, effectiveDate, userId);
  const stepsMap = db.getStepsByDateRange(effectiveDate, effectiveDate, userId);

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

  // Today metrics
  const todaySessions = sleepByDate.get(effectiveDate) ?? [];
  const todayHr = hrByDate.get(effectiveDate) ?? [];
  const todayHrv = extractHrvForDay(todaySessions);
  const todayRhr = resolveRestingHr(effectiveDate, rhrMap, todaySessions, todayHr);
  const todaySleep = calculateSleepAnalysis(
    todaySessions,
    profile.baseSleepNeedMin,
    ySleep.durationMin > 0 ? ySleep.debtMin : 0,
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
        aerobicMin: todayStrain.zones.zone2 + todayStrain.zones.zone3,
        hasHrData: todayHr.length > 0,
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
      aerobicMin: dayStrain.zones.zone2 + dayStrain.zones.zone3,
      hasHrData: true,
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

  return {
    date: effectiveDate,
    recovery: todayRecovery,
    strain: todayStrain,
    sleep: todaySleep,
    targetStrain,
    trainingLoad,
    hrvMs: todayHrv.avg,
    hrvRange: todayHrv.range,
    restingHrBpm: todayRhr,
    spo2Avg,
    steps: stepsMap.get(effectiveDate) ?? 0,
    sleepStages: primarySleep?.stages ?? [],
    sleepWindow: primarySleep
      ? { startTime: primarySleep.startTime, endTime: primarySleep.endTime }
      : null,
    heartRateSeries: downsampleHr(todayHr),
  };
}

export function buildTrends(
  db: PulseDatabase,
  days: number,
  endDate: string,
  userId = DEFAULT_USER_ID,
): TrendsResponse {
  const clampedDays = Math.min(90, Math.max(7, Math.round(days)));
  const profile = db.getUserProfile(userId);
  const dates = buildDateList(endDate, clampedDays);
  const fetchStart = shiftDate(dates[0], -30);
  const loadStart = shiftDate(endDate, -27);
  const hrFetchStart = loadStart < dates[0] ? loadStart : dates[0];

  const sleepRows = db.getSleepSessionsByDateRange(fetchStart, endDate, userId);
  const rhrMap = db.getRestingHrRange(fetchStart, endDate, userId);
  const hrByDate = db.getHeartRateByDateRange(hrFetchStart, endDate, userId);
  const stepsMap = db.getStepsByDateRange(dates[0], endDate, userId);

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

  const points: TrendPoint[] = dates.map((d) => {
    const baselineStart = shiftDate(d, -45);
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
    const sleep = calculateSleepAnalysis(sess, profile.baseSleepNeedMin);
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

    return {
      date: d,
      recoveryScore: recovery.score,
      recoveryZone: recovery.zone,
      strainPct: strain.strainPct,
      strainWhoop: strain.strainWhoop,
      rawTrimp: strain.rawTrimp,
      aerobicMin: strain.zones.zone2 + strain.zones.zone3,
      sleepScore: sleep.score,
      sleepDurationMin: sleep.durationMin,
      hrvMs,
      restingHrBpm,
      steps: stepsMap.get(d) ?? 0,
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
      aerobicMin: s.zones.zone2 + s.zones.zone3,
      hasHrData: true,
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

  return {
    days: clampedDays,
    hrvBaselineMean,
    hrvBaselineStd: stdOf(hrvList, hrvBaselineMean),
    rhrBaselineMean,
    rhrBaselineStd: stdOf(rhrList, rhrBaselineMean),
    trainingLoad,
    points,
  };
}
