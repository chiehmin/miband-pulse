import { describe, expect, it } from 'vitest';
import {
  aggregateVo2MaxEwma,
  buildCardioFitnessSeries,
  buildTrends,
  buildTrendsAsync,
  DEFAULT_USER_PROFILE,
  type PulseDataReader,
  shiftIsoDate,
  type StoredWorkoutRow,
} from '../index.js';

function makeRun(
  date: string,
  opts: {
    startHour?: number;
    distanceM?: number;
    durationSec?: number;
    avgHr?: number;
    sportKey?: string;
    category?: string;
    elevationGainM?: number | null;
    elevationLossM?: number | null;
  } = {},
): StoredWorkoutRow {
  const startHour = opts.startHour ?? 18;
  const startTime = Math.floor(Date.parse(`${date}T${String(startHour).padStart(2, '0')}:00:00Z`) / 1000);
  const durationSec = opts.durationSec ?? 1800;
  const distanceM = opts.distanceM ?? 5400;
  return {
    startTime,
    endTime: startTime + durationSec,
    date,
    sportKey: opts.sportKey ?? 'outdoor_running',
    category: opts.category ?? 'running',
    sportType: 1,
    durationSec,
    distanceM,
    calories: 360,
    avgHr: opts.avgHr ?? 150,
    maxHr: (opts.avgHr ?? 150) + 15,
    minHr: 118,
    avgPaceSecPerKm: Math.round(durationSec / (distanceM / 1000)),
    maxSpeedKmh: 14,
    steps: 5100,
    avgCadence: 172,
    zonesSec: { warmup: 120, fatBurn: 240, aerobic: 1080, anaerobic: 300, extreme: 60 },
    elevationGainM: opts.elevationGainM ?? 18,
    elevationLossM: opts.elevationLossM ?? 16,
  };
}

function makeWalk(date: string, avgHr = 116): StoredWorkoutRow {
  const startTime = Math.floor(Date.parse(`${date}T08:00:00Z`) / 1000);
  const durationSec = 1800;
  const distanceM = 3000; // 100 m/min = 6.0 km/h
  return {
    startTime,
    endTime: startTime + durationSec,
    date,
    sportKey: 'outdoor_walking',
    category: 'walking',
    sportType: 3,
    durationSec,
    distanceM,
    calories: 180,
    avgHr,
    maxHr: avgHr + 12,
    minHr: 92,
    avgPaceSecPerKm: 600,
    maxSpeedKmh: 6.8,
    steps: 3600,
    avgCadence: 120,
    zonesSec: { warmup: 400, fatBurn: 1100, aerobic: 300, anaerobic: 0, extreme: 0 },
    elevationGainM: 12,
    elevationLossM: 10,
  };
}

