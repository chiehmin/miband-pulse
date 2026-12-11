import { WorkoutRecord } from '../miclient/types.js';
import { estimateMaxHr } from './strain.js';

export type CardioFitnessRating = 'superior' | 'excellent' | 'good' | 'fair' | 'poor';
export type CardioFitnessMethod = 'running_calibrated' | 'hr_ratio' | 'insufficient';

export interface Vo2NormRange {
  normMid: number;
  fairMin: number;
  goodMin: number;
  excellentMin: number;
  superiorMin: number;
}

export interface CardioFitnessResult {
  vo2Max: number | null;
  rating: CardioFitnessRating | null;
  fitnessAge: number | null;
  actualAge: number;
  /** Negative means estimated fitness age is younger than actual chronological age. */
  ageDelta: number | null;
  method: CardioFitnessMethod;
  calibratedRunsCount: number;
  maxHrUsed: number;
  restingHrUsed: number | null;
  normRange: Vo2NormRange;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Estimates VO2 max (mL/kg/min) and FRIEND/HUNT Fitness Age from:
 *   1. Submaximal running calibration: ACSM running metabolic equation combined with %HRR
 *      from qualifying outdoor running workouts (>= 15 min, >= 1.5 km, avg HR recorded).
 *   2. Resting HR ratio baseline: Uth–Sørensen–Overgaard–Pedersen (2004),
 *      VO2max = 15.3 * (HRmax / RHR).
 */
export function calculateCardioFitness(input: {
  age: number;
  sex: 'male' | 'female' | 'other';
  customMaxHr?: number | null;
  restingHrBaseline: number | null;
  workouts: WorkoutRecord[];
}): CardioFitnessResult {
  const rawAge = Number.isFinite(input.age) ? input.age : 30;
  const actualAge = Math.min(100, Math.max(12, Math.round(rawAge)));
  const maxHrUsed = estimateMaxHr(actualAge, input.customMaxHr);
  const rhr = input.restingHrBaseline;

  // FRIEND Registry 50th-percentile linear age-sex reference norm
  const normParams =
    input.sex === 'male'
      ? { intercept: 54.4, slope: 0.38 }
      : input.sex === 'female'
        ? { intercept: 45.8, slope: 0.34 }
        : { intercept: 50.1, slope: 0.36 };

  const normAtAge = Math.max(15, normParams.intercept - normParams.slope * actualAge);
  const normRange: Vo2NormRange = {
    normMid: round1(normAtAge),
    fairMin: round1(normAtAge * 0.82),
    goodMin: round1(normAtAge * 0.95),
    excellentMin: round1(normAtAge * 1.08),
    superiorMin: round1(normAtAge * 1.2),
  };

  if (rhr == null || !Number.isFinite(rhr) || rhr < 30 || rhr >= maxHrUsed - 20) {
    return {
      vo2Max: null,
      rating: null,
      fitnessAge: null,
      actualAge,
      ageDelta: null,
      method: 'insufficient',
      calibratedRunsCount: 0,
      maxHrUsed,
      restingHrUsed: null,
      normRange,
    };
  }

  const restingHrUsed = round1(rhr);
  // Uth (2004) 15.3 * (HRmax / awake-supine RHR) was calibrated on young adult males.
  // Account for ~4 bpm lower overnight/sleeping wearable RHR and sex-specific physiological
  // scaling against FRIEND norms so female and sleeping-RHR estimates are not inflated.
  const uthSexFactor = input.sex === 'male' ? 1.0 : input.sex === 'female' ? 0.85 : 0.925;
  const awakeEquivalentRhr = restingHrUsed + 4;
  const vo2Uth = clamp(15.3 * uthSexFactor * (maxHrUsed / awakeEquivalentRhr), 20, 75);

  // Use up to latest 5 qualifying flat outdoor runs (workouts are ordered newest-first, sort defensively)
  const sortedWorkouts = [...input.workouts].sort((a, b) => b.startTime - a.startTime);
  const validRunVo2s: number[] = [];

  for (const w of sortedWorkouts) {
    if (validRunVo2s.length >= 5) break;
    const sportText = `${w.category} ${w.sportKey}`.toLowerCase();
    const isFlatOutdoorRun =
      sportText.includes('running') &&
      !/(trail|indoor|treadmill|mountain|cross_country|hike|walk)/.test(sportText);
    if (!isFlatOutdoorRun || w.durationSec < 900 || (w.distanceM ?? 0) < 1500 || w.avgHr == null) {
      continue;
    }

    const speedMPerMin = (w.distanceM ?? 0) / (w.durationSec / 60);
    // Include easy / slow jogging (>= 90 m/min ≈ 5.4 km/h, ~11'06"/km) while filtering out
    // forgotten timers or slow walks; aerobic effort is already gated by pctHrr >= 55%.
    if (!(speedMPerMin >= 90 && speedMPerMin <= 350)) continue;

    const pctHrr = (w.avgHr - restingHrUsed) / (maxHrUsed - restingHrUsed);
    if (!(pctHrr >= 0.55 && pctHrr <= 0.98)) continue;

    const vo2AtPace = 0.2 * speedMPerMin + 3.5;
    const vo2Run = clamp(3.5 + (vo2AtPace - 3.5) / pctHrr, 20, 78);
    validRunVo2s.push(vo2Run);
  }

  let vo2Max: number;
  let method: CardioFitnessMethod;
  if (validRunVo2s.length > 0) {
    vo2Max = round1(median(validRunVo2s) * 0.75 + vo2Uth * 0.25);
    method = 'running_calibrated';
  } else {
    vo2Max = round1(vo2Uth);
    method = 'hr_ratio';
  }

  const minFitAge = Math.min(18, actualAge);
  const maxFitAge = Math.max(80, actualAge);
  const fitnessAge = Math.round(
    clamp((normParams.intercept - vo2Max) / normParams.slope, minFitAge, maxFitAge),
  );
  const ageDelta = fitnessAge - actualAge;

  // Compare directly against displayed `normRange` boundaries so badge and scale always agree.
  let rating: CardioFitnessRating;
  if (vo2Max >= normRange.superiorMin) rating = 'superior';
  else if (vo2Max >= normRange.excellentMin) rating = 'excellent';
  else if (vo2Max >= normRange.goodMin) rating = 'good';
  else if (vo2Max >= normRange.fairMin) rating = 'fair';
  else rating = 'poor';

  return {
    vo2Max,
    rating,
    fitnessAge,
    actualAge,
    ageDelta,
    method,
    calibratedRunsCount: validRunVo2s.length,
    maxHrUsed,
    restingHrUsed,
    normRange,
  };
}
