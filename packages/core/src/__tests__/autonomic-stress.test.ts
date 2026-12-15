import { describe, expect, it } from 'vitest';
import {
  type AsyncPulseDataReader,
  buildDailyOverview,
  buildDailyOverviewAsync,
  buildTrends,
  buildTrendsAsync,
  DEFAULT_USER_PROFILE,
  deriveAutonomicStressSamples,
  type HeartRateSample,
  normalizeUserProfilePatch,
  type PulseDataReader,
  resolveDailyStress,
  type StoredSleepRow,
  type StoredWorkoutRow,
  type StressSample,
} from '../index.js';

function make1MinHr(
  startSec: number,
  minutes: number,
  bpmFn: (minuteIdx: number) => number,
): HeartRateSample[] {
  return Array.from({ length: minutes }, (_, i) => ({
    timestamp: startSec + i * 60,
    bpm: Math.round(bpmFn(i)),
  }));
}

describe('Autonomic HR Daytime Stress Engine (#51)', () => {
  const dayStart = Math.floor(Date.parse('2026-12-12T00:00:00+08:00') / 1000);
  const hourTs = (h: number, m = 0) => dayStart + h * 3600 + m * 60;

  it('separates seated relaxation, seated sympathetic stress, and normal walking via p25 floor HR + step compensation', () => {
    const hrSamples: HeartRateSample[] = [
      // 09:00–10:00: Calm seated rest (60 bpm, with one brief 2-min 98 bpm stair spike at 09:20)
      ...make1MinHr(hourTs(9), 60, (m) => (m === 20 || m === 21 ? 98 : 60)),
      // 10:00–11:00: Sustained seated high stress (88–95 bpm, low steps)
      ...make1MinHr(hourTs(10), 60, (m) => 88 + (m % 8)),
      // 11:00–12:00: Brisk everyday walk (~2,000 steps/hr, 80 bpm) — should stay Normal, not High
      ...make1MinHr(hourTs(11), 60, () => 80),
      // 12:00–13:00: Recovery rest (58 bpm)
      ...make1MinHr(hourTs(12), 60, () => 58),
    ];

    const hourlySteps = [
      { ts: hourTs(9), steps: 120 },
      { ts: hourTs(10), steps: 160 },
      { ts: hourTs(11), steps: 2050 },
      { ts: hourTs(12), steps: 40 },
    ];

    const derived = deriveAutonomicStressSamples({
      hrSamples,
      baselineRhrBpm: 51,
      age: 34,
      hourlySteps,
    });

    expect(derived.binMinutes).toBe(15);
    expect(derived.samples.length).toBe(16);

    const byHour = (h: number) =>
      derived.samples.filter((s) => s.timestamp >= hourTs(h) && s.timestamp < hourTs(h + 1));

    // Calm hour stays Relaxed (<30) despite the 2-min 98 bpm spike (p25 rejects brief bursts)
    const calmAvg = byHour(9).reduce((a, s) => a + s.value, 0) / byHour(9).length;
    expect(calmAvg).toBeLessThan(30);

    // Seated 88–95 bpm hour registers clearly Elevated / High (>= 70)
    const stressedAvg = byHour(10).reduce((a, s) => a + s.value, 0) / byHour(10).length;
    expect(stressedAvg).toBeGreaterThanOrEqual(70);

    // 2,050-step walk at 80 bpm is compensated down into Normal (< 58, well below seated stress)
    const walkAvg = byHour(11).reduce((a, s) => a + s.value, 0) / byHour(11).length;
    expect(walkAvg).toBeLessThan(58);
    expect(walkAvg).toBeLessThan(stressedAvg - 20);

    // Afternoon rest drops right back to Relaxed (< 25)
    const restAvg = byHour(12).reduce((a, s) => a + s.value, 0) / byHour(12).length;
    expect(restAvg).toBeLessThan(25);
  });

  it('excludes sleep windows, cross-midnight workout EPOC buffers, and unlogged aerobic exercise', () => {
    const hrSamples: HeartRateSample[] = [
      // 00:00–00:40: Elevated HR (102 bpm) right after yesterday's 23:05–23:55 run (EPOC window!)
      ...make1MinHr(hourTs(0), 40, () => 102),
      // 01:00–07:00: Sleep (52 bpm)
      ...make1MinHr(hourTs(1), 360, () => 52),
      // 09:00–10:00: Normal desk work (70 bpm)
      ...make1MinHr(hourTs(9), 60, () => 70),
      // 17:00–17:45: Unlogged fast run/walk (4,400 steps/hr, HR 148 bpm)
      ...make1MinHr(hourTs(17), 45, () => 148),
      // 17:45–18:00: Immediate post-unlogged-run cooldown (115 bpm) — excluded by 15m vigorous cooldown
      ...make1MinHr(hourTs(17, 45), 15, () => 115),
      // 18:00–19:00: Calm evening (62 bpm)
      ...make1MinHr(hourTs(18), 60, () => 62),
      // Single isolated edge point at 22:05 (should be rejected by minSamples density guard)
      { timestamp: hourTs(22, 5), bpm: 112 },
    ];

    const derived = deriveAutonomicStressSamples({
      hrSamples,
      baselineRhrBpm: 51,
      age: 34,
      sleepIntervals: [{ startTime: hourTs(1), endTime: hourTs(7) }],
      // Yesterday's late workout crossing close to midnight
      workouts: [{ startTime: dayStart - 55 * 60, endTime: dayStart - 5 * 60 }],
      hourlySteps: [
        { ts: hourTs(9), steps: 150 },
        { ts: hourTs(17), steps: 4400 },
        { ts: hourTs(18), steps: 180 },
      ],
    });

    // Only 09:00–10:00 (4 bins) and 18:00–19:00 (4 bins) should survive
    expect(derived.samples.length).toBe(8);
    expect(derived.samples.every((s) => s.timestamp >= hourTs(9) && s.timestamp < hourTs(19))).toBe(
      true,
    );
    expect(derived.samples.some((s) => s.timestamp >= hourTs(17) && s.timestamp < hourTs(18))).toBe(
      false,
    );
    expect(Math.max(...derived.samples.map((s) => s.value))).toBeLessThan(55);
  });

  it('adapts cleanly to 10-minute periodic HR sampling with accurate 30-min bin duration credit', () => {
    const hrSamples: HeartRateSample[] = [];
    for (let m = 0; m < 180; m += 10) {
      hrSamples.push({ timestamp: hourTs(9) + m * 60, bpm: m < 90 ? 60 : 88 });
    }
    const { stress, series } = resolveDailyStress({
      preference: 'autonomic',
      deviceSamples: [],
      hrSamples,
      baselineRhrBpm: 52,
      age: 34,
      hourlySteps: [],
    });

    expect(stress.source).toBe('autonomic');
    expect(series).toHaveLength(6); // 180m / 30m bins
    expect(
      stress.zonesMin.relaxed +
        stress.zonesMin.normal +
        stress.zonesMin.moderate +
        stress.zonesMin.high,
    ).toBe(180);
    expect(stress.highStressMin).toBeGreaterThanOrEqual(60);
    expect(stress.relaxedMin).toBeGreaterThanOrEqual(60);
  });

  it('respects stressSource preference (autonomic default, graceful native fallback, explicit device override)', () => {
    const flatNative: StressSample[] = Array.from({ length: 12 }, (_, i) => ({
      timestamp: hourTs(9) + i * 1800,
      value: 36,
    }));
    const stressedHr = make1MinHr(hourTs(9), 120, () => 86);

    // 1. Default autonomic uses HR instead of flat native 36
    const autoRes = resolveDailyStress({
      preference: 'autonomic',
      deviceSamples: flatNative,
      hrSamples: stressedHr,
      baselineRhrBpm: 51,
      age: 34,
    });
    expect(autoRes.stress.source).toBe('autonomic');
    expect(autoRes.stress.avg).toBeGreaterThan(65);

    // 2. Autonomic gracefully falls back to device when HR is absent
    const fallbackRes = resolveDailyStress({
      preference: 'autonomic',
      deviceSamples: flatNative,
      hrSamples: [],
      baselineRhrBpm: 51,
      age: 34,
    });
    expect(fallbackRes.stress.source).toBe('device');
    expect(fallbackRes.stress.avg).toBe(36);

    // 3. Explicit device override always uses native Xiaomi samples even when HR exists
    const deviceRes = resolveDailyStress({
      preference: 'device',
      deviceSamples: flatNative,
      hrSamples: stressedHr,
      baselineRhrBpm: 51,
      age: 34,
    });
    expect(deviceRes.stress.source).toBe('device');
    expect(deviceRes.stress.avg).toBe(36);

    // 4. normalizeUserProfilePatch validates stressSource cleanly
    expect(DEFAULT_USER_PROFILE.stressSource).toBe('autonomic');
    expect(normalizeUserProfilePatch(DEFAULT_USER_PROFILE, { stressSource: 'device' }).stressSource).toBe(
      'device',
    );
    expect(
      normalizeUserProfilePatch(DEFAULT_USER_PROFILE, {
        stressSource: 'invalid' as unknown as 'autonomic',
      }).stressSource,
    ).toBe('autonomic');
  });

  it('maintains 100% Today <-> Trends and Sync <-> Async parity across autonomic and device modes', async () => {
    const tz = 'Asia/Taipei';
    const targetDate = '2026-12-12';
    const prevDate = '2026-12-11';
    const sleepRows: StoredSleepRow[] = [
      {
        date: targetDate,
        startTime: hourTs(0, 30),
        endTime: hourTs(7, 30),
        durationMin: 400,
        deepMin: 90,
        lightMin: 220,
        remMin: 90,
        awakeMin: 20,
        efficiency: 95,
        stages: [
          { startTime: hourTs(0, 30), endTime: hourTs(3, 15), stage: 3 },
          // Brief 3 AM mid-sleep wake stage — must NOT leak into autonomic daytime stress
          { startTime: hourTs(3, 15), endTime: hourTs(3, 35), stage: 5 },
          { startTime: hourTs(3, 35), endTime: hourTs(7, 30), stage: 2 },
        ],
        avgHrvMs: 58,
        minHrvMs: 42,
        maxHrvMs: 74,
        hrvAnalysisTimeSec: hourTs(7, 30),
        avgHr: 51,
        tzOffsetMin: 480,
      },
    ];
    const workouts: StoredWorkoutRow[] = [
      {
        date: prevDate,
        startTime: dayStart - 50 * 60,
        endTime: dayStart - 10 * 60,
        sportKey: 'outdoor_running',
        category: 'running',
        sportType: 1,
        durationSec: 2400,
        distanceM: 6000,
        calories: 380,
        avgHr: 152,
        maxHr: 168,
        minHr: 120,
        avgPaceSecPerKm: 400,
        maxSpeedKmh: 10,
        steps: 4200,
        avgCadence: 165,
        zonesSec: { warmup: 100, fatBurn: 300, aerobic: 1600, anaerobic: 400, extreme: 0 },
      },
    ];
    const hrSamples: HeartRateSample[] = [
      ...make1MinHr(hourTs(0), 25, () => 104), // cross-midnight EPOC -> excluded
      ...make1MinHr(hourTs(3, 15), 20, () => 86), // mid-sleep wake stage -> excluded by sleep envelope
      ...make1MinHr(hourTs(9), 60, () => 62), // relaxed
      ...make1MinHr(hourTs(10), 60, () => 90), // seated stress
      ...make1MinHr(hourTs(11), 60, () => 79), // walking hour -> step compensated
    ];
    const hourlySteps = [
      { ts: hourTs(9), steps: 80 },
      { ts: hourTs(10), steps: 140 },
      { ts: hourTs(11), steps: 1950 },
    ];
    const deviceStress: StressSample[] = Array.from({ length: 8 }, (_, i) => ({
      timestamp: hourTs(9) + i * 1800,
      value: 36,
    }));

    for (const mode of ['autonomic', 'device'] as const) {
      const profile = { ...DEFAULT_USER_PROFILE, age: 34, stressSource: mode };
      const syncReader: PulseDataReader = {
        getUserProfile: () => profile,
        getSleepSessionsByDateRange: (s, e) => sleepRows.filter((r) => r.date >= s && r.date <= e),
        getRestingHrRange: () => new Map([[targetDate, 51]]),
        getHeartRateByDateRange: (s, e) =>
          targetDate >= s && targetDate <= e ? new Map([[targetDate, hrSamples]]) : new Map(),
        getSpO2ByDateRange: () => new Map(),
        getSpO2SamplesByTimestampRange: () => [],
        getStressByDateRange: (s, e) =>
          targetDate >= s && targetDate <= e ? new Map([[targetDate, deviceStress]]) : new Map(),
        getStepsByDateRange: () => new Map([[targetDate, 5200]]),
        getHourlyStepsByDateRange: (s, e) =>
          targetDate >= s && targetDate <= e ? new Map([[targetDate, hourlySteps]]) : new Map(),
        getCaloriesByDateRange: () => new Map([[targetDate, 320]]),
        getWorkoutsByDateRange: (s, e) => workouts.filter((w) => w.date >= s && w.date <= e),
      };
      const asyncReader: AsyncPulseDataReader = {
        getUserProfile: async () => syncReader.getUserProfile(),
        getSleepSessionsByDateRange: async (s, e) => syncReader.getSleepSessionsByDateRange(s, e),
        getRestingHrRange: async (s, e) => syncReader.getRestingHrRange(s, e),
        getHeartRateByDateRange: async (s, e) => syncReader.getHeartRateByDateRange(s, e),
        getSpO2ByDateRange: async (s, e) => syncReader.getSpO2ByDateRange(s, e),
        getSpO2SamplesByTimestampRange: async (s, e) => syncReader.getSpO2SamplesByTimestampRange(s, e),
        getStressByDateRange: async (s, e) => syncReader.getStressByDateRange!(s, e),
        getStepsByDateRange: async (s, e) => syncReader.getStepsByDateRange(s, e),
        getHourlyStepsByDateRange: async (s, e) => syncReader.getHourlyStepsByDateRange!(s, e),
        getCaloriesByDateRange: async (s, e) => syncReader.getCaloriesByDateRange(s, e),
        getWorkoutsByDateRange: async (s, e) => syncReader.getWorkoutsByDateRange(s, e),
      };

      const todaySync = buildDailyOverview(syncReader, targetDate, tz);
      const todayAsync = await buildDailyOverviewAsync(asyncReader, targetDate, tz);
      expect(todayAsync).toEqual(todaySync);

      const trendsSync = buildTrends(syncReader, 7, targetDate, undefined, tz);
      const trendsAsync = await buildTrendsAsync(asyncReader, 7, targetDate, undefined, tz);
      expect(trendsAsync).toEqual(trendsSync);

      const trendPt = trendsSync.points[trendsSync.points.length - 1];
      expect(todaySync.stress.source).toBe(mode);
      expect(trendsSync.stressSource).toBe(mode);
      expect(trendPt.stressAvg).toBe(todaySync.stress.avg);
      expect(trendPt.highStressMin).toBe(todaySync.stress.highStressMin);

      if (mode === 'autonomic') {
        expect(todaySync.stress.avg).not.toBe(36);
        // 3 AM mid-sleep wake stage & 00:00 EPOC excluded -> first point must be >= 09:00
        expect(todaySync.stressSeries[0].ts).toBeGreaterThanOrEqual(hourTs(9));
      } else {
        expect(todaySync.stress.avg).toBe(36);
      }
    }
  });
});
