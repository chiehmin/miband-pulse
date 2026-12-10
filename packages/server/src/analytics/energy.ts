import { HeartRateSample } from '../miclient/types.js';
import { estimateMaxHr } from './strain.js';

export interface EnergyProfile {
  age: number;
  sex: 'male' | 'female' | 'other';
  heightCm: number | null;
  weightKg: number | null;
  customMaxHr?: number | null;
}

export interface HrEnergyResult {
  /** Active energy above resting metabolism, estimated from heart rate (kcal) */
  activeKcal: number;
  /** Minutes spent above the Flex-HR threshold */
  activeMinutes: number;
  /** Minutes of heart-rate coverage used in the estimate */
  coverageMinutes: number;
  flexHr: number;
}

/**
 * Mifflin–St Jeor (1990) resting metabolic rate, kcal/day.
 * Returns null when height or weight is missing.
 */
export function calculateBmrKcal(profile: EnergyProfile): number | null {
  if (profile.heightCm == null || profile.weightKg == null) return null;
  const base = 10 * profile.weightKg + 6.25 * profile.heightCm - 5 * profile.age;
  if (profile.sex === 'male') return Math.round(base + 5);
  if (profile.sex === 'female') return Math.round(base - 161);
  return Math.round(base - 78);
}

/**
 * Keytel et al. (2005), J Sports Sci 23(3):289–297 — energy expenditure from HR,
 * weight and age (no VO2max), in kcal/min.
 */
export function keytelKcalPerMin(
  hr: number,
  weightKg: number,
  age: number,
  sex: EnergyProfile['sex'],
): number {
  const male = -55.0969 + 0.6309 * hr + 0.1988 * weightKg + 0.2017 * age;
  const female = -20.4022 + 0.4472 * hr - 0.1263 * weightKg + 0.074 * age;
  const kj = sex === 'male' ? male : sex === 'female' ? female : (male + female) / 2;
  return kj / 4.184;
}

const MAX_GAP_SEC = 5 * 60;

/**
 * Flex-HR method (Spurr et al. 1988; Ceesay et al. 1989):
 * - Below the Flex-HR threshold the body is considered at rest → covered by BMR.
 * - Above it, total EE per minute follows the Keytel HR regression and the
 *   portion exceeding resting metabolism is counted as active energy.
 * Flex HR = RHR + 25% of heart-rate reserve (same threshold the strain model uses).
 * Gaps longer than 5 minutes (band off-wrist) are capped so they don't inflate totals.
 */
export function calculateHrEnergy(
  samples: HeartRateSample[],
  profile: EnergyProfile,
  restingHr: number | null,
): HrEnergyResult | null {
  if (profile.weightKg == null || samples.length === 0) return null;
  const weight = profile.weightKg;
  const maxHr = estimateMaxHr(profile.age, profile.customMaxHr);
  const rhr = restingHr && restingHr >= 35 && restingHr <= 110 ? restingHr : 60;
  const flexHr = Math.round(rhr + 0.25 * Math.max(40, maxHr - rhr));

  const fallbackHeight = profile.sex === 'female' ? 158 : 170;
  const bmrDay =
    calculateBmrKcal({ ...profile, heightCm: profile.heightCm ?? fallbackHeight }) ?? 1500;
  const bmrPerMin = bmrDay / 1440;

  const sorted = [...samples].sort((a, b) => a.timestamp - b.timestamp);
  let activeKcal = 0;
  let activeMinutes = 0;
  let coverageMinutes = 0;
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i];
    const next = sorted[i + 1];
    const dtSec = next ? Math.min(MAX_GAP_SEC, Math.max(0, next.timestamp - cur.timestamp)) : 60;
    const dtMin = dtSec / 60;
    coverageMinutes += dtMin;
    if (cur.bpm < flexHr) continue;
    const ee = keytelKcalPerMin(Math.min(cur.bpm, maxHr + 5), weight, profile.age, profile.sex);
    // Ramp in over 10 bpm above Flex HR so borderline readings (stress, posture, caffeine)
    // don't jump straight to exercise-level expenditure.
    const ramp = Math.min(1, (cur.bpm - flexHr + 1) / 10);
    const active = (ee - bmrPerMin) * ramp;
    if (active <= 0) continue;
    activeKcal += active * dtMin;
    activeMinutes += dtMin;
  }

  return {
    activeKcal: Math.round(activeKcal),
    activeMinutes: Math.round(activeMinutes),
    coverageMinutes: Math.round(coverageMinutes),
    flexHr,
  };
}
