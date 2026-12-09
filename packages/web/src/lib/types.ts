export interface BaselineStats {
  mean: number;
  std: number;
  count: number;
}

export interface RecoveryResult {
  score: number | null;
  zone: 'green' | 'yellow' | 'red' | 'calibrating';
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
  points: TrendPoint[];
}

export interface MiStatusResponse {
  connected: boolean;
  userId: string | null;
  region: string | null;
  healthHost: string | null;
  browserLoginUrl: string;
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
