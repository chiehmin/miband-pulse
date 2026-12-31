import type { HeartRateSample, WorkoutHrZonesSec } from '../domain/types.js';
import { shiftIsoDate } from '../time/index.js';

export interface HrZonesMinutes {
  zone1: number; // 50-60% HRR (Karvonen Warm-up / Easy)
  zone2: number; // 60-70% HRR (Karvonen Aerobic / Fat burn)
  zone3: number; // 70-80% HRR (Karvonen Tempo)
  zone4: number; // 80-90% HRR (Karvonen Threshold)
  zone5: number; // 90%+ HRR (Karvonen Anaerobic / VO2max)
}

export interface StrainResult {
  /** Percentage scale (0–100) */
  strainPct: number;
  /** Logarithmic strain index (0–21) */
  strainIndex: number;
  /** Raw Banister TRIMP score */
  rawTrimp: number;
  maxHrUsed: number;
  restingHrUsed: number;
  peakBpm: number | null;
  avgBpm: number | null;
  sampleCount: number;
  zones: HrZonesMinutes;
}

export interface StrainOptions {
  age: number;
  sex: 'male' | 'female' | 'other';
  customMaxHr?: number | null;
  restingHr?: number | null;
}

/**
 * Tanaka formula (2001): HRmax = 208 - 0.7 * age
 */
export function estimateMaxHr(age: number, customMaxHr?: number | null): number {
  if (
    customMaxHr != null &&
    Number.isFinite(customMaxHr) &&
    customMaxHr >= 120 &&
    customMaxHr <= 230
  ) {
    return Math.round(customMaxHr);
  }
  const safeAge = Number.isFinite(age) ? age : 30;
  return Math.round(208 - 0.7 * Math.min(100, Math.max(12, safeAge)));
}

/** Days of workouts (ending on the evaluated date, inclusive) searched for an observed max HR. */
export const OBSERVED_MAX_HR_WINDOW_DAYS = 60;
/** Workouts shorter than this are ignored, so brief sessions with sensor spikes never count. */
export const OBSERVED_MAX_HR_MIN_WORKOUT_SEC = 10 * 60;
/**
 * When a workout reports populated HR zone durations (`zonesSec`), require at least this many
 * seconds in the upper zones (`anaerobic + extreme`) so brief 1-5s optical PPG spikes during
 * easy runs or strength sessions cannot masquerade as sustained near-max efforts.
 */
export const OBSERVED_MAX_HR_MIN_HIGH_ZONE_SEC = 60;
/** An observed max HR may raise the age estimate by at most this many bpm. */
export const OBSERVED_MAX_HR_MAX_RISE_BPM = 25;
/** Hard ceiling for an observed max HR, in bpm. */
export const OBSERVED_MAX_HR_CEILING_BPM = 220;

/** Minimal workout shape needed to resolve an observed max HR. */
export interface MaxHrWorkout {
  date: string;
  durationSec: number;
  maxHr: number | null;
  zonesSec?: Partial<WorkoutHrZonesSec> | null;
}

function isUsableCustomMaxHr(customMaxHr: number | null | undefined): customMaxHr is number {
  return (
    customMaxHr != null && Number.isFinite(customMaxHr) && customMaxHr >= 120 && customMaxHr <= 230
  );
}

function nonNegFinite(value: number | undefined): number {
  return value != null && Number.isFinite(value) && value > 0 ? value : 0;
}

function hasSustainedHighIntensityIfZonesPresent(
  zonesSec: Partial<WorkoutHrZonesSec> | null | undefined,
): boolean {
  if (!zonesSec) return true;
  const totalSec =
    nonNegFinite(zonesSec.warmup) +
    nonNegFinite(zonesSec.fatBurn) +
    nonNegFinite(zonesSec.aerobic) +
    nonNegFinite(zonesSec.anaerobic) +
    nonNegFinite(zonesSec.extreme);
  // Treat missing/unpopulated all-zero zone payloads as absent rather than rejecting.
  if (totalSec < OBSERVED_MAX_HR_MIN_HIGH_ZONE_SEC) return true;
  const highZoneSec = nonNegFinite(zonesSec.anaerobic) + nonNegFinite(zonesSec.extreme);
  return highZoneSec >= OBSERVED_MAX_HR_MIN_HIGH_ZONE_SEC;
}

