import { describe, expect, it } from 'vitest';
import { calculateCardioFitness } from '../analytics/fitness.js';
import { calculateRecovery } from '../analytics/recovery.js';
import { calculateSleepAnalysis } from '../analytics/sleep.js';
import { calculateDailyStrain } from '../analytics/strain.js';
import {
  calculateTargetStrain,
  calculateTrainingLoad,
  DailyLoadEntry,
} from '../analytics/trainingLoad.js';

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
    expect(strain.strainIndex).toBeGreaterThan(10);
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

  it('computes 7d vs 28d training load (ACWR) and protects short histories', () => {
    const mk = (days: number, trimp: number, aerobicMin = 30, hasHrData = true): DailyLoadEntry[] =>
      Array.from({ length: days }, (_, i) => ({
        date: `2026-11-${String(i + 1).padStart(2, '0')}`,
        rawTrimp: trimp,
        strainPct: Math.min(100, Math.round(trimp)),
        aerobicMin,
        hasHrData,
      }));

    // 5 days of leading unsynced history + 7 days of steady fat-burn jogs
    const shortHistory = [...mk(5, 0, 0, false), ...mk(7, 45, 35, true)];
    const shortRes = calculateTrainingLoad(shortHistory);
    expect(shortRes.activeSpanDays).toBe(7);
    expect(shortRes.acuteTrimp7d).toBe(45);
    expect(shortRes.chronicTrimp28d).toBe(45);
    expect(shortRes.acwr).toBe(1);
    expect(shortRes.status).toBe('productive');
    expect(shortRes.weeklyAerobicMin).toBe(245);

    // 21 days at 50 TRIMP -> 7 days dropped to 15 TRIMP (undertraining)
    const under = [...mk(21, 50, 30), ...mk(7, 15, 10)];
    const underRes = calculateTrainingLoad(under);
    expect(underRes.status).toBe('undertraining');
    expect(underRes.acwr).toBeLessThan(0.8);

    // 21 days at 25 TRIMP -> 7 days spiked to 75 TRIMP (overreaching)
    const over = [...mk(21, 25, 15), ...mk(7, 75, 45)];
    const overRes = calculateTrainingLoad(over);
    expect(overRes.status).toBe('overreaching');
    expect(overRes.acwr).toBeGreaterThan(1.35);
  });

  it('computes Recovery-guided Target Strain and reacts to overreaching / progress', () => {
    const prodLoad = calculateTrainingLoad(
      Array.from({ length: 14 }, (_, i) => ({
        date: `2026-11-${String(i + 1).padStart(2, '0')}`,
        rawTrimp: 45,
        strainPct: 42,
        aerobicMin: 30,
        hasHrData: true,
      })),
    );
    const underLoad = { ...prodLoad, status: 'undertraining' as const };
    const overLoad = { ...prodLoad, status: 'overreaching' as const };

    const greenUnder = calculateTargetStrain({
      recoveryScore: 80,
      recoveryZone: 'green',
      currentStrainPct: 15,
      trainingLoad: underLoad,
    });
    expect(greenUnder.minPct).toBe(50);
    expect(greenUnder.maxPct).toBe(70);
    expect(greenUnder.loadAdjustment).toBe('boost');
    expect(greenUnder.adviceCode).toBe('green_boost');
    expect(greenUnder.progressStatus).toBe('below');

    const redDay = calculateTargetStrain({
      recoveryScore: 22,
      recoveryZone: 'red',
      currentStrainPct: 12,
      trainingLoad: prodLoad,
    });
    expect(redDay.maxPct).toBe(25);
    expect(redDay.adviceCode).toBe('red_recover');

    const capped = calculateTargetStrain({
      recoveryScore: 76,
      recoveryZone: 'green',
      currentStrainPct: 20,
      trainingLoad: overLoad,
    });
    expect(capped.loadAdjustment).toBe('capped');
    expect(capped.maxPct).toBe(60);
    expect(capped.adviceCode).toBe('capped_overreach');

    const done = calculateTargetStrain({
      recoveryScore: 78,
      recoveryZone: 'green',
      currentStrainPct: 62,
      trainingLoad: prodLoad,
    });
    expect(done.progressStatus).toBe('in_zone');
    expect(done.adviceCode).toBe('in_zone_done');
  });

  it('distinguishes awaiting-sleep (pending) from baseline calibrating', () => {
    const baselineHrv = [55, 58, 60, 57, 62, 59, 61, 56, 60, 58];
    const baselineRhr = [54, 55, 53, 54, 55, 54, 53, 55, 54, 54];

    const pendingDay = calculateRecovery({
      hrvMs: null,
      restingHrBpm: null,
      sleepScore: null,
      baselineHrvValues: baselineHrv,
      baselineRhrValues: baselineRhr,
    });
    expect(pendingDay.score).toBeNull();
    expect(pendingDay.zone).toBe('pending');
    expect(pendingDay.calibrating).toBe(false);
    expect(pendingDay.notes).toContain('awaiting_sleep');

    const load = calculateTrainingLoad([]);
    const guidance = calculateTargetStrain({
      recoveryScore: pendingDay.score,
      recoveryZone: pendingDay.zone,
      currentStrainPct: 7,
      trainingLoad: load,
    });
    expect(guidance.adviceCode).toBe('awaiting_sleep');
  });

  it('prevents sedentary desk HR noise from inflating daily strain and calibrates short vs full sleep', () => {
    const base = 1765200000;
    // 300 minutes of light office/desk HR ~88 bpm (age 30 -> HRmax 187, RHR 50 -> %HRR ~0.28)
    const deskSamples = Array.from({ length: 300 }, (_, i) => ({
      timestamp: base + i * 60,
      bpm: 88,
    }));
    const deskStrain = calculateDailyStrain(deskSamples, {
      age: 30,
      sex: 'male',
      restingHr: 50,
    });
    expect(deskStrain.strainPct).toBeLessThan(25);

    // 6h 10m short sleep (370m vs 450m need) should score realistically (~75-82%), NOT ~88%+
    const shortSleep = calculateSleepAnalysis(
      [
        {
          startTime: 1000,
          endTime: 1000 + 370 * 60,
          date: '2026-12-10',
          durationMin: 370,
          deepMin: 62,
          lightMin: 223,
          remMin: 85,
          awakeMin: 0,
          efficiency: 95,
          stages: [],
          avgHrvMs: 36,
          minHrvMs: 28,
          maxHrvMs: 48,
          hrvAnalysisTimeSec: null,
          avgHr: 58,
        },
      ],
      450,
    );
    expect(shortSleep.score).toBeGreaterThanOrEqual(70);
    expect(shortSleep.score).toBeLessThanOrEqual(82);

    // 5h 26m very short night vs 7h30m goal should stay realistically low (< 63), even with 98% Mi efficiency
    const veryShort = calculateSleepAnalysis(
      [
        {
          startTime: 1000,
          endTime: 1000 + 326 * 60,
          date: '2026-12-02',
          durationMin: 326,
          deepMin: 31,
          lightMin: 228,
          remMin: 67,
          awakeMin: 1,
          efficiency: 98,
          stages: [],
          avgHrvMs: null,
          minHrvMs: null,
          maxHrvMs: null,
          hrvAnalysisTimeSec: null,
          avgHr: 56,
        },
      ],
      450,
    );
    expect(veryShort.score).toBeLessThan(63);

    // A short 21m nap alongside a 6h57m night should not artificially boost the overnight score above 92
    const nightWithNap = calculateSleepAnalysis(
      [
        {
          startTime: 1000,
          endTime: 1000 + 417 * 60,
          date: '2026-12-09',
          durationMin: 417,
          deepMin: 82,
          lightMin: 220,
          remMin: 115,
          awakeMin: 0,
          efficiency: 98,
          stages: [],
          avgHrvMs: 42,
          minHrvMs: null,
          maxHrvMs: null,
          hrvAnalysisTimeSec: null,
          avgHr: 56,
        },
        {
          startTime: 50000,
          endTime: 50000 + 21 * 60,
          date: '2026-12-09',
          durationMin: 21,
          deepMin: 0,
          lightMin: 0,
          remMin: 0,
          awakeMin: 0,
          efficiency: 100,
          stages: [],
          avgHrvMs: null,
          minHrvMs: null,
          maxHrvMs: null,
          hrvAnalysisTimeSec: null,
          avgHr: null,
        },
      ],
      450,
    );
    expect(nightWithNap.score).toBeLessThanOrEqual(92);
    expect(nightWithNap.baseSleepNeedMin).toBe(450);

    // Partial today does not drag down 7-day acute load before the user works out
    const withPartialToday: DailyLoadEntry[] = [
      ...Array.from({ length: 8 }, (_, i) => ({
        date: `2026-12-0${i + 1}`,
        rawTrimp: 50,
        strainPct: 50,
        aerobicMin: 30,
        hasHrData: true,
      })),
      {
        date: '2026-12-09',
        rawTrimp: 3,
        strainPct: 7,
        aerobicMin: 5,
        hasHrData: true,
        isPartialDay: true,
      },
    ];
    const loadRes = calculateTrainingLoad(withPartialToday);
    expect(loadRes.acuteTrimp7d).toBe(50);
  });

  it('estimates VO2 max and Fitness Age from resting HR ratio and running calibration', () => {
    const insufficient = calculateCardioFitness({
      age: 35,
      sex: 'male',
      restingHrBaseline: null,
      workouts: [],
    });
    expect(insufficient.method).toBe('insufficient');
    expect(insufficient.vo2Max).toBeNull();
    expect(insufficient.fitnessAge).toBeNull();
    expect(insufficient.normRange.fairMin).toBeLessThan(insufficient.normRange.goodMin);
    expect(insufficient.normRange.goodMin).toBeLessThan(insufficient.normRange.normMid);
    expect(insufficient.normRange.normMid).toBeLessThan(insufficient.normRange.excellentMin);
    expect(insufficient.normRange.excellentMin).toBeLessThan(insufficient.normRange.superiorMin);

    // Uth HR ratio mode (HRmax = 184, RHR = 52 -> ~54.1 -> capped/realistic superior fitness)
    const hrRatio = calculateCardioFitness({
      age: 35,
      sex: 'male',
      restingHrBaseline: 56,
      workouts: [],
    });
    expect(hrRatio.method).toBe('hr_ratio');
    expect(hrRatio.vo2Max).toBeGreaterThan(45);
    expect(hrRatio.fitnessAge).toBeLessThan(35);
    expect(hrRatio.ageDelta).toBeLessThan(0);

    // Running-calibrated mode using ACSM pace + %HRR
    const runCalibrated = calculateCardioFitness({
      age: 35,
      sex: 'male',
      restingHrBaseline: 52,
      workouts: [
        {
          startTime: 1796030688,
          endTime: 1796032377,
          sportKey: 'outdoor_running',
          category: 'running',
          sportType: 1,
          durationSec: 1800,
          distanceM: 5000,
          calories: 420,
          avgHr: 152,
          maxHr: 168,
          minHr: 118,
          avgPaceSecPerKm: 360,
          maxSpeedKmh: 12.1,
          steps: 4500,
          avgCadence: 150,
          zonesSec: { warmup: 60, fatBurn: 300, aerobic: 840, anaerobic: 600, extreme: 0 },
        },
      ],
    });
    expect(runCalibrated.method).toBe('running_calibrated');
    expect(runCalibrated.calibratedRunsCount).toBe(1);
    expect(runCalibrated.vo2Max).toBeGreaterThan(40);
    expect(runCalibrated.vo2Max).toBeLessThan(65);
    expect(runCalibrated.rating).toBeTruthy();
  });
});
