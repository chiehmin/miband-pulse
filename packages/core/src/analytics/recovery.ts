export interface BaselineStats {
  mean: number;
  std: number;
  count: number;
}

export interface RecoveryInput {
  hrvMs: number | null;
  restingHrBpm: number | null;
  sleepScore: number | null;
  spo2Avg?: number | null;
  baselineHrvValues: number[];
  baselineRhrValues: number[];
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

export function computeStats(values: number[], minStd: number): BaselineStats | null {
  if (values.length === 0) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance =
    values.length > 1
      ? values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (values.length - 1)
      : minStd ** 2;
  return {
    mean,
    std: Math.max(minStd, Math.sqrt(variance)),
    count: values.length,
  };
}

/**
 * Maps a Z-score to a 0–100 recovery sub-score where z=0 -> 70, z=+1.5 -> ~96, z=-1.5 -> ~34.
 */
function zScoreToSubScore(z: number): number {
  const clamped = Math.max(-2.5, Math.min(2.5, z));
  // Smooth sigmoid-like mapping centered at 70 when at personal baseline
  const score = 70 + clamped * 19;
  return Math.round(Math.max(5, Math.min(100, score)));
}

/**
 * Calculates daily Recovery (0–100) using rolling 30–60 day personal baselines:
 *   - Overnight ln(HRV) Z-score (weight 45%)
 *   - Resting Heart Rate inverted Z-score (weight 30%)
 *   - Sleep performance score (weight 25%)
 *
 * Gracefully renormalizes weights when HRV or RHR is absent for a given day.
 */
export function calculateRecovery(input: RecoveryInput): RecoveryResult {
  const notes: string[] = [];

  // HRV baseline in log-space (Plews / Buchheit lnRMSSD method)
  const validHrv = input.baselineHrvValues.filter((v) => v >= 5 && v <= 300);
  const validRhr = input.baselineRhrValues.filter((v) => v >= 30 && v <= 130);

  const rawHrvStats = computeStats(validHrv, 5);
  const lnHrvStats = computeStats(
    validHrv.map((v) => Math.log(v)),
    0.12,
  );
  const rhrStats = computeStats(validRhr, 2.5);

  const calibrating =
    (validHrv.length > 0 && validHrv.length < 7) ||
    (validHrv.length === 0 && validRhr.length < 7);

  let hrvComponent: number | null = null;
  let hrvDeltaPct: number | null = null;
  if (input.hrvMs != null && input.hrvMs >= 5) {
    if (lnHrvStats && rawHrvStats) {
      const z = (Math.log(input.hrvMs) - lnHrvStats.mean) / lnHrvStats.std;
      hrvComponent = zScoreToSubScore(z);
      hrvDeltaPct = Math.round(((input.hrvMs - rawHrvStats.mean) / rawHrvStats.mean) * 100);
    } else {
      // First-day fallback before baseline exists
      hrvComponent = 70;
    }
  } else {
    notes.push('no_hrv');
  }

  let rhrComponent: number | null = null;
  let rhrDeltaBpm: number | null = null;
  if (input.restingHrBpm != null && input.restingHrBpm >= 30) {
    if (rhrStats) {
      // Lower RHR than baseline = better recovery (inverted Z-score)
      const z = (rhrStats.mean - input.restingHrBpm) / rhrStats.std;
      rhrComponent = zScoreToSubScore(z);
      rhrDeltaBpm = Math.round((input.restingHrBpm - rhrStats.mean) * 10) / 10;
    } else {
      rhrComponent = 70;
    }
  }

  const sleepComponent = input.sleepScore;

  // Weighted combination with dynamic renormalization
  const weighted: Array<{ score: number; weight: number }> = [];
  if (hrvComponent != null) weighted.push({ score: hrvComponent, weight: 0.45 });
  if (rhrComponent != null) weighted.push({ score: rhrComponent, weight: 0.3 });
  if (sleepComponent != null) weighted.push({ score: sleepComponent, weight: 0.25 });

  if (weighted.length === 0) {
    notes.push('awaiting_sleep');
    return {
      score: null,
      zone: 'pending',
      calibrating,
      hrvComponent,
      rhrComponent,
      sleepComponent,
      hrvBaseline: rawHrvStats
        ? {
            mean: Math.round(rawHrvStats.mean * 10) / 10,
            std: Math.round(rawHrvStats.std * 10) / 10,
            count: rawHrvStats.count,
          }
        : null,
      rhrBaseline: rhrStats
        ? {
            mean: Math.round(rhrStats.mean * 10) / 10,
            std: Math.round(rhrStats.std * 10) / 10,
            count: rhrStats.count,
          }
        : null,
      hrvDeltaPct,
      rhrDeltaBpm,
      spo2Penalty: 0,
      notes,
    };
  }

  const totalWeight = weighted.reduce((acc, w) => acc + w.weight, 0);
  let score = weighted.reduce((acc, w) => acc + w.score * (w.weight / totalWeight), 0);

  // Subtle penalty if overnight SpO2 drops abnormally (< 94%)
  let spo2Penalty = 0;
  if (input.spo2Avg != null && input.spo2Avg > 0 && input.spo2Avg < 94) {
    spo2Penalty = Math.min(15, Math.round((94 - input.spo2Avg) * 5));
    score -= spo2Penalty;
    notes.push('low_spo2');
  }

  const finalScore = Math.round(Math.max(1, Math.min(100, score)));
  const zone: RecoveryResult['zone'] =
    finalScore >= 67 ? 'green' : finalScore >= 34 ? 'yellow' : 'red';

  return {
    score: finalScore,
    zone,
    calibrating,
    hrvComponent,
    rhrComponent,
    sleepComponent,
    hrvBaseline: rawHrvStats
      ? {
          mean: Math.round(rawHrvStats.mean * 10) / 10,
          std: Math.round(rawHrvStats.std * 10) / 10,
          count: rawHrvStats.count,
        }
      : null,
    rhrBaseline: rhrStats
      ? {
          mean: Math.round(rhrStats.mean * 10) / 10,
          std: Math.round(rhrStats.std * 10) / 10,
          count: rhrStats.count,
        }
      : null,
    hrvDeltaPct,
    rhrDeltaBpm,
    spo2Penalty,
    notes,
  };
}
