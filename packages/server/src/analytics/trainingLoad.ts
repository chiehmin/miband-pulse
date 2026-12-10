import { RecoveryResult } from './recovery.js';

export type TrainingLoadStatus =
  | 'calibrating'
  | 'undertraining'
  | 'maintaining'
  | 'productive'
  | 'overreaching';

export interface DailyLoadEntry {
  date: string;
  rawTrimp: number;
  strainPct: number;
  aerobicMin: number;
  hasHrData: boolean;
  isPartialDay?: boolean;
}

export interface TrainingLoadSummary {
  acuteTrimp7d: number;
  chronicTrimp28d: number;
  acwr: number | null;
  status: TrainingLoadStatus;
  activeSpanDays: number;
  calibrating: boolean;
  weeklyTrimpTotal: number;
  weeklyAerobicMin: number;
  weeklyAerobicGoalMin: number;
}

export type TargetAdviceCode =
  | 'green_push'
  | 'green_boost'
  | 'yellow_steady'
  | 'red_recover'
  | 'capped_overreach'
  | 'in_zone_done'
  | 'above_target'
  | 'calibrating_moderate'
  | 'awaiting_sleep';

export interface TargetStrainGuidance {
  minPct: number;
  maxPct: number;
  minIndex: number;
  maxIndex: number;
  currentPct: number;
  progressStatus: 'below' | 'in_zone' | 'above';
  loadAdjustment: 'none' | 'boost' | 'capped';
  adviceCode: TargetAdviceCode;
}

const WEEKLY_AEROBIC_GOAL_MIN = 150;

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * Computes 7-day acute vs. 28-day chronic Banister TRIMP balance (ACWR)
 * plus weekly Zone 2–3 aerobic fat-burn minutes.
 */
export function calculateTrainingLoad(entries: DailyLoadEntry[]): TrainingLoadSummary {
  const firstActiveIdx = entries.findIndex((e) => e.hasHrData);
  if (firstActiveIdx === -1) {
    return {
      acuteTrimp7d: 0,
      chronicTrimp28d: 0,
      acwr: null,
      status: 'calibrating',
      activeSpanDays: 0,
      calibrating: true,
      weeklyTrimpTotal: 0,
      weeklyAerobicMin: 0,
      weeklyAerobicGoalMin: WEEKLY_AEROBIC_GOAL_MIN,
    };
  }

  const activeSlice = entries.slice(firstActiveIdx);
  const activeSpanDays = activeSlice.length;
  const acuteSlice = activeSlice.slice(-Math.min(7, activeSpanDays));

  const lastIsPartial = activeSlice[activeSlice.length - 1]?.isPartialDay === true && activeSpanDays > 7;
  const acuteSum = acuteSlice.reduce((sum, e) => sum + e.rawTrimp, 0);
  const chronicSum = activeSlice.reduce((sum, e) => sum + e.rawTrimp, 0);

  let acuteTrimp7d = round1(acuteSum / acuteSlice.length);
  let chronicTrimp28d = round1(chronicSum / activeSpanDays);
  if (lastIsPartial) {
    const completedSlice = activeSlice.slice(0, -1);
    const completedAcute = completedSlice.slice(-7);
    const completedAcuteAvg =
      completedAcute.reduce((sum, e) => sum + e.rawTrimp, 0) / completedAcute.length;
    const completedChronicAvg =
      completedSlice.reduce((sum, e) => sum + e.rawTrimp, 0) / completedSlice.length;
    acuteTrimp7d = round1(Math.max(completedAcuteAvg, acuteSum / acuteSlice.length));
    chronicTrimp28d = round1(Math.max(completedChronicAvg, chronicSum / activeSpanDays));
  }
  const weeklyTrimpTotal = round1(acuteSum);
  const weeklyAerobicMin = Math.round(acuteSlice.reduce((sum, e) => sum + e.aerobicMin, 0));

  const acwr =
    activeSpanDays >= 7 ? round2(acuteTrimp7d / Math.max(8, chronicTrimp28d)) : null;

  let status: TrainingLoadStatus;
  if (activeSpanDays < 7 || acwr == null) {
    status = 'calibrating';
  } else if (acwr > 1.35 && acuteTrimp7d >= 20) {
    status = 'overreaching';
  } else if (acwr < 0.8 || acuteTrimp7d < 12) {
    status = 'undertraining';
  } else if (acwr >= 1.0) {
    status = 'productive';
  } else {
    status = 'maintaining';
  }

  return {
    acuteTrimp7d,
    chronicTrimp28d,
    acwr,
    status,
    activeSpanDays,
    calibrating: activeSpanDays < 14,
    weeklyTrimpTotal,
    weeklyAerobicMin,
    weeklyAerobicGoalMin: WEEKLY_AEROBIC_GOAL_MIN,
  };
}

/**
 * Recommends a daily cardiovascular Strain target band based on overnight Recovery
 * and 7d/28d Training Load guardrails (nudging Zone 2 fat-burn runs when ready).
 */
export function calculateTargetStrain(input: {
  recoveryScore: number | null;
  recoveryZone: RecoveryResult['zone'];
  currentStrainPct: number;
  trainingLoad: TrainingLoadSummary;
}): TargetStrainGuidance {
  const { recoveryScore, recoveryZone, currentStrainPct, trainingLoad } = input;

  let minPct: number;
  let maxPct: number;

  if (recoveryZone === 'green') {
    if (recoveryScore != null && recoveryScore >= 85) {
      minPct = 55;
      maxPct = 75;
    } else {
      minPct = 50;
      maxPct = 70;
    }
  } else if (recoveryZone === 'yellow') {
    minPct = 30;
    maxPct = 50;
  } else if (recoveryZone === 'red') {
    minPct = 0;
    maxPct = 25;
  } else {
    minPct = 35;
    maxPct = 55;
  }

  let loadAdjustment: 'none' | 'boost' | 'capped' = 'none';
  if (trainingLoad.status === 'overreaching' && recoveryZone !== 'red') {
    minPct = Math.max(0, minPct - 10);
    maxPct = Math.max(15, maxPct - 10);
    loadAdjustment = 'capped';
  } else if (trainingLoad.status === 'undertraining' && recoveryZone === 'green') {
    loadAdjustment = 'boost';
  }

  const progressStatus: 'below' | 'in_zone' | 'above' =
    currentStrainPct < minPct ? 'below' : currentStrainPct > maxPct ? 'above' : 'in_zone';

  let adviceCode: TargetAdviceCode;
  if (progressStatus === 'above') {
    adviceCode = 'above_target';
  } else if (progressStatus === 'in_zone' && recoveryZone !== 'red') {
    adviceCode = 'in_zone_done';
  } else if (recoveryZone === 'red') {
    adviceCode = 'red_recover';
  } else if (loadAdjustment === 'capped') {
    adviceCode = 'capped_overreach';
  } else if (recoveryZone === 'green' && loadAdjustment === 'boost') {
    adviceCode = 'green_boost';
  } else if (recoveryZone === 'green') {
    adviceCode = 'green_push';
  } else if (recoveryZone === 'yellow') {
    adviceCode = 'yellow_steady';
  } else if (recoveryZone === 'pending') {
    adviceCode = 'awaiting_sleep';
  } else {
    adviceCode = 'calibrating_moderate';
  }

  return {
    minPct,
    maxPct,
    minIndex: round1((minPct / 100) * 21),
    maxIndex: round1((maxPct / 100) * 21),
    currentPct: currentStrainPct,
    progressStatus,
    loadAdjustment,
    adviceCode,
  };
}
