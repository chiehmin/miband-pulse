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

function isValidEpochSec(v: number | null | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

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
  const lower = sid.trim().toLowerCase();
  return (
    lower.startsWith('hlth.gen_') ||
    lower.startsWith('mihlth.xiaomi.fitness.') ||
    lower === 'xiaomiwear_app' ||
    lower === 'xiaomiwear_app_manually' ||
    lower.endsWith('.phone') ||
    lower.endsWith('.app') ||
    lower.endsWith('.manually')
  );
}

const dateFormatterCache = new Map<string, Intl.DateTimeFormat>();
const minuteFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getDateFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = dateFormatterCache.get(timeZone);
  if (!fmt) {
    if (dateFormatterCache.size >= 64) dateFormatterCache.clear();
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    dateFormatterCache.set(timeZone, fmt);
  }
  return fmt;
}

function getMinuteFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = minuteFormatterCache.get(timeZone);
  if (!fmt) {
    if (minuteFormatterCache.size >= 64) minuteFormatterCache.clear();
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      minute: 'numeric',
    });
    minuteFormatterCache.set(timeZone, fmt);
  }
  return fmt;
}

export function formatDateInTz(epochSec: number, timeZone: string): string {
  return getDateFormatter(timeZone).format(new Date(epochSec * 1000));
}

/**
 * Floors an epoch-second timestamp to the start of its local wall-clock hour in `timeZone`.
 * Matches `Math.floor(ts / 3600) * 3600` for whole-hour zones and aligns half-hour/45-min
 * zones (e.g. `Asia/Kolkata` UTC+5:30, `Asia/Kathmandu` UTC+5:45) so buckets never cross
 * local midnight.
 */
export function floorToLocalHourSec(epochSec: number, timeZone?: string): number {
  const ts = Math.floor(epochSec);
  if (!timeZone) {
    return Math.floor(ts / 3600) * 3600;
  }
  const sec = ((ts % 60) + 60) % 60;
  const localMin = Number(getMinuteFormatter(timeZone).format(new Date(ts * 1000)));
  if (!Number.isFinite(localMin)) {
    return Math.floor(ts / 3600) * 3600;
  }
  return ts - localMin * 60 - sec;
}

