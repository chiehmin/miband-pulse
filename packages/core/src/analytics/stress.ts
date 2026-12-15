import type { HeartRateSample, StressSample } from '../domain/types.js';
import type { StressSourcePreference } from '../storage/types.js';
import { SleepInterval } from './energy.js';
import { estimateMaxHr } from './strain.js';

export type StressLevel = 'relaxed' | 'normal' | 'moderate' | 'high';
export type StressBalanceStatus = 'restorative' | 'balanced' | 'strained';
export type StressSource = 'autonomic' | 'device' | 'none';

export interface StressZonesPct {
  /** 1–29: Relaxed / restorative state */
  relaxed: number;
  /** 30–59: Normal / mild everyday load */
  normal: number;
  /** 60–79: Moderate mental/physiological stress */
  moderate: number;
  /** 80–100: High stress */
  high: number;
}

export interface StressZonesMin {
  relaxed: number;
  normal: number;
  moderate: number;
  high: number;
}

export interface StressAnalysisResult {
  avg: number | null;
  max: number | null;
  min: number | null;
  latest: number | null;
  level: StressLevel | null;
  sampleCount: number;
  /** Combined minutes spent in moderate + high stress (>= 60). */
  highStressMin: number;
  /** Total minutes spent in relaxed (< 30) state. */
  relaxedMin: number;
  zonesPct: StressZonesPct;
  zonesMin: StressZonesMin;
  /** 0–100 autonomic calm/balance index (higher = calmer daytime profile). */
  balanceScore: number | null;
  balanceStatus: StressBalanceStatus | null;
  /** Active signal engine that produced this summary (`autonomic`, `device`, or `none`). */
  source?: StressSource;
}

export interface StressHrvCorrelation {
  pairedDays: number;
  highStressDays: number;
  calmDays: number;
  /** Threshold separating higher-stress days from calmer days (1–100). */
  thresholdStress: number;
  /** Average next-morning overnight HRV (ms) following higher-stress days. */
  highStressNextHrvAvg: number;
  /** Average next-morning overnight HRV (ms) following calmer days. */
  calmNextHrvAvg: number;
  /** Signed percentage difference: (highStressNextHrv - calmNextHrv) / calmNextHrv * 100. */
  hrvDiffPct: number;
}

export interface AutonomicStressInput {
  hrSamples: HeartRateSample[];
  /** Personal resting HR anchor (prefer 60-day baseline mean, fallback to day RHR). */
  baselineRhrBpm: number | null;
  age: number;
  customMaxHr?: number | null;
  /** Sleep intervals (preferably full sleep envelopes) excluded from daytime stress. */
  sleepIntervals?: SleepInterval[];
  /** Logged workouts spanning yesterday & today (for cross-midnight EPOC buffer). */
  workouts?: Array<{ startTime: number; endTime: number }>;
  /** Local-hour step rollups (`{ ts, steps }` where `ts` is the local-hour start in epoch sec). */
  hourlySteps?: Array<{ ts: number; steps: number }>;
}

export interface DerivedAutonomicStressResult {
  samples: StressSample[];
  binMinutes: number;
}

export interface CalculateDailyStressOptions {
  source?: StressSource;
  /** Fixed bin width in minutes (used for autonomic 15/30/60-min bins so duration totals stay exact). */
  nominalStepMin?: number;
}

export interface ResolveDailyStressInput {
  preference?: StressSourcePreference;
  deviceSamples: StressSample[];
  /** Stage-level sleep intervals used for native device stress filtering. */
  sleepIntervals?: SleepInterval[];
  /** Full sleep envelopes used for autonomic HR exclusion (prevents 3 AM wake-stage leaks). */
  sleepEnvelopes?: SleepInterval[];
  hrSamples: HeartRateSample[];
  baselineRhrBpm: number | null;
  age: number;
  customMaxHr?: number | null;
  workouts?: Array<{ startTime: number; endTime: number }>;
  hourlySteps?: Array<{ ts: number; steps: number }>;
  maxSeriesPoints?: number;
}

const MAX_CONTIGUOUS_GAP_MIN = 30;
const MAX_SAMPLE_CREDIT_MIN = 15;
const DEFAULT_SAMPLE_MIN = 5;

