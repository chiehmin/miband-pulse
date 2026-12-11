import { StoredSleepRow } from '../storage/types.js';

export interface SleepAnalysisResult {
  score: number | null;
  hasOvernight: boolean;
  durationMin: number;
  baseSleepNeedMin: number;
  sleepNeedMin: number;
  efficiency: number;
  deepMin: number;
  lightMin: number;
  remMin: number;
  awakeMin: number;
  restorativePct: number;
  debtMin: number;
}

const SPLIT_NIGHT_MAX_GAP_SEC = 3 * 3600;

/**
 * Deduplicates overlapping stored sleep rows (e.g. `sleep` vs `watch_night_sleep` synced across
 * separate runs with slightly shifted `start_time` keys) while merging HRV, avg HR, and stages
 * from overlapping donors into the highest-quality row.
 */
export function dedupeStoredSleepRows(sessions: StoredSleepRow[]): StoredSleepRow[] {
  if (sessions.length <= 1) return [...sessions];
  const sorted = [...sessions].sort((a, b) => a.startTime - b.startTime);
  const clusters: StoredSleepRow[][] = [];

  for (const row of sorted) {
    let matched: StoredSleepRow[] | null = null;
    for (const cluster of clusters) {
      const overlaps = cluster.some((other) => {
        const overlapSec = Math.min(row.endTime, other.endTime) - Math.max(row.startTime, other.startTime);
        if (overlapSec <= 0) return false;
        const minSpan = Math.max(
          1,
          Math.min(row.endTime - row.startTime, other.endTime - other.startTime),
        );
        return overlapSec / minSpan >= 0.5 || Math.abs(row.startTime - other.startTime) <= 300;
      });
      if (overlaps) {
        matched = cluster;
        break;
      }
    }
    if (matched) matched.push(row);
    else clusters.push([row]);
  }

  return clusters
    .map((cluster) => {
      if (cluster.length === 1) return cluster[0];
      const ranked = [...cluster].sort((a, b) => {
        const aHasHrv = a.avgHrvMs != null ? 1 : 0;
        const bHasHrv = b.avgHrvMs != null ? 1 : 0;
        if (aHasHrv !== bHasHrv) return bHasHrv - aHasHrv;
        const aHasStages = a.deepMin + a.lightMin + a.remMin > 0 || a.stages.length > 0 ? 1 : 0;
        const bHasStages = b.deepMin + b.lightMin + b.remMin > 0 || b.stages.length > 0 ? 1 : 0;
        if (aHasStages !== bHasStages) return bHasStages - aHasStages;
        return b.durationMin - a.durationMin;
      });
      const primary = { ...ranked[0] };
      for (let i = 1; i < ranked.length; i++) {
        const donor = ranked[i];
        if (primary.avgHrvMs == null && donor.avgHrvMs != null) primary.avgHrvMs = donor.avgHrvMs;
        if (primary.minHrvMs == null && donor.minHrvMs != null) primary.minHrvMs = donor.minHrvMs;
        if (primary.maxHrvMs == null && donor.maxHrvMs != null) primary.maxHrvMs = donor.maxHrvMs;
        if (primary.avgHr == null && donor.avgHr != null) primary.avgHr = donor.avgHr;
        if (
          primary.deepMin + primary.lightMin + primary.remMin === 0 &&
          donor.deepMin + donor.lightMin + donor.remMin > 0
        ) {
          primary.deepMin = donor.deepMin;
          primary.lightMin = donor.lightMin;
          primary.remMin = donor.remMin;
          primary.awakeMin = donor.awakeMin;
          if (donor.efficiency > 0) primary.efficiency = donor.efficiency;
        }
        if (primary.stages.length === 0 && donor.stages.length > 0) primary.stages = donor.stages;
      }
      return primary;
    })
    .sort((a, b) => a.startTime - b.startTime);
}

/**
 * Groups consecutive sleep segments separated by <= 3 hours into continuous episodes so a
 * split overnight sleep (e.g. 160m + 30m awake + 270m) is evaluated as one overnight sleep
 * rather than discounting the shorter half as a daytime nap.
 */