export function parseHeartRateSamples(entries: RawFitnessEntry[]): HeartRateSample[] {
  const map = new Map<number, HeartRateSample>();
  for (const entry of entries) {
    try {
      const obj = JSON.parse(entry.value) as Record<string, unknown>;
      const bpm = numField(obj, 'bpm', 'hr');
      const ts = numField(obj, 'time') ?? entry.time;
      if (bpm == null || bpm < 25 || bpm > 240 || !isValidEpochSec(ts)) continue;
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
      if (bpm == null || bpm < 25 || bpm > 150 || !isValidEpochSec(ts)) continue;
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
        if (
          startTime != null &&
          endTime != null &&
          startTime > 0 &&
          endTime > startTime &&
          state != null
        ) {
          rawStages.push({
            startTime: Math.floor(startTime),
            endTime: Math.floor(endTime),
            stage: Math.round(state),
          });
        }
      }

      const stages = fillAwakeGaps(rawStages);
      const rawStart = numField(obj, 'bedtime', 'start_time') ?? entry.time;
      const rawEnd = numField(obj, 'wake_up_time', 'end_time') ?? entry.time;
      if (!isValidEpochSec(rawStart) || !isValidEpochSec(rawEnd)) continue;
      const startTime = Math.floor(rawStart);
      const endTime = Math.floor(rawEnd);
      if (endTime <= startTime) continue;

      const rawBed = numField(obj, 'bed_timestamp');
      const rawOutBed = numField(obj, 'out_bed_timestamp');
      const inBedStart =
        rawBed != null && rawBed > 0 && rawBed <= startTime && startTime - rawBed <= 12 * 3600
          ? Math.floor(rawBed)
          : startTime;
      const inBedEnd =
        rawOutBed != null && rawOutBed >= endTime && rawOutBed - endTime <= 12 * 3600
          ? Math.floor(rawOutBed)
          : endTime;

      const stageSumMin = (code: number) =>
        stages.filter((s) => s.stage === code).reduce((a, s) => a + (s.endTime - s.startTime) / 60, 0);
      const rawDeep = numField(obj, 'sleep_deep_duration');
      const rawLight = numField(obj, 'sleep_light_duration');
      const rawRem = numField(obj, 'sleep_rem_duration');
      const rawAwake = numField(obj, 'sleep_awake_duration');
      const deepMin = Math.max(0, Math.round(rawDeep != null && rawDeep >= 0 ? rawDeep : stageSumMin(3)));
      const lightMin = Math.max(0, Math.round(rawLight != null && rawLight >= 0 ? rawLight : stageSumMin(2)));
      const remMin = Math.max(0, Math.round(rawRem != null && rawRem >= 0 ? rawRem : stageSumMin(4)));
      const awakeMin = Math.max(0, Math.round(rawAwake != null && rawAwake >= 0 ? rawAwake : stageSumMin(5)));

      // Note: `sleep_duration` in Mi Band 11 payloads is the user's target duration (e.g. 480m),
      // while `duration` is the actual sleep duration.
      const rawDuration = numField(obj, 'duration');
      const validDuration = rawDuration != null && rawDuration > 0 ? Math.round(rawDuration) : 0;
      const totalAsleepMin =
        validDuration ||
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
      const rawMinHrv = numField(obj, 'min_hrv', 'minHrv');
      const minHrvMs =
        rawMinHrv != null && rawMinHrv >= HRV_MS_MIN && rawMinHrv <= HRV_MS_MAX
          ? Math.round(rawMinHrv * 10) / 10
          : null;
      const rawMaxHrv = numField(obj, 'max_hrv', 'maxHrv');
      const maxHrvMs =
        rawMaxHrv != null && rawMaxHrv >= HRV_MS_MIN && rawMaxHrv <= HRV_MS_MAX
          ? Math.round(rawMaxHrv * 10) / 10
          : null;
      const hrvAnalysisTimeSec = numField(obj, 'hrv_analysis_timestamp', 'hrvAnalysisTimestamp');
      const rawAvgHr = numField(obj, 'avg_hr', 'avgHr');
      const avgHr =
        rawAvgHr != null && rawAvgHr >= 25 && rawAvgHr <= 220 ? Math.round(rawAvgHr) : null;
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
          hrvAnalysisTimeSec:
            hrvAnalysisTimeSec != null && hrvAnalysisTimeSec > 0
              ? Math.floor(hrvAnalysisTimeSec)
              : null,
          avgHr,
          tzIn15Min,
        },
        phone: isPhoneStream(entry.sid),
        rich,
      });
    } catch {
      // skip malformed sleep row
    }
  }

  // Cluster all candidate sessions so overlapping wearable rows beat phone mirrors inside
  // each cluster without wiping phone sleep on days the wearable wasn't worn.
  if (candidates.length === 0) return [];
  const sortedPool = [...candidates].sort((a, b) => a.session.startTime - b.session.startTime);
  const clusters: Array<Array<{ session: SleepSession; phone: boolean; rich: boolean }>> = [];

  for (const item of sortedPool) {
    let matchedCluster: Array<{ session: SleepSession; phone: boolean; rich: boolean }> | null =
      null;
    for (const cluster of clusters) {
      const overlaps = cluster.some(({ session: other }) => {
        const overlapSec =
          Math.min(item.session.endTime, other.endTime) -
          Math.max(item.session.startTime, other.startTime);
        if (overlapSec <= 0) return false;
        const minSpan = Math.max(
          1,
          Math.min(item.session.endTime - item.session.startTime, other.endTime - other.startTime),
        );
        return (
          overlapSec / minSpan >= 0.5 ||
          Math.abs(item.session.startTime - other.startTime) <= 300
        );
      });
      if (overlaps) {
        matchedCluster = cluster;
        break;
      }
    }
    if (matchedCluster) {
      matchedCluster.push(item);
    } else {
      clusters.push([item]);
    }
  }

  const merged: SleepSession[] = clusters.map((cluster) => {
    const ranked = [...cluster].sort((a, b) => {
      if (a.phone !== b.phone) return a.phone ? 1 : -1;
      const aHasHrv = a.session.avgHrvMs != null ? 1 : 0;
      const bHasHrv = b.session.avgHrvMs != null ? 1 : 0;
      if (aHasHrv !== bHasHrv) return bHasHrv - aHasHrv;
      const aHasStages =
        a.session.deepMin + a.session.lightMin + a.session.remMin > 0 || a.session.stages.length > 0
          ? 1
          : 0;
      const bHasStages =
        b.session.deepMin + b.session.lightMin + b.session.remMin > 0 || b.session.stages.length > 0
          ? 1
          : 0;
      if (aHasStages !== bHasStages) return bHasStages - aHasStages;
      return b.session.durationMin - a.session.durationMin;
    });

    const primary = { ...ranked[0].session };
    for (let i = 1; i < ranked.length; i++) {
      const donor = ranked[i].session;
      if (primary.avgHrvMs == null && donor.avgHrvMs != null) primary.avgHrvMs = donor.avgHrvMs;
      if (primary.minHrvMs == null && donor.minHrvMs != null) primary.minHrvMs = donor.minHrvMs;
      if (primary.maxHrvMs == null && donor.maxHrvMs != null) primary.maxHrvMs = donor.maxHrvMs;
      if (primary.hrvAnalysisTimeSec == null && donor.hrvAnalysisTimeSec != null) {
        primary.hrvAnalysisTimeSec = donor.hrvAnalysisTimeSec;
      }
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
        if (donor.durationMin > primary.durationMin) {
          primary.durationMin = donor.durationMin;
          primary.startTime = Math.min(primary.startTime, donor.startTime);
          primary.endTime = Math.max(primary.endTime, donor.endTime);
        }
      }
      if (primary.stages.length === 0 && donor.stages.length > 0) primary.stages = donor.stages;
    }
    return primary;
  });

  return merged.sort((a, b) => a.startTime - b.startTime);
}

