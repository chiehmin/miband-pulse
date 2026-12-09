import { describe, expect, it } from 'vitest';
import { calculateRecovery } from '../analytics/recovery.js';
import { calculateSleepAnalysis } from '../analytics/sleep.js';
import { calculateDailyStrain } from '../analytics/strain.js';

describe('Physiology Analytics Engine', () => {
  it('computes Banister TRIMP strain accurately and ignores >15m off-wrist gaps', () => {
    const base = 1765200000;
    // 45 minutes of vigorous tempo run at 158 bpm (age 30 -> HRmax 187, RHR 55)
    const workout = Array.from({ length: 45 }, (_, i) => ({
      timestamp: base + i * 60,
      bpm: 158,
    }));
    const strain = calculateDailyStrain(workout, { age: 30, sex: 'male', restingHr: 55 });
    expect(strain.rawTrimp).toBeGreaterThan(75);
    expect(strain.strainPct).toBeGreaterThan(50);
    expect(strain.strainPct).toBeLessThanOrEqual(100);
    expect(strain.strainWhoop).toBeGreaterThan(10);
    expect(strain.zones.zone4).toBeGreaterThanOrEqual(40);

    // Off-wrist 3-hour gap should NOT inflate strain
    const withGap = [
      { timestamp: base, bpm: 155 },
      { timestamp: base + 3 * 3600, bpm: 155 },
    ];
    const gapStrain = calculateDailyStrain(withGap, { age: 30, sex: 'male', restingHr: 55 });
    expect(gapStrain.rawTrimp).toBeLessThan(10);
  });

  it('computes Recovery score from ln(HRV) & RHR Z-scores and handles missing HRV', () => {
    const baselineHrv = [55, 58, 60, 57, 62, 59, 61, 56, 60, 58];
    const baselineRhr = [54, 55, 53, 54, 55, 54, 53, 55, 54, 54];

    const strongDay = calculateRecovery({
      hrvMs: 74,
      restingHrBpm: 50,
      sleepScore: 90,
      baselineHrvValues: baselineHrv,
      baselineRhrValues: baselineRhr,
    });
    expect(strongDay.zone).toBe('green');
    expect(strongDay.score).toBeGreaterThanOrEqual(80);
    expect(strongDay.calibrating).toBe(false);

    const fatiguedDay = calculateRecovery({
      hrvMs: 40,
      restingHrBpm: 62,
      sleepScore: 50,
      baselineHrvValues: baselineHrv,
      baselineRhrValues: baselineRhr,
    });
    expect(fatiguedDay.zone).toBe('red');
    expect(fatiguedDay.score).toBeLessThanOrEqual(35);

    const noHrvDay = calculateRecovery({
      hrvMs: null,
      restingHrBpm: 54,
      sleepScore: 82,
      baselineHrvValues: baselineHrv,
      baselineRhrValues: baselineRhr,
    });
    expect(noHrvDay.score).not.toBeNull();
    expect(noHrvDay.notes).toContain('no_hrv');
  });

  it('computes dynamic sleep need and sleep score', () => {
    const analysis = calculateSleepAnalysis(
      [
        {
          startTime: 1000,
          endTime: 1000 + 8 * 3600,
          date: '2026-12-09',
          durationMin: 465,
          deepMin: 105,
          lightMin: 255,
          remMin: 105,
          awakeMin: 15,
          efficiency: 95,
          stages: [],
          avgHrvMs: 65,
          minHrvMs: 45,
          maxHrvMs: 88,
          hrvAnalysisTimeSec: null,
          avgHr: 53,
        },
      ],
      450,
      30,
      70,
    );
    expect(analysis.sleepNeedMin).toBeGreaterThan(450);
    expect(analysis.score).toBeGreaterThanOrEqual(85);
    expect(analysis.restorativePct).toBeGreaterThanOrEqual(40);
  });
});
