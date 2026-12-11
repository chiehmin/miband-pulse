import {
  CaloriesRecord,
  HeartRateSample,
  RawFitnessEntry,
  RawSportRecord,
  RestingHrSample,
  SleepSession,
  SleepStage,
  SpO2Sample,
  StepsRecord,
  WorkoutRecord,
} from './types.js';

const HRV_MS_MIN = 5;
const HRV_MS_MAX = 300;
const SLEEP_KEYS = new Set(['sleep', 'watch_night_sleep', 'watch_daytime_sleep']);

function numField(obj: Record<string, unknown>, ...keys: string[]): number | null {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() !== '') {
      const n = Number(v);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

function isPhoneStream(sid?: string): boolean {
  if (!sid) return false;
  return (
    sid.startsWith('hlth.gen_') ||
    sid === 'xiaomiwear_app' ||
    sid === 'xiaomiwear_app_manually'
  );
}

/** Prefer hardware wearable streams over phone/app mirror streams when wearable data exists. */
function preferWearableEntries(entries: RawFitnessEntry[]): RawFitnessEntry[] {
  const wearable = entries.filter((e) => !isPhoneStream(e.sid));
  return wearable.length > 0 ? wearable : entries;
}

export function formatDateInTz(epochSec: number, timeZone: string): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(new Date(epochSec * 1000));
}

export function parseHeartRateSamples(entries: RawFitnessEntry[]): HeartRateSample[] {
  const map = new Map<number, HeartRateSample>();
  for (const entry of entries) {
    try {
      const obj = JSON.parse(entry.value) as Record<string, unknown>;
      const bpm = numField(obj, 'bpm', 'hr');
      const ts = numField(obj, 'time') ?? entry.time;
      if (bpm == null || bpm < 25 || bpm > 240 || !ts) continue;
      map.set(Math.floor(ts), {
        timestamp: Math.floor(ts),
        bpm: Math.round(bpm),
        source: entry.key ?? 'heart_rate',
      });
    } catch {
      // skip malformed row
    }
  }
  return [...map.values()].sort((a, b) => a.timestamp - b.timestamp);
}

export function parseRestingHeartRateSamples(
  entries: RawFitnessEntry[],
  timeZone = 'Asia/Taipei',
): RestingHrSample[] {
  const byDate = new Map<string, RestingHrSample>();
  for (const entry of entries) {
    try {
      const obj = JSON.parse(entry.value) as Record<string, unknown>;
      const bpm = numField(obj, 'bpm', 'hr');
      const ts = numField(obj, 'date_time', 'time') ?? entry.time;
      if (bpm == null || bpm < 25 || bpm > 150 || !ts) continue;
      const date = formatDateInTz(ts, timeZone);
      const existing = byDate.get(date);
      if (!existing || ts >= existing.timestamp) {
        byDate.set(date, {
          timestamp: Math.floor(ts),
          date,
          bpm: Math.round(bpm),
        });
      }
    } catch {
      // skip malformed row
    }
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

function fillAwakeGaps(rawStages: SleepStage[]): SleepStage[] {
  const sorted = [...rawStages].sort((a, b) => a.startTime - b.startTime);
  const out: SleepStage[] = [];
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0) {
      const gap = sorted[i].startTime - sorted[i - 1].endTime;
      if (gap >= 60) {
        out.push({
          startTime: sorted[i - 1].endTime,
          endTime: sorted[i].startTime,
          stage: 5,
        });
      }
    }
    out.push(sorted[i]);
  }
  return out;
}