export function parseSpO2Samples(entries: RawFitnessEntry[]): SpO2Sample[] {
  const map = new Map<number, SpO2Sample>();
  for (const entry of entries) {
    try {
      const obj = JSON.parse(entry.value) as Record<string, unknown>;
      const val = numField(obj, 'spo2', 'value');
      const ts = numField(obj, 'time') ?? entry.time;
      if (val == null || val < 70 || val > 100 || !isValidEpochSec(ts)) continue;
      map.set(Math.floor(ts), { timestamp: Math.floor(ts), value: Math.round(val) });
    } catch {
      // skip malformed row
    }
  }
  return [...map.values()].sort((a, b) => a.timestamp - b.timestamp);
}

function aggregateHourlyMetric(
  entries: RawFitnessEntry[],
  fieldNames: string[],
  timeZone?: string,
): Array<{ timestamp: number; total: number }> {
  // Prefer hardware wearable entries per local-hour bucket so phone mirror streams
  // never inflate band hours, while non-wearable hours/days still keep phone data.
  const buckets = new Map<
    number,
    { wearable: Map<number, number>; phone: Map<number, number> }
  >();

  for (const entry of entries) {
    try {
      const obj = JSON.parse(entry.value) as Record<string, unknown>;
      const val = numField(obj, ...fieldNames);
      const ts = numField(obj, 'time') ?? entry.time;
      if (val == null || val < 0 || !isValidEpochSec(ts)) continue;
      const t = Math.floor(ts);
      const hourTs = floorToLocalHourSec(t, timeZone);
      let bucket = buckets.get(hourTs);
      if (!bucket) {
        bucket = { wearable: new Map(), phone: new Map() };
        buckets.set(hourTs, bucket);
      }
      const target = isPhoneStream(entry.sid) ? bucket.phone : bucket.wearable;
      target.set(t, Math.max(target.get(t) ?? 0, Math.round(val)));
    } catch {
      // skip malformed row
    }
  }

  const out: Array<{ timestamp: number; total: number }> = [];
  for (const [hourTs, bucket] of buckets.entries()) {
    const chosen = bucket.wearable.size > 0 ? bucket.wearable : bucket.phone;
    let total = 0;
    for (const v of chosen.values()) total += v;
    out.push({ timestamp: hourTs, total });
  }
  return out.sort((a, b) => a.timestamp - b.timestamp);
}

