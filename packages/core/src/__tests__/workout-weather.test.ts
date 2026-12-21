import { describe, expect, it } from 'vitest';
import {
  buildCardioFitnessSeries,
  DEFAULT_USER_PROFILE,
  evaluateHeatStress,
  evaluateWorkoutVo2Detailed,
  fetchOutdoorWorkoutWeather,
  findWeatherCity,
  isWorkoutTimezoneCompatibleWithCity,
  normalizeUserProfilePatch,
  type StoredWorkoutRow,
  type WorkoutRecord,
} from '../index.js';

function makeOutdoorRun(
  date: string,
  overrides: Partial<StoredWorkoutRow> = {},
): StoredWorkoutRow {
  const startTime = Math.floor(Date.parse(`${date}T10:00:00Z`) / 1000);
  return {
    startTime,
    endTime: startTime + 1800,
    date,
    sportKey: 'outdoor_running',
    category: 'running',
    sportType: 1,
    durationSec: 1800,
    distanceM: 5400,
    calories: 360,
    avgHr: 150,
    maxHr: 166,
    minHr: 118,
    avgPaceSecPerKm: 333,
    maxSpeedKmh: 13.5,
    steps: 5100,
    avgCadence: 172,
    zonesSec: { warmup: 120, fatBurn: 240, aerobic: 1080, anaerobic: 300, extreme: 60 },
    elevationGainM: 18,
    elevationLossM: 16,
    tzOffsetMin: 480,
    ...overrides,
  };
}