describe('buildCardioFitnessSeries (Issue #11)', () => {
  it('computes chronological VO2 max, clamped EWMA smoothing, and running aerobic efficiency (m/beat)', () => {
    const endDate = '2026-12-20';
    // 4 progressive flat runs: faster distance & lower HR over time
    const workouts: StoredWorkoutRow[] = [
      // Seed run before rangeStart to verify EWMA continuity across window edge
      makeRun('2026-11-10', { distanceM: 5000, durationSec: 1800, avgHr: 154 }),
      makeRun('2026-12-01', { distanceM: 5200, durationSec: 1800, avgHr: 152 }),
      makeRun('2026-12-08', { distanceM: 5400, durationSec: 1800, avgHr: 149 }),
      makeRun('2026-12-15', { distanceM: 5600, durationSec: 1800, avgHr: 146 }),
      // Non-qualifying sessions that MUST be excluded:
      makeRun('2026-12-10', { distanceM: 5400, durationSec: 1800, avgHr: 155, elevationGainM: 250, elevationLossM: 245 }),
      makeRun('2026-12-11', { distanceM: 5400, durationSec: 1800, avgHr: 148, sportKey: 'indoor_running' }),
      makeRun('2026-12-12', { distanceM: 1200, durationSec: 480, avgHr: 148 }),
      makeWalk('2026-12-13', 114),
    ];

    const series = buildCardioFitnessSeries({
      age: 32,
      sex: 'male',
      weightKg: 72,
      workouts,
      resolveRhrForDate: () => 52,
      rangeStart: '2026-11-21',
      endDate,
      preferredMethod: 'running_calibrated',
    });

    expect(series.map((p) => p.date)).toEqual(['2026-12-01', '2026-12-08', '2026-12-15']);
    expect(series.every((p) => p.method === 'running_calibrated')).toBe(true);

    // Aerobic efficiency = speed (m/min) / avgHr (bpm) in m/beat
    // 2026-12-01: (5200/30) / 152 = 173.333 / 152 = 1.14 m/beat
    // 2026-12-15: (5600/30) / 146 = 186.667 / 146 = 1.28 m/beat
    expect(series[0].aerobicEfficiency).toBeCloseTo(1.14, 2);
    expect(series[2].aerobicEfficiency).toBeCloseTo(1.28, 2);
    expect(series[2].aerobicEfficiency).toBeGreaterThan(series[0].aerobicEfficiency);
    expect(series[2].estimatedVo2).toBeGreaterThan(series[0].estimatedVo2);
    expect(series[2].smoothedVo2).toBeGreaterThan(series[0].smoothedVo2);

    // Verify EWMA continuity against aggregateVo2MaxEwma across all 4 chronological runs
    const fullSeries = buildCardioFitnessSeries({
      age: 32,
      sex: 'male',
      weightKg: 72,
      workouts,
      resolveRhrForDate: () => 52,
      rangeStart: '2026-11-01',
      endDate,
      preferredMethod: 'running_calibrated',
    });
    expect(fullSeries).toHaveLength(4);
    const expectedLastEwma =
      Math.round(aggregateVo2MaxEwma(fullSeries.map((p) => p.estimatedVo2)) * 10) / 10;
    expect(series[series.length - 1].smoothedVo2).toBe(expectedLastEwma);
  });

  it('supports brisk-walk calibrated series when no qualifying runs exist', () => {
    const walks: StoredWorkoutRow[] = [
      makeWalk('2026-12-02', 118),
      makeWalk('2026-12-09', 114),
      makeWalk('2026-12-16', 110),
    ];

    const series = buildCardioFitnessSeries({
      age: 38,
      sex: 'female',
      weightKg: 58,
      workouts: walks,
      resolveRhrForDate: () => 58,
      rangeStart: '2026-12-01',
      endDate: '2026-12-20',
      preferredMethod: 'walking_calibrated',
    });

    expect(series).toHaveLength(3);
    expect(series.every((p) => p.method === 'walking_calibrated')).toBe(true);
    // Lower HR at identical 100 m/min walking speed => strictly rising aerobic efficiency & VO2
    expect(series[2].aerobicEfficiency).toBeGreaterThan(series[0].aerobicEfficiency);
    expect(series[2].estimatedVo2).toBeGreaterThan(series[0].estimatedVo2);
  });

  it('keeps buildTrends and buildTrendsAsync cardioFitnessSeries bit-for-bit identical', async () => {
    const endDate = '2026-12-20';
    const rhrMap = new Map<string, number>();
    for (let i = 0; i < 75; i++) {
      rhrMap.set(shiftIsoDate(endDate, -i), 52);
    }
    const runs = [
      makeRun('2026-11-28', { distanceM: 5200, durationSec: 1800, avgHr: 152 }),
      makeRun('2026-12-05', { distanceM: 5350, durationSec: 1800, avgHr: 150 }),
      makeRun('2026-12-12', { distanceM: 5500, durationSec: 1800, avgHr: 147 }),
      makeRun('2026-12-19', { distanceM: 5650, durationSec: 1800, avgHr: 145 }),
    ];

    const syncDb: PulseDataReader = {
      getUserProfile: () => ({ ...DEFAULT_USER_PROFILE, age: 32, sex: 'male', weightKg: 72 }),
      getHeartRateByDateRange: () => new Map(),
      getRestingHrRange: (s, e) => {
        const out = new Map<string, number>();
        for (const [k, v] of rhrMap.entries()) if (k >= s && k <= e) out.set(k, v);
        return out;
      },
      getSleepSessionsByDateRange: () => [],
      getSpO2ByDateRange: () => new Map(),
      getSpO2SamplesByTimestampRange: () => [],
      getStepsByDateRange: () => new Map(),
      getCaloriesByDateRange: () => new Map(),
      getWorkoutsByDateRange: (s, e) => runs.filter((w) => w.date >= s && w.date <= e),
    };

    const asyncDb = {
      getUserProfile: async () => syncDb.getUserProfile(),
      getHeartRateByDateRange: async (s: string, e: string) => syncDb.getHeartRateByDateRange(s, e),
      getRestingHrRange: async (s: string, e: string) => syncDb.getRestingHrRange(s, e),
      getSleepSessionsByDateRange: async (s: string, e: string) =>
        syncDb.getSleepSessionsByDateRange(s, e),
      getSpO2ByDateRange: async (s: string, e: string) => syncDb.getSpO2ByDateRange(s, e),
      getSpO2SamplesByTimestampRange: async (s: number, e: number) =>
        syncDb.getSpO2SamplesByTimestampRange(s, e),
      getStepsByDateRange: async (s: string, e: string) => syncDb.getStepsByDateRange(s, e),
      getCaloriesByDateRange: async (s: string, e: string) => syncDb.getCaloriesByDateRange(s, e),
      getWorkoutsByDateRange: async (s: string, e: string) => syncDb.getWorkoutsByDateRange(s, e),
    };

    const syncTrends = buildTrends(syncDb, 30, endDate, 'default', 'UTC');
    const asyncTrends = await buildTrendsAsync(asyncDb, 30, endDate, 'default', 'UTC');

    expect(syncTrends).toEqual(asyncTrends);
    expect(syncTrends.cardioFitnessSeries).toHaveLength(4);
    expect(syncTrends.cardioFitnessSeries?.[0].date).toBe('2026-11-28');
    expect(syncTrends.cardioFitnessSeries?.[3].date).toBe('2026-12-19');
  });
});
