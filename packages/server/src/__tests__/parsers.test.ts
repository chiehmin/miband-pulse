import { describe, expect, it } from 'vitest';
import {
  parseHeartRateSamples,
  parseRestingHeartRateSamples,
  parseSleepSessions,
  parseSpO2Samples,
  parseStepsRecords,
} from '../miclient/parsers.js';

describe('MiFitnessParsers', () => {
  it('parses sleep sessions with Mi Band 11 overnight HRV and filters phone mirror streams', () => {
    const bedtime = 1765209600; // example epoch
    const wake = bedtime + 7 * 3600 + 30 * 60;

    const wearableEntry = {
      key: 'sleep',
      time: wake,
      sid: 'xiaomi.watch.miband11',
      value: JSON.stringify({
        bedtime,
        wake_up_time: wake,
        bed_timestamp: bedtime - 600,
        out_bed_timestamp: wake + 300,
        duration: 440,
        sleep_deep_duration: 105,
        sleep_light_duration: 235,
        sleep_rem_duration: 100,
        sleep_awake_duration: 10,
        avg_hr: 54,
        avg_hrv: 68,
        min_hrv: 42,
        max_hrv: 95,
        hrv_analysis_timestamp: wake,
        items: [
          { start_time: bedtime, end_time: bedtime + 3600, state: 2 },
          { start_time: bedtime + 3600, end_time: bedtime + 7200, state: 3 },
          { start_time: bedtime + 7200, end_time: bedtime + 10800, state: 4 },
        ],
      }),
    };

    const phoneMirror = {
      key: 'sleep',
      time: wake,
      sid: 'hlth.gen_phone_1234',
      value: JSON.stringify({
        bedtime,
        wake_up_time: wake,
        duration: 450,
      }),
    };

    const sessions = parseSleepSessions([phoneMirror, wearableEntry]);
    expect(sessions).toHaveLength(1);
    expect(sessions[0].avgHrvMs).toBe(68);
    expect(sessions[0].minHrvMs).toBe(42);
    expect(sessions[0].maxHrvMs).toBe(95);
    expect(sessions[0].avgHr).toBe(54);
    expect(sessions[0].deepMin).toBe(105);
    expect(sessions[0].remMin).toBe(100);
    expect(sessions[0].efficiency).toBeGreaterThan(90);
  });

  it('parses heart rate, resting HR, SpO2, and steps', () => {
    const hrs = parseHeartRateSamples([
      { time: 1000, value: JSON.stringify({ time: 1000, bpm: 72 }) },
      { time: 1060, value: JSON.stringify({ time: 1060, hr: 145 }) },
      { time: 1120, value: JSON.stringify({ time: 1120, bpm: 5 }) }, // invalid out of range
    ]);
    expect(hrs).toHaveLength(2);
    expect(hrs[1].bpm).toBe(145);

    const rhr = parseRestingHeartRateSamples(
      [{ time: 1765240000, value: JSON.stringify({ date_time: 1765240000, bpm: 52 }) }],
      'Asia/Taipei',
    );
    expect(rhr).toHaveLength(1);
    expect(rhr[0].bpm).toBe(52);

    const spo2 = parseSpO2Samples([
      { time: 2000, value: JSON.stringify({ time: 2000, spo2: 98 }) },
    ]);
    expect(spo2[0].value).toBe(98);

    const steps = parseStepsRecords([
      { time: 3600, value: JSON.stringify({ time: 3600, steps: 450 }) },
      { time: 3660, value: JSON.stringify({ time: 3660, steps: 900 }) },
    ]);
    expect(steps).toHaveLength(1);
    expect(steps[0].steps).toBe(900);
  });
});