describe('Privacy-first outdoor workout weather & heat-stress VO2 adjustment (Issue #59)', () => {
  it('validates offline city timezone compatibility strictly to prevent travel misattribution', () => {
    const taipei = findWeatherCity('taipei')!;
    const sf = findWeatherCity('san-francisco')!;
    expect(taipei).toBeTruthy();
    expect(sf).toBeTruthy();

    expect(isWorkoutTimezoneCompatibleWithCity(480, taipei)).toBe(true);
    expect(isWorkoutTimezoneCompatibleWithCity(540, taipei)).toBe(false); // Tokyo != Taipei
    expect(isWorkoutTimezoneCompatibleWithCity(-480, taipei)).toBe(false); // LA != Taipei
    expect(isWorkoutTimezoneCompatibleWithCity(null, taipei)).toBe(true); // unknown TZ allowed

    // DST city accepts both PST (-480) and PDT (-420)
    expect(isWorkoutTimezoneCompatibleWithCity(-480, sf)).toBe(true);
    expect(isWorkoutTimezoneCompatibleWithCity(-420, sf)).toBe(true);
    expect(isWorkoutTimezoneCompatibleWithCity(-300, sf)).toBe(false);
  });

  it('keeps cool runs strictly unadjusted (1.000x) and applies bounded upward compensation in heat/humidity', () => {
    const cool = evaluateHeatStress(14, 9);
    expect(cool).toEqual({ level: 'cool', speedFactor: 1, adjusted: false });

    const warm = evaluateHeatStress(24, 18);
    expect(warm?.level).toBe('warm');
    expect(warm?.adjusted).toBe(true);
    expect(warm?.speedFactor).toBeGreaterThan(1.015);
    expect(warm?.speedFactor).toBeLessThanOrEqual(1.04);

    const hot = evaluateHeatStress(30, 24);
    expect(hot?.level).toBe('extreme');
    expect(hot?.adjusted).toBe(true);
    expect(hot?.speedFactor).toBeGreaterThan(1.055);
    expect(hot?.speedFactor).toBeLessThanOrEqual(1.08);

    const extremeCap = evaluateHeatStress(42, 30);
    expect(extremeCap?.speedFactor).toBe(1.08);
  });

  it('adjusts VO2 max upward only for hot/humid runs when applyHeatAdjustment is enabled', () => {
    const ctxBase = {
      actualAge: 34,
      sex: 'male' as const,
      maxHrUsed: 184,
      restingHrUsed: 52,
      weightKg: 70,
    };
    const hotRun = makeOutdoorRun('2026-08-10', {
      weatherTempC: 30.5,
      weatherHumidityPct: 80,
      weatherDewPointC: 26.5,
      weatherCityId: 'taipei',
    });
    const coolRun = makeOutdoorRun('2026-12-10', {
      weatherTempC: 15.0,
      weatherHumidityPct: 65,
      weatherDewPointC: 8.5,
      weatherCityId: 'taipei',
    });

    const hotRaw = evaluateWorkoutVo2Detailed(hotRun, { ...ctxBase, applyHeatAdjustment: false });
    const hotAdj = evaluateWorkoutVo2Detailed(hotRun, { ...ctxBase, applyHeatAdjustment: true });
    expect(hotRaw.estimate?.heatAdjusted).toBe(false);
    expect(hotAdj.estimate?.heatAdjusted).toBe(true);
    expect(hotAdj.estimate!.vo2Max).toBeGreaterThan(hotRaw.estimate!.vo2Max + 1.5);

    const coolRaw = evaluateWorkoutVo2Detailed(coolRun, { ...ctxBase, applyHeatAdjustment: false });
    const coolAdj = evaluateWorkoutVo2Detailed(coolRun, { ...ctxBase, applyHeatAdjustment: true });
    expect(coolAdj.estimate?.heatAdjusted).toBe(false);
    expect(coolAdj.estimate!.vo2Max).toBe(coolRaw.estimate!.vo2Max);
  });

  it('fetches Open-Meteo hourly weather only for uncached compatible outdoor workouts and skips when disabled', async () => {
    let calls = 0;
    const mockGet = async (url: string) => {
      calls += 1;
      expect(url).toContain('latitude=25.03&longitude=121.56');
      return {
        hourly: {
          time: [
            Math.floor(Date.parse('2026-12-01T10:00:00Z') / 1000),
            Math.floor(Date.parse('2026-12-19T10:00:00Z') / 1000),
          ],
          temperature_2m: [25.4, 16.2],
          relative_humidity_2m: [78, 64],
          dew_point_2m: [21.3, 9.4],
        },
      };
    };

    const nowSec = Math.floor(Date.parse('2026-12-20T12:00:00Z') / 1000);
    const workouts: WorkoutRecord[] = [
      makeOutdoorRun('2026-12-01'), // archive candidate
      makeOutdoorRun('2026-12-19'), // recent forecast candidate
      makeOutdoorRun('2026-12-18', { sportKey: 'indoor_running' }), // indoor -> skip
      makeOutdoorRun('2026-12-17', { tzOffsetMin: 540 }), // Tokyo run -> skip for Taipei
      makeOutdoorRun('2026-12-16', { weatherCityId: 'taipei', weatherTempC: 18 }), // already cached -> skip
    ];

    // Disabled -> zero HTTP requests
    const disabled = await fetchOutdoorWorkoutWeather({
      cityId: null,
      workouts,
      nowSec,
      httpGetJson: mockGet,
    });
    expect(disabled).toEqual([]);
    expect(calls).toBe(0);

    // Enabled for Taipei -> fetches archive + recent, updates only the 2 matching outdoor runs
    const updates = await fetchOutdoorWorkoutWeather({
      cityId: 'taipei',
      workouts,
      nowSec,
      httpGetJson: mockGet,
    });
    expect(calls).toBe(2);
    expect(updates).toHaveLength(2);
    expect(updates[0]).toMatchObject({
      weatherTempC: 25.4,
      weatherHumidityPct: 78,
      weatherDewPointC: 21.3,
      weatherCityId: 'taipei',
    });
    expect(updates[1]).toMatchObject({
      weatherTempC: 16.2,
      weatherHumidityPct: 64,
      weatherDewPointC: 9.4,
      weatherCityId: 'taipei',
    });
  });

  it('normalizes weatherCityId & weatherHeatAdjust safely and propagates weather to cardioFitnessSeries', () => {
    const enabled = normalizeUserProfilePatch(DEFAULT_USER_PROFILE, {
      weatherCityId: 'TAIPEI',
      weatherHeatAdjust: true,
    });
    expect(enabled.weatherCityId).toBe('taipei');
    expect(enabled.weatherHeatAdjust).toBe(true);

    const invalidIgnored = normalizeUserProfilePatch(enabled, {
      weatherCityId: 'unknown-mars-city',
    });
    expect(invalidIgnored.weatherCityId).toBe('taipei');

    const cleared = normalizeUserProfilePatch(enabled, { weatherCityId: '' });
    expect(cleared.weatherCityId).toBeNull();

    const series = buildCardioFitnessSeries({
      age: 32,
      sex: 'male',
      weightKg: 72,
      workouts: [
        makeOutdoorRun('2026-12-01', {
          weatherTempC: 29.0,
          weatherHumidityPct: 80,
          weatherDewPointC: 25.1,
          weatherCityId: 'taipei',
        }),
        makeOutdoorRun('2026-12-15', {
          weatherTempC: 15.5,
          weatherHumidityPct: 65,
          weatherDewPointC: 8.9,
          weatherCityId: 'taipei',
        }),
      ],
      resolveRhrForDate: () => 52,
      rangeStart: '2026-12-01',
      endDate: '2026-12-20',
      applyHeatAdjustment: true,
    });
    expect(series).toHaveLength(2);
    expect(series[0].weatherTempC).toBe(29.0);
    expect(series[0].heatAdjusted).toBe(true);
    expect(series[1].weatherTempC).toBe(15.5);
    expect(series[1].heatAdjusted).toBeUndefined();
  });
});
