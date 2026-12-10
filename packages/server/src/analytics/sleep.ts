import { StoredSleepRow } from '../storage/db.js';

export interface SleepAnalysisResult {
  score: number | null;
  durationMin: number;
  sleepNeedMin: number;
  efficiency: number;
  deepMin: number;
  lightMin: number;
  remMin: number;
  awakeMin: number;
  restorativePct: number;
  debtMin: number;
}

/**
 * Calculates dynamic sleep need based on base target, prior sleep debt,
 * and prior day cardiovascular strain (Process S homeostasis).
 */
export function calculateSleepNeed(
  baseNeedMin: number,
  priorSleepDeficitMin = 0,
  priorStrainPct = 0,
): number {
  const debtAdd = Math.max(0, Math.min(90, Math.round(priorSleepDeficitMin * 0.4)));
  const strainAdd =
    priorStrainPct > 40 ? Math.min(45, Math.round(((priorStrainPct - 40) / 60) * 45)) : 0;
  return baseNeedMin + debtAdd + strainAdd;
}

/**
 * Evaluates a night's sleep quality (0–100) from duration vs. sleep need (60%),
 * sleep efficiency (20%), and restorative Deep+REM stage ratio (20%).
 */
export function calculateSleepAnalysis(
  sessions: StoredSleepRow[],
  baseNeedMin = 450,
  priorSleepDeficitMin = 0,
  priorStrainPct = 0,
): SleepAnalysisResult {
  const sleepNeedMin = calculateSleepNeed(baseNeedMin, priorSleepDeficitMin, priorStrainPct);

  if (sessions.length === 0) {
    return {
      score: null,
      durationMin: 0,
      sleepNeedMin,
      efficiency: 0,
      deepMin: 0,
      lightMin: 0,
      remMin: 0,
      awakeMin: 0,
      restorativePct: 0,
      debtMin: sleepNeedMin,
    };
  }

  const durationMin = sessions.reduce((acc, s) => acc + s.durationMin, 0);
  const deepMin = sessions.reduce((acc, s) => acc + s.deepMin, 0);
  const lightMin = sessions.reduce((acc, s) => acc + s.lightMin, 0);
  const remMin = sessions.reduce((acc, s) => acc + s.remMin, 0);
  const awakeMin = sessions.reduce((acc, s) => acc + s.awakeMin, 0);

  const weightedEff =
    durationMin > 0
      ? Math.round(
          sessions.reduce((acc, s) => acc + s.efficiency * s.durationMin, 0) / durationMin,
        )
      : 0;

  const restorativeMin = deepMin + remMin;
  const stagedMin = deepMin + lightMin + remMin;
  const restorativePct =
    stagedMin > 0
      ? Math.round((restorativeMin / stagedMin) * 100)
      : durationMin > 0
        ? Math.round((restorativeMin / durationMin) * 100)
        : 0;

  // Component 1 (65%): Duration achieved vs Sleep Need (concave exponent penalizes sleep deficit)
  const durationRatio = Math.min(1, durationMin / Math.max(180, sleepNeedMin));
  const durationScore = Math.pow(durationRatio, 1.35) * 100;

  // Component 2 (20%): Restorative Deep (~18% of need) + REM (~22% of need) actual minutes
  const hasStages = restorativeMin > 0;
  const deepScore = Math.min(100, (deepMin / Math.max(1, sleepNeedMin * 0.18)) * 100);
  const remScore = Math.min(100, (remMin / Math.max(1, sleepNeedMin * 0.22)) * 100);
  const stageScore = hasStages ? deepScore * 0.5 + remScore * 0.5 : durationScore;

  // Component 3 (15%): Sleep efficiency (75% -> 0, 98%+ -> 100)
  const efficiencyScore = Math.max(0, Math.min(100, ((weightedEff - 75) / 23) * 100));

  const score = Math.round(
    Math.max(0, Math.min(100, durationScore * 0.65 + stageScore * 0.2 + efficiencyScore * 0.15)),
  );

  return {
    score,
    durationMin,
    sleepNeedMin,
    efficiency: weightedEff,
    deepMin,
    lightMin,
    remMin,
    awakeMin,
    restorativePct,
    debtMin: Math.max(0, sleepNeedMin - durationMin),
  };
}