/**
 * Resolves the max heart rate (bpm) used by strain, zones, stress, energy and VO2 max.
 *
 * Order of precedence:
 *   1. A valid user-entered `customMaxHr` (120-230 bpm) always wins.
 *   2. Otherwise the observed max HR from logged workouts, when it beats the age formula:
 *      the SECOND-highest `maxHr` among workouts lasting at least
 *      `OBSERVED_MAX_HR_MIN_WORKOUT_SEC`, so one optical spike (for example the sensor locking
 *      onto running cadence) can never set it on its own.
 *   3. Otherwise the Tanaka (2001) age formula, `208 - 0.7 * age`.
 *
 * The observed value is only used when it is higher than Tanaka, since a lower workout peak
 * usually means the user never trained near their max, not that their max is lower. It is capped
 * at Tanaka + `OBSERVED_MAX_HR_MAX_RISE_BPM` and at `OBSERVED_MAX_HR_CEILING_BPM`.
 *
 * Tanaka's formula has a standard error of roughly 10 bpm (Tanaka, Monahan & Seals, JACC 2001),
 * so individual users can sit well above it, which under-reads every %HRR-based metric.
 *
 * `workouts` must already be limited to the window that applies to the evaluated date (see
 * `resolveEffectiveMaxHrForDate`); this function does not look at dates.
 *
 * @param age Age in years (non-finite values fall back to 30, as in `estimateMaxHr`).
 * @param customMaxHr User-entered max HR in bpm, or null/undefined when unset.
 * @param workouts Workouts to consider, with `durationSec` in seconds and `maxHr` in bpm.
 * @returns Max HR in whole bpm.
 */
export function resolveEffectiveMaxHr(
  age: number,
  customMaxHr: number | null | undefined,
  workouts: ReadonlyArray<Pick<MaxHrWorkout, 'durationSec' | 'maxHr' | 'zonesSec'>>,
): number {
  if (isUsableCustomMaxHr(customMaxHr)) return Math.round(customMaxHr);
  const tanaka = estimateMaxHr(age);

  const peaks: number[] = [];
  for (const w of workouts) {
    if (
      Number.isFinite(w.durationSec) &&
      w.durationSec >= OBSERVED_MAX_HR_MIN_WORKOUT_SEC &&
      w.maxHr != null &&
      Number.isFinite(w.maxHr) &&
      w.maxHr > 0 &&
      w.maxHr <= 240 &&
      hasSustainedHighIntensityIfZonesPresent(w.zonesSec)
    ) {
      peaks.push(w.maxHr);
    }
  }
  if (peaks.length < 2) return tanaka;
  peaks.sort((a, b) => b - a);
  const secondHighest = peaks[1];
  if (secondHighest <= tanaka) return tanaka;
  return Math.round(
    Math.min(secondHighest, tanaka + OBSERVED_MAX_HR_MAX_RISE_BPM, OBSERVED_MAX_HR_CEILING_BPM),
  );
}

/**
 * `resolveEffectiveMaxHr` for one calendar date: only workouts dated in the
 * `OBSERVED_MAX_HR_WINDOW_DAYS` days before `date`, plus `date` itself, count. Workouts after
 * `date` never count, so past days are not rewritten by later training.
 *
 * Today and Trends both call this with workouts they already load (Today loads 60 days back,
 * Trends 60 days before its first evaluated date), so a given date resolves to the same max HR on
 * both screens without extra database queries.
 *
 * @param date ISO date (`YYYY-MM-DD`) being evaluated.
 */
