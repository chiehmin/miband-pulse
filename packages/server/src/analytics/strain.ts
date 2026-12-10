import { HeartRateSample } from '../miclient/types.js';

export interface HrZonesMinutes {
  zone1: number; // 50-60% HRmax (Recovery)
  zone2: number; // 60-70% HRmax (Aerobic / Fat burn)
  zone3: number; // 70-80% HRmax (Tempo)
  zone4: number; // 80-90% HRmax (Threshold)
  zone5: number; // 90%+ HRmax (Anaerobic / VO2max)
}

export interface StrainResult {
  /** Bevel-style percentage scale (0–100) */
  strainPct: number;
  /** WHOOP-equivalent logarithmic scale (0–21) */
  strainWhoop: number;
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
  if (customMaxHr && customMaxHr >= 120 && customMaxHr <= 230) {
    return customMaxHr;
  }
  return Math.round(208 - 0.7 * Math.min(100, Math.max(12, age)));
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
  const restingHr =
    options.restingHr && options.restingHr >= 35 && options.restingHr <= 110
      ? options.restingHr
      : 60;
  const hrrSpan = Math.max(40, maxHr - restingHr);

  // Banister exponential factor k: 1.92 (male), 1.67 (female), 1.80 (neutral)
  const k = options.sex === 'male' ? 1.92 : options.sex === 'female' ? 1.67 : 1.8;

  const zones: HrZonesMinutes = { zone1: 0, zone2: 0, zone3: 0, zone4: 0, zone5: 0 };

  if (samples.length === 0) {
    return {
      strainPct: 0,
      strainWhoop: 0,
      rawTrimp: 0,
      maxHrUsed: maxHr,
      restingHrUsed: restingHr,
      peakBpm: null,
      avgBpm: null,
      sampleCount: 0,
      zones,
    };
  }

  const sorted = [...samples].sort((a, b) => a.timestamp - b.timestamp);
  let totalTrimp = 0;
  let peakBpm = 0;
  let sumBpm = 0;

  for (let i = 0; i < sorted.length; i++) {
    const s = sorted[i];
    if (s.bpm > peakBpm) peakBpm = s.bpm;
    sumBpm += s.bpm;

    let dtMin = 1;
    if (i > 0) {
      const gapSec = s.timestamp - sorted[i - 1].timestamp;
      if (gapSec <= 0) continue;
      // If sensor gap > 15 min, cap slice to 1 min (do not interpolate across off-wrist gaps)
      dtMin = gapSec > 900 ? 1 : Math.min(10, gapSec / 60);
    }

    const pctMax = s.bpm / maxHr;
    if (pctMax >= 0.9) zones.zone5 += dtMin;
    else if (pctMax >= 0.8) zones.zone4 += dtMin;
    else if (pctMax >= 0.7) zones.zone3 += dtMin;
    else if (pctMax >= 0.6) zones.zone2 += dtMin;
    else if (pctMax >= 0.5) zones.zone1 += dtMin;

    const hrr = Math.max(0, Math.min(1.05, (s.bpm - restingHr) / hrrSpan));
    if (hrr >= 0.42) {
      totalTrimp += dtMin * hrr * 0.64 * Math.exp(k * hrr);
    } else if (hrr > 0.25) {
      // Gentle daily-movement credit (walking / stairs) kept well below structured cardio
      totalTrimp += dtMin * 0.15 * hrr * 0.64 * Math.exp(k * hrr);
    }
  }

  // Logarithmic compression calibrated to physiological daily TRIMP ranges:
  // Quiet office day (~5-10 TRIMP) -> 10-18% (2-4), 45-60m run (~60-120 TRIMP) -> 56-75% (12-16)
  const strainPct =
    totalTrimp <= 0
      ? 0
      : Math.min(100, Math.round((Math.log(1 + totalTrimp / 14) / Math.log(1 + 240 / 14)) * 100));
  const strainWhoop = Math.round((strainPct / 100) * 21 * 10) / 10;

  return {
    strainPct,
    strainWhoop,
    rawTrimp: Math.round(totalTrimp * 10) / 10,
    maxHrUsed: maxHr,
    restingHrUsed: restingHr,
    peakBpm,
    avgBpm: Math.round(sumBpm / sorted.length),
    sampleCount: sorted.length,
    zones: {
      zone1: Math.round(zones.zone1),
      zone2: Math.round(zones.zone2),
      zone3: Math.round(zones.zone3),
      zone4: Math.round(zones.zone4),
      zone5: Math.round(zones.zone5),
    },
  };
}