const WORKOUT_PRE_BUFFER_SEC = 120;
const WORKOUT_EPOC_BUFFER_SEC = 45 * 60;
const UNLOGGED_EXERCISE_STEPS_PER_HR = 3000;
const UNLOGGED_AEROBIC_HRR_FRAC = 0.5;
const UNLOGGED_VIGOROUS_HRR_FRAC = 0.6;
const UNLOGGED_VIGOROUS_COOLDOWN_SEC = 15 * 60;

export function classifyStressLevel(score: number): StressLevel {
  if (score < 30) return 'relaxed';
  if (score < 60) return 'normal';
  if (score < 80) return 'moderate';
  return 'high';
}

function mergeIntervals(intervals: SleepInterval[]): SleepInterval[] {
  const sorted = intervals
    .filter((iv) => Number.isFinite(iv.startTime) && Number.isFinite(iv.endTime) && iv.endTime > iv.startTime)
    .sort((a, b) => a.startTime - b.startTime);
  if (sorted.length <= 1) return sorted;
  const merged: SleepInterval[] = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const cur = sorted[i];
    if (cur.startTime <= prev.endTime) {
      if (cur.endTime > prev.endTime) prev.endTime = cur.endTime;
    } else {
      merged.push({ ...cur });
    }
  }
  return merged;
}

function isInsideAnyInterval(ts: number, mergedIntervals: SleepInterval[]): boolean {
  let lo = 0;
  let hi = mergedIntervals.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const iv = mergedIntervals[mid];
    if (ts < iv.startTime) {
      hi = mid - 1;
    } else if (ts > iv.endTime) {
      lo = mid + 1;
    } else {
      return true;
    }
  }
  return false;
}

