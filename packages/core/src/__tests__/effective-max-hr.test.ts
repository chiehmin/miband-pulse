import { describe, expect, it } from 'vitest';
import {
  buildDailyOverview,
  buildTrends,
  DEFAULT_USER_PROFILE,
  estimateMaxHr,
  type HeartRateSample,
  OBSERVED_MAX_HR_CEILING_BPM,
  OBSERVED_MAX_HR_MAX_RISE_BPM,
  type PulseDataReader,
  resolveEffectiveMaxHr,
  resolveEffectiveMaxHrForDate,
  type StoredSleepRow,
  type StoredWorkoutRow,
  type UserProfileSettings,
} from '../index.js';

// Synthetic fixtures only. Age 30 gives a Tanaka max HR of 187 bpm.
const AGE = 30;
const TANAKA_30 = 187;

function w(maxHr: number | null, durationMin = 30, date = '2026-06-10') {
  return { date, durationSec: durationMin * 60, maxHr };
}

describe('resolveEffectiveMaxHr', () => {
  it('uses the Tanaka age formula when there are no workouts', () => {
    expect(estimateMaxHr(AGE)).toBe(TANAKA_30);
    expect(resolveEffectiveMaxHr(AGE, null, [])).toBe(TANAKA_30);
  });

  it('ignores a single high workout so one optical spike cannot set max HR', () => {
    expect(resolveEffectiveMaxHr(AGE, null, [w(205)])).toBe(TANAKA_30);
    expect(resolveEffectiveMaxHr(AGE, null, [w(205), w(170), w(165)])).toBe(TANAKA_30);
  });

  it('uses the second-highest workout max HR when two workouts beat the formula', () => {
    expect(resolveEffectiveMaxHr(AGE, null, [w(201), w(196), w(170)])).toBe(196);
  });

  it('ignores workouts shorter than 10 minutes and invalid max HR values', () => {
    const workouts = [w(201), w(199, 9), w(null), w(Number.NaN), w(260), w(195, 10)];
    expect(resolveEffectiveMaxHr(AGE, null, workouts)).toBe(195);
  });

  it('never lowers max HR below the age formula', () => {
    expect(resolveEffectiveMaxHr(AGE, null, [w(175), w(172)])).toBe(TANAKA_30);
  });

  it('lets a valid custom max HR override everything', () => {
    expect(resolveEffectiveMaxHr(AGE, 181, [w(201), w(199)])).toBe(181);
    // Out-of-range custom values are ignored, exactly as estimateMaxHr ignores them.
    expect(resolveEffectiveMaxHr(AGE, 90, [w(201), w(196)])).toBe(196);
  });

  it('caps the observed value at Tanaka + 25 bpm and at 220 bpm', () => {
    expect(resolveEffectiveMaxHr(AGE, null, [w(239), w(238)])).toBe(
      TANAKA_30 + OBSERVED_MAX_HR_MAX_RISE_BPM,
    );
    // Age 12: Tanaka is 200, so Tanaka + 25 = 225 would exceed the 220 ceiling.
    expect(estimateMaxHr(12)).toBe(200);
    expect(resolveEffectiveMaxHr(12, null, [w(239), w(238)])).toBe(OBSERVED_MAX_HR_CEILING_BPM);
  });

  it('ignores populated-zone workouts with brief optical spikes (< 60s in anaerobic + extreme)', () => {
    const briefSpike = {
      ...w(204),
      zonesSec: { warmup: 600, fatBurn: 900, aerobic: 295, anaerobic: 0, extreme: 5 },
    };
    const sustainedHard = {
      ...w(196),
      zonesSec: { warmup: 180, fatBurn: 300, aerobic: 900, anaerobic: 360, extreme: 60 },
    };
    const unpopulatedZones = {
      ...w(198),
      zonesSec: { warmup: 0, fatBurn: 0, aerobic: 0, anaerobic: 0, extreme: 0 },
    };
    // Two brief optical spikes during easy sessions never raise max HR.
    expect(resolveEffectiveMaxHr(AGE, null, [briefSpike, briefSpike])).toBe(TANAKA_30);
    // One brief spike + one real hard effort still only counts 1 real peak -> falls back to Tanaka.
    expect(resolveEffectiveMaxHr(AGE, null, [briefSpike, sustainedHard])).toBe(TANAKA_30);
    // Unpopulated all-zero zones are treated as absent, so sustainedHard + unpopulatedZones qualifies.
    expect(resolveEffectiveMaxHr(AGE, null, [unpopulatedZones, sustainedHard])).toBe(196);
  });
});