export function resolveEffectiveMaxHrForDate(
  age: number,
  customMaxHr: number | null | undefined,
  workouts: readonly MaxHrWorkout[],
  date: string,
): number {
  const windowStart = shiftIsoDate(date, -OBSERVED_MAX_HR_WINDOW_DAYS);
  return resolveEffectiveMaxHr(
    age,
    customMaxHr,
    workouts.filter((w) => w.date >= windowStart && w.date <= date),
  );
}

function emptyZones() {
  return { zone1: 0, zone2: 0, zone3: 0, zone4: 0, zone5: 0 };
}

/**
 * Computes daily cardiovascular strain using Banister's exponential TRIMP model:
 *   %HRR = clamp((HR - RHR) / (HRmax - RHR), 0, 1.05)
 *   dTRIMP = dt_min * %HRR * 0.64 * exp(k * %HRR)
 *
 * Only integrates samples above the resting activity threshold (%HRR > 0.25)
 * and ignores gaps > 15 minutes to avoid inflating strain when band is off-wrist.
 */
export function calculateDailyStrain(
  samples: HeartRateSample[],
  options: StrainOptions,
): StrainResult {
  const maxHr = estimateMaxHr(options.age, options.customMaxHr);
  const maxValidRhr = Math.min(130, maxHr - 20);
  const restingHr =
    options.restingHr != null &&
    Number.isFinite(options.restingHr) &&
    options.restingHr >= 30 &&
    options.restingHr <= maxValidRhr
      ? options.restingHr
      : 60;
  const hrrSpan = Math.max(40, maxHr - restingHr);

  // Banister (1991) sex-specific TRIMP coefficients:
  // male: 0.64 * exp(1.92 * %HRR), female: 0.86 * exp(1.67 * %HRR), neutral midpoint: 0.75 * exp(1.80 * %HRR)
  const a = options.sex === 'male' ? 0.64 : options.sex === 'female' ? 0.86 : 0.75;
  const k = options.sex === 'male' ? 1.92 : options.sex === 'female' ? 1.67 : 1.8;

  if (samples.length === 0) {
    return {
      strainPct: 0,
      strainIndex: 0,
      rawTrimp: 0,
      maxHrUsed: maxHr,
      restingHrUsed: restingHr,
      peakBpm: null,
      avgBpm: null,
      sampleCount: 0,
      zones: emptyZones(),
    };
  }

  // Fast-path pre-sorted, valid, strictly increasing DB rows without allocating a Map or sorting.
  let isCleanAndStrictlyIncreasing = true;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (
      !Number.isFinite(s.timestamp) ||
      s.timestamp < 0 ||
      !Number.isFinite(s.bpm) ||
      s.bpm < 25 ||
      s.bpm > 240
    ) {
      isCleanAndStrictlyIncreasing = false;
      break;
    }
    if (i > 0 && s.timestamp <= samples[i - 1].timestamp) {
      isCleanAndStrictlyIncreasing = false;
      break;
    }
  }
  let sorted: HeartRateSample[];
  if (isCleanAndStrictlyIncreasing) {
    sorted = samples;
  } else {
    // Deduplicate identical timestamps (keeping highest BPM per second) before integrating.
    const dedupedByTs = new Map<number, HeartRateSample>();
    for (const s of samples) {
      if (
        !Number.isFinite(s.timestamp) ||
        s.timestamp < 0 ||
        !Number.isFinite(s.bpm) ||
        s.bpm < 25 ||
        s.bpm > 240
      ) {
        continue;
      }
      const prev = dedupedByTs.get(s.timestamp);
      if (!prev || s.bpm > prev.bpm) {
        dedupedByTs.set(s.timestamp, s);
      }
    }
    sorted = [...dedupedByTs.values()].sort((a, b) => a.timestamp - b.timestamp);
  }

  if (sorted.length === 0) {
    return {
      strainPct: 0,
      strainIndex: 0,
      rawTrimp: 0,
      maxHrUsed: maxHr,
      restingHrUsed: restingHr,
      peakBpm: null,
      avgBpm: null,
      sampleCount: 0,
      zones: emptyZones(),
    };
  }

  // Sum seconds so fractional minutes don't drift below a half-minute rounding boundary.
  const zoneSeconds = emptyZones();
  let totalTrimp = 0;
  let peakBpm = 0;
  let weightedBpmSum = 0;
  let totalWeightMin = 0;

  for (let i = 0; i < sorted.length; i++) {
    const s = sorted[i];
    if (s.bpm > peakBpm) peakBpm = s.bpm;

    const inferBoundarySec = (): number => {
      const next = sorted[i + 1];
      if (next) {
        const nextGap = next.timestamp - s.timestamp;
        if (nextGap > 0 && nextGap < 60) return nextGap;
      }
      return 60;
    };

    let dtSec = i === 0 ? inferBoundarySec() : 60;
    let effectiveBpm = s.bpm;
    if (i > 0) {
      const gapSec = s.timestamp - sorted[i - 1].timestamp;
      if (gapSec <= 0) continue;
      if (gapSec > 900) {
        // Off-wrist gap (> 15 min): credit only a single slice (inferred for 1s bursts, else 1 min)
        dtSec = inferBoundarySec();
      } else {
        dtSec = Math.min(600, gapSec);
        // For multi-minute periodic gaps, use midpoint HR so isolated spikes don't inflate the whole interval
        if (gapSec > 60) {
          effectiveBpm = (sorted[i - 1].bpm + s.bpm) / 2;
        }
      }
    }

    const dtMin = dtSec / 60;
    weightedBpmSum += effectiveBpm * dtMin;
    totalWeightMin += dtMin;

    const hrr = Math.max(0, Math.min(1.05, (effectiveBpm - restingHr) / hrrSpan));
    // Karvonen %HRR five-zone model (Swain & Leutholtz 1997; ACSM): anchors intensity to
    // personal Heart Rate Reserve rather than raw %HRmax so low-RHR users aren't over-credited.
    if (hrr >= 0.9) zoneSeconds.zone5 += dtSec;
    else if (hrr >= 0.8) zoneSeconds.zone4 += dtSec;
    else if (hrr >= 0.7) zoneSeconds.zone3 += dtSec;
    else if (hrr >= 0.6) zoneSeconds.zone2 += dtSec;
    else if (hrr >= 0.5) zoneSeconds.zone1 += dtSec;

    if (hrr > 0.25) {
      // Smooth quadratic ramp from light daily movement (0.25 HRR, weight 0.12)
      // up to full Banister aerobic load (0.50 HRR, weight 1.0) to avoid step discontinuities.
      const rampT = Math.min(1, (hrr - 0.25) / 0.25);
      const weight = 0.12 + 0.88 * rampT * rampT;
      totalTrimp += dtMin * weight * hrr * a * Math.exp(k * hrr);
    }
  }

  // Logarithmic compression calibrated to physiological daily TRIMP ranges:
  // Quiet office day (~5-10 TRIMP) -> 10-18% (2-4), 45-60m run (~60-120 TRIMP) -> 56-75% (12-16)
  const strainPctRaw =
    totalTrimp <= 0
      ? 0
      : Math.min(100, (Math.log(1 + totalTrimp / 14) / Math.log(1 + 240 / 14)) * 100);
  const strainPct = Math.round(strainPctRaw);
  const strainIndex = Math.round((strainPctRaw / 100) * 21 * 10) / 10;

  return {
    strainPct,
    strainIndex,
    rawTrimp: Math.round(totalTrimp * 10) / 10,
    maxHrUsed: maxHr,
    restingHrUsed: restingHr,
    peakBpm,
    avgBpm: totalWeightMin > 0 ? Math.round(weightedBpmSum / totalWeightMin) : null,
    sampleCount: sorted.length,
    zones: {
      zone1: Math.round(zoneSeconds.zone1 / 60),
      zone2: Math.round(zoneSeconds.zone2 / 60),
      zone3: Math.round(zoneSeconds.zone3 / 60),
      zone4: Math.round(zoneSeconds.zone4 / 60),
      zone5: Math.round(zoneSeconds.zone5 / 60),
    },
  };
}