export function parseSleepSessions(entries: RawFitnessEntry[]): SleepSession[] {
  interface Candidate {
    session: SleepSession;
    phone: boolean;
    rich: boolean;
  }
  const candidates: Candidate[] = [];

  for (const entry of entries) {
    if (entry.key && !SLEEP_KEYS.has(entry.key)) continue;
    try {
      const obj = JSON.parse(entry.value) as Record<string, unknown>;
      const rawItems = Array.isArray(obj.items) ? obj.items : [];
      const rawStages: SleepStage[] = [];

      for (const item of rawItems) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const startTime = numField(rec, 'start_time', 'startTime');
        const endTime = numField(rec, 'end_time', 'endTime');
        const state = numField(rec, 'state', 'stage');
        if (startTime != null && endTime != null && endTime > startTime && state != null) {
          rawStages.push({
            startTime: Math.floor(startTime),
            endTime: Math.floor(endTime),
            stage: Math.round(state),
          });
        }
      }

      const stages = fillAwakeGaps(rawStages);
      const startTime = Math.floor(numField(obj, 'bedtime', 'start_time') ?? entry.time);
      const endTime = Math.floor(numField(obj, 'wake_up_time', 'end_time') ?? entry.time);
      if (endTime <= startTime) continue;

      const inBedStart = Math.floor(numField(obj, 'bed_timestamp') ?? startTime);
      const inBedEnd = Math.floor(numField(obj, 'out_bed_timestamp') ?? endTime);

      const deepMin = Math.round(
        numField(obj, 'sleep_deep_duration') ??
          stages.filter((s) => s.stage === 3).reduce((a, s) => a + (s.endTime - s.startTime) / 60, 0),
      );
      const lightMin = Math.round(
        numField(obj, 'sleep_light_duration') ??
          stages.filter((s) => s.stage === 2).reduce((a, s) => a + (s.endTime - s.startTime) / 60, 0),
      );
      const remMin = Math.round(
        numField(obj, 'sleep_rem_duration') ??
          stages.filter((s) => s.stage === 4).reduce((a, s) => a + (s.endTime - s.startTime) / 60, 0),
      );
      const awakeMin = Math.round(
        numField(obj, 'sleep_awake_duration') ??
          stages.filter((s) => s.stage === 5).reduce((a, s) => a + (s.endTime - s.startTime) / 60, 0),
      );

      // Note: `sleep_duration` in Mi Band 11 payloads is the user's target duration (e.g. 480m),
      // while `duration` is the actual sleep duration.
      const totalAsleepMin =
        Math.round(numField(obj, 'duration') ?? 0) ||
        deepMin + lightMin + remMin ||
        Math.max(0, Math.round((endTime - startTime) / 60) - awakeMin);

      const inBedMin = Math.max(totalAsleepMin, Math.round((inBedEnd - inBedStart) / 60));
      const reportedEff = numField(obj, 'sleep_efficiency');
      const efficiency =
        reportedEff != null && reportedEff >= 1 && reportedEff <= 100
          ? Math.round(reportedEff)
          : inBedMin > 0
            ? Math.min(100, Math.round((totalAsleepMin / inBedMin) * 100))
            : 0;

      const rawAvgHrv = numField(obj, 'avg_hrv', 'avgHrv');
      const avgHrvMs =
        rawAvgHrv != null && rawAvgHrv >= HRV_MS_MIN && rawAvgHrv <= HRV_MS_MAX
          ? Math.round(rawAvgHrv * 10) / 10
          : null;
      const minHrvMs = numField(obj, 'min_hrv', 'minHrv');
      const maxHrvMs = numField(obj, 'max_hrv', 'maxHrv');
      const hrvAnalysisTimeSec = numField(obj, 'hrv_analysis_timestamp', 'hrvAnalysisTimestamp');
      const avgHr = numField(obj, 'avg_hr', 'avgHr');
      const tzIn15Min = numField(obj, 'timezone', 'tz');

      const rich =
        deepMin + lightMin + remMin > 0 ||
        avgHr != null ||
        avgHrvMs != null ||
        rawStages.some((s) => s.stage >= 2 && s.stage <= 4);

      candidates.push({
        session: {
          startTime,
          endTime,
          inBedStart,
          inBedEnd,
          durationMin: totalAsleepMin,
          deepMin,
          lightMin,
          remMin,
          awakeMin,
          efficiency,
          stages,
          avgHrvMs,
          minHrvMs,
          maxHrvMs,
          hrvAnalysisTimeSec: hrvAnalysisTimeSec ? Math.floor(hrvAnalysisTimeSec) : null,
          avgHr: avgHr != null ? Math.round(avgHr) : null,
          tzIn15Min,
        },
        phone: isPhoneStream(entry.sid),
        rich,
      });
    } catch {
      // skip malformed sleep row
    }
  }

  // Prefer wearable rich sessions over phone-inferred streams when overlapping.
  const wearable = candidates.filter((c) => !c.phone || c.rich);
  const pool = wearable.length > 0 ? wearable : candidates;

  const deduped = new Map<number, SleepSession>();
  for (const { session } of pool) {
    const existing = deduped.get(session.startTime);
    if (
      !existing ||
      (session.avgHrvMs != null && existing.avgHrvMs == null) ||
      session.durationMin > existing.durationMin
    ) {
      deduped.set(session.startTime, session);
    }
  }
  return [...deduped.values()].sort((a, b) => a.startTime - b.startTime);
}