describe('resolveEffectiveMaxHrForDate', () => {
  it('only counts workouts from the 60 days ending on the date, never later ones', () => {
    const workouts = [w(201, 30, '2026-04-01'), w(199, 30, '2026-04-02'), w(198, 30, '2026-06-20')];
    // 2026-06-10: the April workouts are more than 60 days old, the June 20 one is in the future.
    expect(resolveEffectiveMaxHrForDate(AGE, null, workouts, '2026-06-10')).toBe(TANAKA_30);
    // 2026-05-30: the window starts 2026-03-31, so both April workouts count.
    expect(resolveEffectiveMaxHrForDate(AGE, null, workouts, '2026-05-30')).toBe(199);
  });
});

// ---------------------------------------------------------------------------------------------
// Integration: Today and Trends must resolve the same max HR for each date and agree on every
// number that depends on it, including when the observed max HR changes inside the range.
// ---------------------------------------------------------------------------------------------

function shiftIso(iso: string, delta: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}

function sleepRow(date: string, startSec: number, endSec: number): StoredSleepRow {
  const durMin = Math.round((endSec - startSec) / 60);
  return {
    date,
    startTime: startSec,
    endTime: endSec,
    durationMin: durMin,
    deepMin: Math.round(durMin * 0.2),
    lightMin: Math.round(durMin * 0.58),
    remMin: Math.round(durMin * 0.22),
    awakeMin: 10,
    efficiency: 92,
    stages: [],
    avgHrvMs: 55,
    minHrvMs: 45,
    maxHrvMs: 65,
    hrvAnalysisTimeSec: startSec + 3600,
    avgHr: 56,
    inBedStartTs: startSec - 600,
    inBedEndTs: endSec + 300,
    breathRate: 14.5,
    breathQuality: 90,
    tzOffsetMin: 0,
  };
}

function workout(date: string, maxHr: number): StoredWorkoutRow {
  const start = Math.floor(Date.parse(`${date}T17:00:00Z`) / 1000);
  return {
    date,
    startTime: start,
    endTime: start + 2400,
    sportKey: 'indoor_cycling',
    category: 'cycling',
    sportType: 6,
    durationSec: 2400,
    distanceM: null,
    calories: 380,
    avgHr: 160,
    maxHr,
    minHr: 110,
    avgPaceSecPerKm: null,
    maxSpeedKmh: null,
    steps: null,
    avgCadence: null,
    zonesSec: { warmup: 120, fatBurn: 300, aerobic: 1200, anaerobic: 780, extreme: 0 },
    tzOffsetMin: 0,
  };
}

function buildReader(endDate: string, workouts: StoredWorkoutRow[], profile: UserProfileSettings) {
  const sleepRows: StoredSleepRow[] = [];
  const hrByDate = new Map<string, HeartRateSample[]>();
  const rhrMap = new Map<string, number>();
  for (let offset = -150; offset <= 0; offset++) {
    const d = shiftIso(endDate, offset);
    const wake = Math.floor(Date.parse(`${d}T07:00:00Z`) / 1000);
    sleepRows.push(sleepRow(d, wake - 7.5 * 3600, wake));
    rhrMap.set(d, 54 + (Math.abs(offset) % 3));
    const samples: HeartRateSample[] = [];
    // Daytime every 5 min at 72 bpm, plus a 40-minute hard block that varies by day.
    for (let t = wake; t < wake + 14 * 3600; t += 300) samples.push({ timestamp: t, bpm: 72 });
    const blockStart = wake + 10 * 3600;
    const blockBpm = 150 + (Math.abs(offset) % 4) * 8;
    for (let t = blockStart; t < blockStart + 2400; t += 60) {
      samples.push({ timestamp: t + 30, bpm: blockBpm });
    }
    samples.sort((a, b) => a.timestamp - b.timestamp);
    hrByDate.set(d, samples);
  }
  const byRange = <T>(m: Map<string, T>, s: string, e: string) => {
    const out = new Map<string, T>();
    for (const [k, v] of m) if (k >= s && k <= e) out.set(k, v);
    return out;
  };
  const reader: PulseDataReader = {
    getHeartRateByDateRange: (s, e) => byRange(hrByDate, s, e),
    getRestingHrRange: (s, e) => byRange(rhrMap, s, e),
    getSleepSessionsByDateRange: (s, e) => sleepRows.filter((r) => r.date >= s && r.date <= e),
    getSpO2ByDateRange: () => new Map(),
    getSpO2SamplesByTimestampRange: () => [],
    getStepsByDateRange: () => new Map(),
    getCaloriesByDateRange: () => new Map(),
    getWorkoutsByDateRange: (s, e) => workouts.filter((x) => x.date >= s && x.date <= e),
    getUserProfile: () => profile,
  };
  return reader;
}