export function groupSleepEpisodes(sessions: StoredSleepRow[]): StoredSleepRow[][] {
  const deduped = dedupeStoredSleepRows(sessions);
  const episodes: StoredSleepRow[][] = [];
  for (const s of deduped) {
    const lastEp = episodes[episodes.length - 1];
    if (!lastEp) {
      episodes.push([s]);
      continue;
    }
    const lastEnd = Math.max(...lastEp.map((x) => x.endTime));
    if (s.startTime - lastEnd <= SPLIT_NIGHT_MAX_GAP_SEC) {
      lastEp.push(s);
    } else {
      episodes.push([s]);
    }
  }
  return episodes;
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
 * Evaluates a night's sleep quality (0–100) from duration vs. sleep need (70%),
 * restorative Deep+REM stage ratio (22%), and continuity/efficiency (8%) with a
 * duration-anchored cap so short nights are scored realistically.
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
      hasOvernight: false,
      durationMin: 0,
      baseSleepNeedMin: baseNeedMin,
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

  const deduped = dedupeStoredSleepRows(sessions);
  const durationMin = deduped.reduce((acc, s) => acc + s.durationMin, 0);
  const episodes = groupSleepEpisodes(deduped);
  const overnightEpisodes = episodes.filter(
    (ep) => ep.reduce((sum, s) => sum + s.durationMin, 0) >= 180,
  );
  const hasOvernight = overnightEpisodes.length > 0;
  const qualitySessions = hasOvernight ? overnightEpisodes.flat() : deduped;

  const primaryDurationMin = qualitySessions.reduce((acc, s) => acc + s.durationMin, 0);
  const napMin = Math.max(0, durationMin - primaryDurationMin);
  // Naps help trim sleep debt (~35% effective credit) without inflating overnight sleep score to ~98
  const effectiveDurationMin = hasOvernight
    ? primaryDurationMin + Math.round(napMin * 0.35)
    : durationMin;

  const deepMin = qualitySessions.reduce((acc, s) => acc + s.deepMin, 0);
  const lightMin = qualitySessions.reduce((acc, s) => acc + s.lightMin, 0);
  const remMin = qualitySessions.reduce((acc, s) => acc + s.remMin, 0);
  const awakeMin = qualitySessions.reduce((acc, s) => acc + s.awakeMin, 0);

  const weightedEff =
    primaryDurationMin > 0
      ? Math.round(
          qualitySessions.reduce((acc, s) => acc + s.efficiency * s.durationMin, 0) /
            primaryDurationMin,
        )
      : 0;

  const restorativeMin = deepMin + remMin;
  const stagedMin = deepMin + lightMin + remMin;
  const restorativePct =
    stagedMin > 0
      ? Math.round((restorativeMin / stagedMin) * 100)
      : primaryDurationMin > 0
        ? Math.round((restorativeMin / primaryDurationMin) * 100)
        : 0;

  // Nap-only days (no overnight sleep >= 3h) keep `score: null` so they never force a RED Recovery.
  if (!hasOvernight) {
    return {
      score: null,
      hasOvernight: false,
      durationMin,
      baseSleepNeedMin: baseNeedMin,
      sleepNeedMin,
      efficiency: weightedEff,
      deepMin,
      lightMin,
      remMin,
      awakeMin,
      restorativePct,
      debtMin: Math.max(0, sleepNeedMin - Math.round(durationMin * 0.35)),
    };
  }

  // Component 1 (70%): Effective duration achieved vs Sleep Need
  const durationRatio = Math.min(1, effectiveDurationMin / Math.max(180, sleepNeedMin));
  const durationScore = Math.pow(durationRatio, 1.85) * 100;

  // Component 2 (22%): Restorative Deep (~20% of need) + REM (~23% of need)
  // Check `stagedMin > 0` (not `restorativeMin > 0`) so a staged night with 0 Deep/REM scores 0, not 100.
  const hasStages = stagedMin > 0;
  const deepScore = Math.min(100, (deepMin / Math.max(1, sleepNeedMin * 0.2)) * 100);
  const remScore = Math.min(100, (remMin / Math.max(1, sleepNeedMin * 0.23)) * 100);
  const stageScore = hasStages ? deepScore * 0.5 + remScore * 0.5 : durationScore;

  // Component 3 (8%): Continuity & tight efficiency scale (85% -> 0, 100% -> 100).
  // Only penalize prolonged wakefulness (> 20m) so brief awakenings aren't double-counted with efficiency.
  const effBase = Math.max(0, Math.min(100, ((weightedEff - 85) / 15) * 100));
  const awakePenalty = Math.min(25, Math.max(0, awakeMin - 20) * 1.0);
  const continuityScore = Math.max(0, effBase - awakePenalty);

  const rawScore = durationScore * 0.7 + stageScore * 0.22 + continuityScore * 0.08;
  const durationCap = Math.min(100, Math.round(durationRatio * 100 + 2));
  const score = Math.round(Math.max(0, Math.min(durationCap, rawScore)));

  return {
    score,
    hasOvernight: true,
    durationMin,
    baseSleepNeedMin: baseNeedMin,
    sleepNeedMin,
    efficiency: weightedEff,
    deepMin,
    lightMin,
    remMin,
    awakeMin,
    restorativePct,
    debtMin: Math.max(0, sleepNeedMin - effectiveDurationMin),
  };
}