export function parseSpO2Samples(entries: RawFitnessEntry[]): SpO2Sample[] {
  const map = new Map<number, SpO2Sample>();
  for (const entry of entries) {
    try {
      const obj = JSON.parse(entry.value) as Record<string, unknown>;
      const val = numField(obj, 'spo2', 'value');
      const ts = numField(obj, 'time') ?? entry.time;
      if (val == null || val < 70 || val > 100 || !ts) continue;
      map.set(Math.floor(ts), { timestamp: Math.floor(ts), value: Math.round(val) });
    } catch {
      // skip malformed row
    }
  }
  return [...map.values()].sort((a, b) => a.timestamp - b.timestamp);
}

export function parseStepsRecords(entries: RawFitnessEntry[]): StepsRecord[] {
  // Mi Fitness emits per-interval step deltas from both the band hardware (`sid: <did>`)
  // and phone/app mirror streams (`sid: xiaomiwear_app` / `hlth.gen_*`). Prefer hardware
  // wearable streams when present so overlapping phone estimates never inflate band totals.
  const byTs = new Map<number, number>();
  for (const entry of preferWearableEntries(entries)) {
    try {
      const obj = JSON.parse(entry.value) as Record<string, unknown>;
      const steps = numField(obj, 'steps', 'step');
      const ts = numField(obj, 'time') ?? entry.time;
      if (steps == null || steps < 0 || !ts) continue;
      const t = Math.floor(ts);
      byTs.set(t, Math.max(byTs.get(t) ?? 0, Math.round(steps)));
    } catch {
      // skip malformed row
    }
  }

  const hourly = new Map<number, number>();
  for (const [ts, steps] of byTs.entries()) {
    const hourTs = Math.floor(ts / 3600) * 3600;
    hourly.set(hourTs, (hourly.get(hourTs) ?? 0) + steps);
  }

  return [...hourly.entries()]
    .map(([timestamp, steps]) => ({ timestamp, steps }))
    .sort((a, b) => a.timestamp - b.timestamp);
}

export function parseCaloriesRecords(entries: RawFitnessEntry[]): CaloriesRecord[] {
  // Like steps, prefer hardware wearable calorie deltas over phone/app mirror streams.
  const byTs = new Map<number, number>();
  for (const entry of preferWearableEntries(entries)) {
    try {
      const obj = JSON.parse(entry.value) as Record<string, unknown>;
      const calories = numField(obj, 'calories', 'calorie', 'cal');
      const ts = numField(obj, 'time') ?? entry.time;
      if (calories == null || calories < 0 || !ts) continue;
      const t = Math.floor(ts);
      byTs.set(t, Math.max(byTs.get(t) ?? 0, Math.round(calories)));
    } catch {
      // skip malformed row
    }
  }

  const hourly = new Map<number, number>();
  for (const [ts, calories] of byTs.entries()) {
    const hourTs = Math.floor(ts / 3600) * 3600;
    hourly.set(hourTs, (hourly.get(hourTs) ?? 0) + calories);
  }

  return [...hourly.entries()]
    .map(([timestamp, calories]) => ({ timestamp, calories }))
    .sort((a, b) => a.timestamp - b.timestamp);
}

