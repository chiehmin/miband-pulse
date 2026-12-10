export interface BaselineStats {
  mean: number;
  std: number;
  count: number;
}

export interface RecoveryResult {
  score: number | null;
  zone: 'green' | 'yellow' | 'red' | 'calibrating' | 'pending';
  calibrating: boolean;
  hrvComponent: number | null;
  rhrComponent: number | null;
  sleepComponent: number | null;
  hrvBaseline: BaselineStats | null;
  rhrBaseline: BaselineStats | null;
  hrvDeltaPct: number | null;
  rhrDeltaBpm: number | null;
  spo2Penalty: number;
  notes: string[];
}

export interface HrZonesMinutes {
  zone1: number;
  zone2: number;
  zone3: number;
  zone4: number;
  zone5: number;
}

export interface StrainResult {
  strainPct: number;
  strainWhoop: number;
  rawTrimp: number;
  maxHrUsed: number;
  restingHrUsed: number;
  peakBpm: number | null;
  avgBpm: number | null;
  sampleCount: number;
  zones: HrZonesMinutes;
}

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

export type TrainingLoadStatus =
  | 'calibrating'
  | 'undertraining'
  | 'maintaining'
  | 'productive'
  | 'overreaching';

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
  minWhoop: number;
  maxWhoop: number;
  currentPct: number;
  progressStatus: 'below' | 'in_zone' | 'above';
  loadAdjustment: 'none' | 'boost' | 'capped';
  adviceCode: TargetAdviceCode;
}

export interface SleepStage {
  startTime: number;
  endTime: number;
  stage: number;
}

export interface SyncStatusInfo {
  lastSyncAt: number | null;
  lastSyncStatus: 'idle' | 'syncing' | 'ok' | 'error';
  lastSyncError: string | null;
  lastCounts: {
    heartRate: number;
    restingHr: number;
    sleep: number;
    spo2: number;
    steps: number;
  } | null;
}

export interface DailyOverview {
  date: string;
  recovery: RecoveryResult;
  strain: StrainResult;
  sleep: SleepAnalysisResult;
  targetStrain?: TargetStrainGuidance;
  trainingLoad?: TrainingLoadSummary;
  hrvMs: number | null;
  hrvRange: { min: number; max: number } | null;
  restingHrBpm: number | null;
  spo2Avg: number | null;
  steps: number;
  sleepStages: SleepStage[];
  sleepWindow: { startTime: number; endTime: number } | null;
  heartRateSeries: Array<{ ts: number; bpm: number }>;
  miConnected?: boolean;
  syncStatus?: SyncStatusInfo;
  syncing?: boolean;
}

export interface TrendPoint {
  date: string;
  recoveryScore: number | null;
  recoveryZone: RecoveryResult['zone'];
  strainPct: number;
  strainWhoop: number;
  rawTrimp?: number;
  aerobicMin?: number;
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
  trainingLoad?: TrainingLoadSummary;
  points: TrendPoint[];
}

export interface MiStatusResponse {
  connected: boolean;
  userId: string | null;
  region: string | null;
  healthHost: string | null;
  syncing: boolean;
  syncStatus: SyncStatusInfo;
}

export interface UserProfileSettings {
  age: number;
  sex: 'male' | 'female' | 'other';
  customMaxHr: number | null;
  baseSleepNeedMin: number;
  syncIntervalMinutes: number;
  language: 'zh-TW' | 'en';
}

export type UserRole = 'admin' | 'member';

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  createdAt: number;
  hasPassword: boolean;
}

export interface FamilyMemberSummary extends AuthUser {
  miConnected: boolean;
  lastSyncAt: number | null;
}

export interface AccountInfoResponse {
  user: AuthUser;
  personalApiToken: string;
  authRequired: boolean;
}