export function parseStepsRecords(entries: RawFitnessEntry[], timeZone?: string): StepsRecord[] {
  return aggregateHourlyMetric(entries, ['steps', 'step'], timeZone).map(({ timestamp, total }) => ({
    timestamp,
    steps: total,
  }));
}

export function parseCaloriesRecords(
  entries: RawFitnessEntry[],
  timeZone?: string,
): CaloriesRecord[] {
  return aggregateHourlyMetric(entries, ['calories', 'calorie', 'cal'], timeZone).map(
    ({ timestamp, total }) => ({
      timestamp,
      calories: total,
    }),
  );
}

function workoutRichnessScore(record: WorkoutRecord, phone: boolean): number {
  let score = phone ? 0 : 100;
  if (record.avgHr != null) score += 10;
  if (record.maxHr != null) score += 5;
  if (record.distanceM != null) score += 8;
  if (record.calories != null) score += 5;
  if (record.avgPaceSecPerKm != null) score += 5;
  if (record.steps != null) score += 3;
  if (
    record.zonesSec.warmup +
      record.zonesSec.fatBurn +
      record.zonesSec.aerobic +
      record.zonesSec.anaerobic +
      record.zonesSec.extreme >
    0
  ) {
    score += 10;
  }
  return score;
}

export function parseSportRecords(rawList: RawSportRecord[]): WorkoutRecord[] {
  const deduped = new Map<string, { record: WorkoutRecord; richness: number }>();

  for (const item of rawList) {
    try {
      const obj = (
        typeof item.value === 'string' ? JSON.parse(item.value) : item.value
      ) as Record<string, unknown>;
      const startRaw = numField(obj, 'start_time', 'time') ?? item.time;
      const endRaw = numField(obj, 'end_time');
      const durRaw = numField(obj, 'duration');
      if (!isValidEpochSec(startRaw)) continue;

      const startTime = Math.floor(startRaw);
      const rawDuration =
        durRaw != null && durRaw > 0
          ? durRaw
          : endRaw != null && endRaw > startTime
            ? endRaw - startTime
            : 0;
      const durationSec = Number.isFinite(rawDuration) ? Math.round(rawDuration) : 0;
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

      const key = `${startTime}:${sportKey}`;
      const richness = workoutRichnessScore(record, isPhoneStream(item.sid));
      const existing = deduped.get(key);
      if (!existing || richness > existing.richness) {
        deduped.set(key, { record, richness });
      }
    } catch {
      // skip malformed sport record
    }
  }

  // Cluster overlapping wearable/app workout mirrors (e.g. `outdoor_running` at t vs `running` at t+2)
  // and keep the highest-richness entry per cluster.
  const candidates = [...deduped.values()].sort((a, b) => a.record.startTime - b.record.startTime);
  const clusters: Array<Array<{ record: WorkoutRecord; richness: number }>> = [];
  for (const item of candidates) {
    let matched: Array<{ record: WorkoutRecord; richness: number }> | null = null;
    for (const cluster of clusters) {
      const overlaps = cluster.some(({ record: other }) => {
        const overlapSec =
          Math.min(item.record.endTime, other.endTime) -
          Math.max(item.record.startTime, other.startTime);
        if (overlapSec <= 0) return false;
        const minSpan = Math.max(
          1,
          Math.min(item.record.endTime - item.record.startTime, other.endTime - other.startTime),
        );
        return overlapSec / minSpan >= 0.8;
      });
      if (overlaps) {
        matched = cluster;
        break;
      }
    }
    if (matched) matched.push(item);
    else clusters.push([item]);
  }

  return clusters
    .map((cluster) =>
      cluster.reduce((best, cur) =>
        cur.richness > best.richness ||
        (cur.richness === best.richness && cur.record.durationSec > best.record.durationSec)
          ? cur
          : best,
      ).record,
    )
    .sort((a, b) => b.startTime - a.startTime);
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