export function parseSportRecords(rawList: RawSportRecord[]): WorkoutRecord[] {
  const deduped = new Map<string, WorkoutRecord>();

  for (const item of rawList) {
    try {
      const obj = (
        typeof item.value === 'string' ? JSON.parse(item.value) : item.value
      ) as Record<string, unknown>;
      const startRaw = numField(obj, 'start_time', 'time') ?? item.time;
      const endRaw = numField(obj, 'end_time');
      const durRaw = numField(obj, 'duration');

      const startTime = Math.floor(startRaw ?? 0);
      const durationSec = Math.round(
        durRaw != null
          ? durRaw
          : endRaw != null && endRaw > startTime
            ? endRaw - startTime
            : 0,
      );
      if (startTime <= 0 || durationSec <= 0) continue;

      const endTime = Math.floor(endRaw != null && endRaw >= startTime ? endRaw : startTime + durationSec);
      const sportKey = (item.key || item.category || 'workout').trim();
      const category = (item.category || item.key || 'workout').trim();

      const distanceRaw = numField(obj, 'distance');
      const caloriesRaw = numField(obj, 'calories');
      const avgHrRaw = numField(obj, 'avg_hrm', 'avg_hr');
      const maxHrRaw = numField(obj, 'max_hrm', 'max_hr');
      const minHrRaw = numField(obj, 'min_hrm', 'min_hr');
      const avgPaceRaw = numField(obj, 'avg_pace');
      const maxSpeedRaw = numField(obj, 'max_speed');
      const stepsRaw = numField(obj, 'steps');
      const avgCadenceRaw = numField(obj, 'avg_cadence');
      const sportTypeRaw = numField(obj, 'sport_type');

      const record: WorkoutRecord = {
        startTime,
        endTime,
        sportKey,
        category,
        sportType: sportTypeRaw != null ? Math.round(sportTypeRaw) : null,
        durationSec,
        distanceM: distanceRaw != null && distanceRaw > 0 ? Math.round(distanceRaw) : null,
        calories: caloriesRaw != null && caloriesRaw > 0 ? Math.round(caloriesRaw) : null,
        avgHr: avgHrRaw != null && avgHrRaw > 0 ? Math.round(avgHrRaw) : null,
        maxHr: maxHrRaw != null && maxHrRaw > 0 ? Math.round(maxHrRaw) : null,
        minHr: minHrRaw != null && minHrRaw > 0 ? Math.round(minHrRaw) : null,
        avgPaceSecPerKm: avgPaceRaw != null && avgPaceRaw > 0 ? Math.round(avgPaceRaw) : null,
        maxSpeedKmh: maxSpeedRaw != null && maxSpeedRaw > 0 ? Math.round(maxSpeedRaw * 10) / 10 : null,
        steps: stepsRaw != null && stepsRaw > 0 ? Math.round(stepsRaw) : null,
        avgCadence: avgCadenceRaw != null && avgCadenceRaw > 0 ? Math.round(avgCadenceRaw) : null,
        zonesSec: {
          warmup: Math.max(0, Math.round(numField(obj, 'hrm_warm_up_duration') ?? 0)),
          fatBurn: Math.max(0, Math.round(numField(obj, 'hrm_fat_burning_duration') ?? 0)),
          aerobic: Math.max(0, Math.round(numField(obj, 'hrm_aerobic_duration') ?? 0)),
          anaerobic: Math.max(0, Math.round(numField(obj, 'hrm_anaerobic_duration') ?? 0)),
          extreme: Math.max(0, Math.round(numField(obj, 'hrm_extreme_duration') ?? 0)),
        },
      };

      deduped.set(`${startTime}:${sportKey}`, record);
    } catch {
      // skip malformed sport record
    }
  }

  return [...deduped.values()].sort((a, b) => b.startTime - a.startTime);
}

export interface RawMiSourceEntry {
  model?: unknown;
  status?: unknown;
  create_time?: unknown;
  update_time?: unknown;
}

const PUBLIC_WEARABLE_MODEL_RE = /^[a-z][a-z0-9_-]{1,20}\.[a-z][a-z0-9_-]{1,20}\.[a-z0-9_-]{1,32}$/;

/**
 * Validates and normalizes a public Xiaomi wearable model code (e.g. `miwear.watch.q66gln`).
 * Rejects virtual Mi Fitness phone/app/manual sources and any numeric DID, MAC, SN, or free-form alias.
 */
export function sanitizeDeviceModel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned || cleaned.length > 48) return null;
  if (
    cleaned.startsWith('mihlth.xiaomi.fitness.') ||
    cleaned.startsWith('hlth.gen_') ||
    cleaned.endsWith('.phone') ||
    cleaned.endsWith('.app') ||
    cleaned.endsWith('.manually')
  ) {
    return null;
  }
  if (!PUBLIC_WEARABLE_MODEL_RE.test(cleaned)) return null;
  return cleaned;
}

/**
 * Picks the primary wearable model from `/app/v1/source/get_source_list` entries.
 * Only inspects public `model`, `status`, and timestamps — ignores `detail`, SN, MAC, DID, and aliases.
 */
export function parsePrimaryWearableModel(sources: RawMiSourceEntry[]): string | null {
  let best: { model: string; active: boolean; updatedAt: number } | null = null;
  for (const item of sources) {
    const model = sanitizeDeviceModel(item?.model);
    if (!model) continue;
    const active = Number(item?.status) === 1;
    const updatedAt = Math.max(Number(item?.update_time ?? 0) || 0, Number(item?.create_time ?? 0) || 0);
    if (
      !best ||
      (active && !best.active) ||
      (active === best.active && updatedAt > best.updatedAt)
    ) {
      best = { model, active, updatedAt };
    }
  }
  return best?.model ?? null;
}