function medianPositive(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function percentileSorted(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const pos = Math.max(0, Math.min(1, q)) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(sorted.length - 1, Math.ceil(pos));
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function lookupHourlySteps(
  sortedHourly: Array<{ ts: number; steps: number }>,
  ts: number,
): number {
  if (sortedHourly.length === 0) return 0;
  // Find rightmost bucket with h.ts <= ts; valid when ts < h.ts + 3600 (supports half-hour TZs).
  let lo = 0;
  let hi = sortedHourly.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (sortedHourly[mid].ts <= ts) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (idx >= 0 && ts < sortedHourly[idx].ts + 3600) {
    return sortedHourly[idx].steps;
  }
  return 0;
}

/**
 * Derives non-exercise daytime autonomic stress (1–100) from continuous heart rate,
 * personal resting HR baseline & HR reserve, hourly step lift compensation, and
 * sleep/workout (plus cross-midnight 45-min EPOC & unlogged aerobic) exclusion.
 *
 * Inspired by Whoop Stress Monitor: sustained non-exercise elevation in 25th-percentile
 * floor HR above a user's awake calm anchor reflects sympathetic cardiovascular arousal,
 * while p25 flooring and hourly step compensation prevent brief movements or everyday
 * walking from being misclassified as stress.
 */
export function deriveAutonomicStressSamples(
  input: AutonomicStressInput,
): DerivedAutonomicStressResult {
  const baseRhr = input.baselineRhrBpm;
  if (baseRhr == null || !Number.isFinite(baseRhr) || baseRhr < 30 || baseRhr > 120) {
    return { samples: [], binMinutes: 15 };
  }
  const maxHr = estimateMaxHr(input.age, input.customMaxHr);
  const hrr = maxHr - baseRhr;
  if (!Number.isFinite(hrr) || hrr < 40) {
    return { samples: [], binMinutes: 15 };
  }

  const validHr = input.hrSamples
    .filter(
      (s) =>
        Number.isFinite(s.timestamp) &&
        s.timestamp > 0 &&
        Number.isFinite(s.bpm) &&
        s.bpm >= 30 &&
        s.bpm <= 230,
    )
    .sort((a, b) => a.timestamp - b.timestamp);

  if (validHr.length < 3) {
    return { samples: [], binMinutes: 15 };
  }

  const rawExclusions: SleepInterval[] = [...(input.sleepIntervals ?? [])];
  for (const w of input.workouts ?? []) {
    if (Number.isFinite(w.startTime) && Number.isFinite(w.endTime) && w.endTime > w.startTime) {
      rawExclusions.push({
        startTime: w.startTime - WORKOUT_PRE_BUFFER_SEC,
        endTime: w.endTime + WORKOUT_EPOC_BUFFER_SEC,
      });
    }
  }
  const mergedExclusions = mergeIntervals(rawExclusions);

  const awakeHr =
    mergedExclusions.length > 0
      ? validHr.filter((s) => !isInsideAnyInterval(s.timestamp, mergedExclusions))
      : validHr;

  if (awakeHr.length < 3) {
    return { samples: [], binMinutes: 15 };
  }

  // Adapt bin width & minimum sample density to the wearable's HR sampling cadence
  // (1-min continuous -> 15m bins; 5–10m periodic -> 30m bins; 30m sparse -> 60m bins).
  const gapsMin: number[] = [];
  for (let i = 1; i < awakeHr.length; i++) {
    const dtMin = (awakeHr[i].timestamp - awakeHr[i - 1].timestamp) / 60;
    if (dtMin > 0 && dtMin <= 60) gapsMin.push(dtMin);
  }
  const cadenceMin = medianPositive(gapsMin) ?? 1;
  const binMin = cadenceMin <= 3 ? 15 : cadenceMin <= 12 ? 30 : 60;
  const minSamples = binMin === 15 ? 3 : 2;
  const binSec = binMin * 60;

  const sortedHourlySteps = (input.hourlySteps ?? [])
    .filter((h) => Number.isFinite(h.ts) && h.ts > 0 && Number.isFinite(h.steps) && h.steps >= 0)
    .sort((a, b) => a.ts - b.ts);

  const bins = new Map<number, number[]>();
  for (const s of awakeHr) {
    const binStart = Math.floor(s.timestamp / binSec) * binSec;
    const arr = bins.get(binStart);
    if (arr) arr.push(s.bpm);
    else bins.set(binStart, [s.bpm]);
  }

  const sortedBinKeys = [...bins.keys()].sort((a, b) => a - b);
  const calmRef = baseRhr + 0.08 * hrr;
  const aerobicThreshold = baseRhr + UNLOGGED_AEROBIC_HRR_FRAC * hrr;
  const vigorousThreshold = baseRhr + UNLOGGED_VIGOROUS_HRR_FRAC * hrr;

  const rawPoints: Array<{ binStart: number; ts: number; score: number }> = [];
  let unloggedCooldownUntil = -Infinity;

  for (const binStart of sortedBinKeys) {
    const bpms = bins.get(binStart)!;
    if (bpms.length < minSamples) continue;

    const sortedBpms = [...bpms].sort((a, b) => a - b);
    const maxBpm = sortedBpms[sortedBpms.length - 1];
    const medBpm = percentileSorted(sortedBpms, 0.5);
    const binMidTs = binStart + Math.floor(binSec / 2);
    const stepsHr = lookupHourlySteps(sortedHourlySteps, binMidTs);

    // Filter unlogged vigorous walking/running or sustained Zone 2+ aerobic exertion
    const isUnloggedExercise =
      stepsHr >= UNLOGGED_EXERCISE_STEPS_PER_HR ||
      (maxBpm >= aerobicThreshold && (stepsHr >= 1000 || medBpm >= aerobicThreshold));
    if (isUnloggedExercise) {
      if (maxBpm >= vigorousThreshold) {
        unloggedCooldownUntil = Math.max(
          unloggedCooldownUntil,
          binStart + binSec + UNLOGGED_VIGOROUS_COOLDOWN_SEC,
        );
      }
      continue;
    }
    if (binStart < unloggedCooldownUntil) continue;

    const floorHr = percentileSorted(sortedBpms, 0.25);
    const walkLiftBpm = stepsHr > 250 ? Math.min(12, ((stepsHr - 250) / 1000) * 4.5) : 0;
    const adjFloorHr = floorHr - walkLiftBpm;
    const rawScore = 20 + ((adjFloorHr - calmRef) / hrr) * 300;
    const clampedScore = Math.max(1, Math.min(100, rawScore));

    rawPoints.push({ binStart, ts: binMidTs, score: clampedScore });
  }

  if (rawPoints.length < 2) {
    return { samples: [], binMinutes: binMin };
  }

  // Light 3-point triangular smoothing [0.2, 0.6, 0.2] strictly across contiguous bins
  // (never smears across workout, sleep, or band-removal gaps).
  const maxNeighborGapSec = binSec * 2;
  const smoothed: StressSample[] = rawPoints.map((pt, idx) => {
    let wSum = 0.6;
    let valSum = pt.score * 0.6;
    if (idx > 0 && pt.binStart - rawPoints[idx - 1].binStart <= maxNeighborGapSec) {
      wSum += 0.2;
      valSum += rawPoints[idx - 1].score * 0.2;
    }
    if (idx < rawPoints.length - 1 && rawPoints[idx + 1].binStart - pt.binStart <= maxNeighborGapSec) {
      wSum += 0.2;
      valSum += rawPoints[idx + 1].score * 0.2;
    }
    return {
      timestamp: pt.ts,
      value: Math.max(1, Math.min(100, Math.round(valSum / wSum))),
      source: 'autonomic_hr',
    };
  });

  return { samples: smoothed, binMinutes: binMin };
}

function filterActiveStressSamples(
  samples: StressSample[],
  sleepIntervals: SleepInterval[] = [],
): StressSample[] {
  const valid = samples
    .filter(
      (s) =>
        Number.isFinite(s.timestamp) &&
        s.timestamp > 0 &&
        Number.isFinite(s.value) &&
        s.value >= 1 &&
        s.value <= 100,
    )
    .sort((a, b) => a.timestamp - b.timestamp);

  if (valid.length === 0) return [];

  const mergedSleep = mergeIntervals(sleepIntervals);
  const awakeOnly =
    mergedSleep.length > 0
      ? valid.filter((s) => !isInsideAnyInterval(s.timestamp, mergedSleep))
      : valid;

  return awakeOnly.length > 0 ? awakeOnly : valid;
}

/**
 * Summarizes daytime stress samples (1–100) into time-weighted zone distribution,
 * average/peak scores, and an overall stress-recovery balance score.
 * Excludes confirmed sleep intervals when awake readings exist so overnight low readings
 * never dilute genuine daytime work stress.
 */
export function calculateDailyStress(
  samples: StressSample[],
  sleepIntervals: SleepInterval[] = [],
  options: CalculateDailyStressOptions = {},
): StressAnalysisResult {
  const active = filterActiveStressSamples(samples, sleepIntervals);

  if (active.length === 0) {
    return {
      avg: null,
      max: null,
      min: null,
      latest: null,
      level: null,
      sampleCount: 0,
      highStressMin: 0,
      relaxedMin: 0,
      zonesPct: { relaxed: 0, normal: 0, moderate: 0, high: 0 },
      zonesMin: { relaxed: 0, normal: 0, moderate: 0, high: 0 },
      balanceScore: null,
      balanceStatus: null,
      source: 'none',
    };
  }

  const nominalStepMin =
    options.nominalStepMin != null && Number.isFinite(options.nominalStepMin) && options.nominalStepMin > 0
      ? options.nominalStepMin
      : null;

  const maxCreditMin = nominalStepMin ?? MAX_SAMPLE_CREDIT_MIN;
  const maxContiguousGapMin =
    nominalStepMin != null ? Math.max(MAX_CONTIGUOUS_GAP_MIN, nominalStepMin * 2) : MAX_CONTIGUOUS_GAP_MIN;

  // Estimate typical sampling cadence (usually 5 min on Mi Band) for isolated/trailing samples.
  let typicalStepMin: number;
  if (nominalStepMin != null) {
    typicalStepMin = nominalStepMin;
  } else {
    const contiguousGaps: number[] = [];
    for (let i = 0; i < active.length - 1; i++) {
      const gapMin = (active[i + 1].timestamp - active[i].timestamp) / 60;
      if (gapMin > 0 && gapMin <= maxContiguousGapMin) {
        contiguousGaps.push(Math.min(maxCreditMin, gapMin));
      }
    }
    typicalStepMin = Math.max(
      1,
      Math.min(10, medianPositive(contiguousGaps) ?? DEFAULT_SAMPLE_MIN),
    );
  }

  let weightedSum = 0;
  let totalMin = 0;
  let minVal = Infinity;
  let maxVal = -Infinity;
  const rawZonesMin: StressZonesMin = { relaxed: 0, normal: 0, moderate: 0, high: 0 };

  for (let i = 0; i < active.length; i++) {
    const cur = active[i];
    if (cur.value < minVal) minVal = cur.value;
    if (cur.value > maxVal) maxVal = cur.value;

    let durMin = typicalStepMin;
    if (nominalStepMin == null && i < active.length - 1) {
      const gapMin = (active[i + 1].timestamp - cur.timestamp) / 60;
      if (gapMin > 0 && gapMin <= maxContiguousGapMin) {
        durMin = Math.max(1, Math.min(maxCreditMin, gapMin));
      }
    }

    weightedSum += cur.value * durMin;
    totalMin += durMin;
    const lvl = classifyStressLevel(cur.value);
    rawZonesMin[lvl] += durMin;
  }

  const avg = totalMin > 0 ? Math.round(weightedSum / totalMin) : Math.round(active[0].value);
  const zonesMin: StressZonesMin = {
    relaxed: Math.round(rawZonesMin.relaxed),
    normal: Math.round(rawZonesMin.normal),
    moderate: Math.round(rawZonesMin.moderate),
    high: Math.round(rawZonesMin.high),
  };

  // Largest-remainder rounding so percentages sum cleanly to 100%.
  const pctKeys: Array<keyof StressZonesPct> = ['relaxed', 'normal', 'moderate', 'high'];
  const rawPcts = pctKeys.map((k) => ({
    key: k,
    exact: totalMin > 0 ? (rawZonesMin[k] / totalMin) * 100 : 0,
  }));
  const floored = rawPcts.map((p) => ({
    key: p.key,
    val: Math.floor(p.exact),
    rem: p.exact - Math.floor(p.exact),
  }));
  let remainder = 100 - floored.reduce((acc, p) => acc + p.val, 0);
  const byRem = [...floored].sort((a, b) => b.rem - a.rem);
  for (let i = 0; i < byRem.length && remainder > 0; i++) {
    byRem[i].val += 1;
    remainder -= 1;
  }
  const zonesPct: StressZonesPct = { relaxed: 0, normal: 0, moderate: 0, high: 0 };
  for (const p of floored) zonesPct[p.key] = p.val;

  const highStressPenalty = Math.min(20, zonesPct.high * 0.5 + zonesPct.moderate * 0.2);
  const balanceScore = Math.max(
    0,
    Math.min(100, Math.round(100 - avg * 0.85 - highStressPenalty)),
  );
  const balanceStatus: StressBalanceStatus =
    balanceScore >= 67 ? 'restorative' : balanceScore >= 40 ? 'balanced' : 'strained';

  return {
    avg,
    max: Math.round(maxVal),
    min: Math.round(minVal),
    latest: Math.round(active[active.length - 1].value),
    level: classifyStressLevel(avg),
    sampleCount: active.length,
    highStressMin: zonesMin.moderate + zonesMin.high,
    relaxedMin: zonesMin.relaxed,
    zonesPct,
    zonesMin,
    balanceScore,
    balanceStatus,
    source: options.source ?? 'device',
  };
}

/**
 * Downsamples a day's stress timeline for crisp chart rendering while preserving
 * peaks and diurnal shape. Excludes confirmed sleep intervals when awake readings
 * exist so the plotted curve stays 100% consistent with `calculateDailyStress`.
 */
export function downsampleStress(
  samples: StressSample[],
  maxPoints = 180,
  sleepIntervals: SleepInterval[] = [],
): Array<{ ts: number; value: number }> {
  const active = filterActiveStressSamples(samples, sleepIntervals);
  if (active.length <= maxPoints) {
    return active.map((s) => ({ ts: s.timestamp, value: s.value }));
  }
  const bucketSize = Math.ceil(active.length / maxPoints);
  const out: Array<{ ts: number; value: number }> = [];
  for (let i = 0; i < active.length; i += bucketSize) {
    const slice = active.slice(i, i + bucketSize);
    const avgVal = Math.round(slice.reduce((a, s) => a + s.value, 0) / slice.length);
    out.push({ ts: slice[Math.floor(slice.length / 2)].timestamp, value: avgVal });
  }
  return out;
}

/**
 * Resolves a day's stress summary and chart timeline using the user's selected stress source:
 * - `'autonomic'` (default): computes Whoop-style non-exercise HR stress when >= 2 awake bins
 *   exist, gracefully falling back to native Xiaomi stress when HR coverage is unavailable.
 * - `'device'`: uses native Xiaomi PPG/HRV stress readings directly.
 *
 * Shared identically by `dailyOverview.ts` and `trends.ts` for 100% Today <-> Trends parity.
 */
export function resolveDailyStress(input: ResolveDailyStressInput): {
  stress: StressAnalysisResult;
  series: Array<{ ts: number; value: number }>;
} {
  const preference = input.preference ?? 'autonomic';
  const maxPoints = input.maxSeriesPoints ?? 180;

  if (preference === 'autonomic') {
    const derived = deriveAutonomicStressSamples({
      hrSamples: input.hrSamples,
      baselineRhrBpm: input.baselineRhrBpm,
      age: input.age,
      customMaxHr: input.customMaxHr,
      sleepIntervals: input.sleepEnvelopes ?? input.sleepIntervals ?? [],
      workouts: input.workouts ?? [],
      hourlySteps: input.hourlySteps ?? [],
    });
    if (derived.samples.length >= 2) {
      return {
        stress: calculateDailyStress(derived.samples, [], {
          source: 'autonomic',
          nominalStepMin: derived.binMinutes,
        }),
        series: downsampleStress(derived.samples, maxPoints, []),
      };
    }
  }

  const deviceSleep = input.sleepIntervals ?? [];
  return {
    stress: calculateDailyStress(input.deviceSamples, deviceSleep, { source: 'device' }),
    series: downsampleStress(input.deviceSamples, maxPoints, deviceSleep),
  };
}

function nextIsoDate(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + 1));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * Compares next-morning overnight HRV after higher-stress days vs. calmer days.
 * Requires >= 7 consecutive (day d stress, day d+1 HRV) pairs and >= 2 days per bucket
 * with meaningful daytime stress contrast (>= 6 pts) so insights stay grounded.
 */
export function calculateStressHrvCorrelation(
  days: Array<{ date: string; stressAvg: number | null; hrvMs: number | null }>,
): StressHrvCorrelation | null {
  const hrvByDate = new Map<string, number>();
  for (const d of days) {
    if (d.hrvMs != null && Number.isFinite(d.hrvMs) && d.hrvMs >= 5 && d.hrvMs <= 300) {
      hrvByDate.set(d.date, d.hrvMs);
    }
  }

  const pairs: Array<{ stress: number; nextHrv: number }> = [];
  for (const d of days) {
    if (d.stressAvg == null || !Number.isFinite(d.stressAvg) || d.stressAvg < 1 || d.stressAvg > 100) {
      continue;
    }
    const nextHrv = hrvByDate.get(nextIsoDate(d.date));
    if (nextHrv != null) {
      pairs.push({ stress: d.stressAvg, nextHrv });
    }
  }

  if (pairs.length < 7) return null;

  // Prefer natural 45-point split (mild vs elevated daytime stress), falling back to personal median
  // when user's stress distribution sits mostly on one side.
  let threshold = 45;
  let highBucket = pairs.filter((p) => p.stress >= threshold);
  let calmBucket = pairs.filter((p) => p.stress < threshold);

  if (highBucket.length < 2 || calmBucket.length < 2) {
    const sortedStress = pairs.map((p) => p.stress).sort((a, b) => a - b);
    const mid = Math.floor(sortedStress.length / 2);
    threshold = Math.round(
      sortedStress.length % 2 === 1
        ? sortedStress[mid]
        : (sortedStress[mid - 1] + sortedStress[mid]) / 2,
    );
    highBucket = pairs.filter((p) => p.stress > threshold);
    calmBucket = pairs.filter((p) => p.stress <= threshold);
    if (highBucket.length < 2 || calmBucket.length < 2) {
      highBucket = pairs.filter((p) => p.stress >= threshold);
      calmBucket = pairs.filter((p) => p.stress < threshold);
    }
  }

  if (highBucket.length < 2 || calmBucket.length < 2) return null;

  const avgOf = (vals: number[]) => vals.reduce((a, b) => a + b, 0) / vals.length;
  const highStressMean = avgOf(highBucket.map((p) => p.stress));
  const calmStressMean = avgOf(calmBucket.map((p) => p.stress));
  if (highStressMean - calmStressMean < 6) return null;

  const highNextHrv = Math.round(avgOf(highBucket.map((p) => p.nextHrv)) * 10) / 10;
  const calmNextHrv = Math.round(avgOf(calmBucket.map((p) => p.nextHrv)) * 10) / 10;
  if (calmNextHrv <= 0) return null;

  const hrvDiffPct = Math.round(((highNextHrv - calmNextHrv) / calmNextHrv) * 100);

  return {
    pairedDays: pairs.length,
    highStressDays: highBucket.length,
    calmDays: calmBucket.length,
    thresholdStress: threshold,
    highStressNextHrvAvg: highNextHrv,
    calmNextHrvAvg: calmNextHrv,
    hrvDiffPct,
  };
}