describe('effective max HR wiring in buildDailyOverview and buildTrends', () => {
  const endDate = '2026-06-30';
  const tz = 'UTC';
  const profile: UserProfileSettings = { ...DEFAULT_USER_PROFILE, weightKg: 72, heightCm: 178 };

  it('uses Tanaka everywhere when the user has no workouts', () => {
    const reader = buildReader(endDate, [], profile);
    const today = buildDailyOverview(reader, endDate, tz);
    expect(today.strain.maxHrUsed).toBe(TANAKA_30);
    expect(today.cardioFitness.maxHrUsed).toBe(TANAKA_30);
  });

  it('raises max HR for strain and fitness once two qualifying workouts beat the formula', () => {
    const workouts = [workout(shiftIso(endDate, -20), 199), workout(shiftIso(endDate, -12), 197)];
    const reader = buildReader(endDate, workouts, profile);
    const withWorkouts = buildDailyOverview(reader, endDate, tz);
    const baseline = buildDailyOverview(buildReader(endDate, [], profile), endDate, tz);
    expect(withWorkouts.strain.maxHrUsed).toBe(197);
    expect(withWorkouts.cardioFitness.maxHrUsed).toBe(197);
    // A higher max HR widens heart-rate reserve, so the same HR earns less strain.
    expect(withWorkouts.strain.strainPct).toBeLessThan(baseline.strain.strainPct);
  });

  it('keeps every Trends point identical to Today for that date while max HR changes mid-range', () => {
    // The second qualifying workout lands 10 days before endDate, so earlier dates use Tanaka
    // and later ones use 197. Dates within 60 days of the first workout keep it in their window.
    const workouts = [workout(shiftIso(endDate, -25), 199), workout(shiftIso(endDate, -10), 197)];
    const reader = buildReader(endDate, workouts, profile);
    const trends = buildTrends(reader, 30, endDate, 'default', tz);

    const seenMaxHr = new Set<number>();
    for (const p of trends.points) {
      const today = buildDailyOverview(reader, p.date, tz);
      seenMaxHr.add(today.strain.maxHrUsed);
      expect({ date: p.date, strainPct: p.strainPct, rawTrimp: p.rawTrimp }).toEqual({
        date: p.date,
        strainPct: today.strain.strainPct,
        rawTrimp: today.strain.rawTrimp,
      });
      expect({ date: p.date, sleep: p.sleepScore, recovery: p.recoveryScore }).toEqual({
        date: p.date,
        sleep: today.sleep.score,
        recovery: today.recovery.score,
      });
      expect({ date: p.date, kcal: p.activeCalories }).toEqual({
        date: p.date,
        kcal: today.activeCalories,
      });
    }
    // The fixture really did cross the change.
    expect(seenMaxHr).toEqual(new Set([TANAKA_30, 197]));

    const today = buildDailyOverview(reader, endDate, tz);
    expect(trends.trainingLoad).toEqual(today.trainingLoad);
    expect(trends.cardioFitness.maxHrUsed).toBe(today.cardioFitness.maxHrUsed);
  });

  it('uses per-date observed max HR in Trends cardioFitnessSeries so it matches workout VO2 estimates', () => {
    const run = (date: string, maxHr: number): StoredWorkoutRow => {
      const start = Math.floor(Date.parse(`${date}T17:00:00Z`) / 1000);
      return {
        date,
        startTime: start,
        endTime: start + 1800,
        sportKey: 'outdoor_running',
        category: 'running',
        sportType: 1,
        durationSec: 1800,
        distanceM: 5000,
        calories: 360,
        avgHr: 162,
        maxHr,
        minHr: 120,
        avgPaceSecPerKm: 360,
        maxSpeedKmh: 12.5,
        steps: 4900,
        avgCadence: 164,
        zonesSec: { warmup: 60, fatBurn: 120, aerobic: 900, anaerobic: 600, extreme: 120 },
        tzOffsetMin: 0,
      };
    };

    const d1 = shiftIso(endDate, -20);
    const d2 = shiftIso(endDate, -10);
    const d3 = shiftIso(endDate, -3);
    const workouts = [run(d1, 200), run(d2, 198), run(d3, 196)];
    const trends = buildTrends(buildReader(endDate, workouts, profile), 30, endDate, 'default', tz);
    const baselineTrends = buildTrends(
      buildReader(endDate, [run(d1, 175), run(d2, 175), run(d3, 175)], profile),
      30,
      endDate,
      'default',
      tz,
    );

    const series = trends.cardioFitnessSeries ?? [];
    expect(series.length).toBe(3);
    for (const pt of series) {
      const matchingWorkout = trends.workouts.find((x) => x.date === pt.date);
      expect(matchingWorkout?.vo2MaxEstimate).not.toBeNull();
      expect(pt.estimatedVo2).toBe(matchingWorkout?.vo2MaxEstimate);
    }
    // On d2 & d3 observed max HR (198) beats Tanaka (187), raising session VO2 max over baseline.
    const latestObserved = series.find((pt) => pt.date === d3)!;
    const latestBaseline = (baselineTrends.cardioFitnessSeries ?? []).find((pt) => pt.date === d3)!;
    expect(latestObserved.estimatedVo2).toBeGreaterThan(latestBaseline.estimatedVo2);
  });
});
