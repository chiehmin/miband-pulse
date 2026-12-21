/**
 * Running heat-stress classification and conservative pace-equivalent compensation
 * based on ambient temperature (°C) and dew point (°C) (Ely et al. 2007; standard
 * Temperature + Dew Point running physiology curves).
 *
 * Strictly upward-only for hot/humid conditions (returns 1.000 in cool conditions < 18°C
 * or combined T+D < 115°F) and capped at +8% speed equivalent so cool/normal runs are
 * never penalized and extreme values never overshoot.
 */

export type HeatStressLevel = 'cool' | 'mild' | 'warm' | 'hot' | 'extreme';

export interface HeatStressEvaluation {
  level: HeatStressLevel;
  /** Equivalent flat-cool running speed multiplier (>= 1.000, <= 1.080). */
  speedFactor: number;
  /** True when meaningful heat-stress compensation (> +0.5%) applies. */
  adjusted: boolean;
}

/** Estimates dew point (°C) from ambient temperature (°C) and relative humidity (%) via Magnus formula. */
export function estimateDewPointC(tempC: number, humidityPct: number): number {
  const rh = Math.max(5, Math.min(100, humidityPct));
  const a = 17.625;
  const b = 243.04;
  const gamma = Math.log(rh / 100) + (a * tempC) / (b + tempC);
  return Math.round(((b * gamma) / (a - gamma)) * 10) / 10;
}

/**
 * Evaluates thermal burden for outdoor aerobic exercise from temperature (°C) and dew point (°C)
 * (or humidity % fallback).
 */
export function evaluateHeatStress(
  tempC: number | null | undefined,
  dewPointC?: number | null,
  humidityPct?: number | null,
): HeatStressEvaluation | null {
  if (tempC == null || !Number.isFinite(tempC) || tempC < -40 || tempC > 60) {
    return null;
  }
  const effectiveDewC =
    dewPointC != null && Number.isFinite(dewPointC)
      ? dewPointC
      : humidityPct != null && Number.isFinite(humidityPct)
        ? estimateDewPointC(tempC, humidityPct)
        : estimateDewPointC(tempC, 55);

  const sumF = 1.8 * (tempC + effectiveDewC) + 64;

  // Below 18°C ambient or T+D < 115°F: optimal cool running window, zero heat drag.
  if (tempC < 18 || sumF < 115) {
    return { level: 'cool', speedFactor: 1.0, adjusted: false };
  }

  let extraPct: number;
  let level: HeatStressLevel;
  if (sumF < 130) {
    level = 'mild';
    extraPct = ((sumF - 115) / 15) * 0.015;
  } else if (sumF < 145) {
    level = 'warm';
    extraPct = 0.015 + ((sumF - 130) / 15) * 0.02;
  } else if (sumF < 160) {
    level = 'hot';
    extraPct = 0.035 + ((sumF - 145) / 15) * 0.025;
  } else {
    level = 'extreme';
    extraPct = Math.min(0.08, 0.06 + ((sumF - 160) / 15) * 0.02);
  }

  const speedFactor = Math.round((1 + Math.max(0, Math.min(0.08, extraPct))) * 10000) / 10000;
  return {
    level,
    speedFactor,
    adjusted: speedFactor > 1.005,
  };
}
