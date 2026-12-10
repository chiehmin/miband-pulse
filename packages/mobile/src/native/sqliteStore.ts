import { Capacitor } from '@capacitor/core';
import {
  CapacitorSQLite,
  capSQLiteSet,
  SQLiteConnection,
  SQLiteDBConnection,
} from '@capacitor-community/sqlite';
import {
  AsyncPulseDataReader,
  DEFAULT_USER_PROFILE,
  EMPTY_SYNC_STATUS,
  formatDateInTz,
  HeartRateSample,
  normalizeUserProfilePatch,
  ParsedSyncBatch,
  shiftIsoDate,
  SleepStage,
  STANDALONE_SQLITE_SCHEMA_STATEMENTS,
  StoredSleepRow,
  StoredWorkoutRow,
  SyncResult,
  SyncStatusInfo,
  UserProfileSettings,
  WorkoutHrZonesSec,
} from '@miband-pulse/core';

const DB_NAME = 'miband_pulse';
const RETENTION_DAYS = 65;
const BATCH_CHUNK_SIZE = 400;

export interface MobileHealthStore extends AsyncPulseDataReader {
  init(): Promise<void>;
  saveUserProfile(partial: Partial<UserProfileSettings>): Promise<UserProfileSettings>;
  getSyncStatus(): Promise<SyncStatusInfo>;
  saveSyncStatus(status: SyncStatusInfo): Promise<void>;
  upsertBatch(batch: ParsedSyncBatch, timeZone: string): Promise<SyncResult>;
  pruneOldData(timeZone: string, retentionDays?: number): Promise<void>;
  clearHealthMetrics(): Promise<void>;
}

async function runChunkedSet(db: SQLiteDBConnection, statements: capSQLiteSet[]): Promise<void> {
  for (let i = 0; i < statements.length; i += BATCH_CHUNK_SIZE) {
    const chunk = statements.slice(i, i + BATCH_CHUNK_SIZE);
    await db.executeSet(chunk, true);
  }
}

/**
 * On-device SQLite persistence store backed by `@capacitor-community/sqlite`.
 * Keeps up to 65 days of Mi Fitness health & workout history on Android & iOS.
 */
export class CapacitorSqliteHealthStore implements MobileHealthStore {
  private readonly sqlite = new SQLiteConnection(CapacitorSQLite);
  private db: SQLiteDBConnection | null = null;
  private initPromise: Promise<void> | null = null;

  async init(): Promise<void> {
    if (this.db) return;
    if (!this.initPromise) {
      this.initPromise = this.openAndMigrate().catch((err) => {
        this.initPromise = null;
        throw err;
      });
    }
    return this.initPromise;
  }

  private async openAndMigrate(): Promise<void> {
    const consistency = await this.sqlite.checkConnectionsConsistency();
    const isConn = (await this.sqlite.isConnection(DB_NAME, false)).result;

    if (consistency.result && isConn) {
      this.db = await this.sqlite.retrieveConnection(DB_NAME, false);
    } else {
      this.db = await this.sqlite.createConnection(DB_NAME, false, 'no-encryption', 1, false);
    }

    const isOpen = (await this.db.isDBOpen()).result;
    if (!isOpen) {
      await this.db.open();
    }

    await this.db.execute(STANDALONE_SQLITE_SCHEMA_STATEMENTS.join('\n'));
  }

  private async ensureDb(): Promise<SQLiteDBConnection> {
    await this.init();
    if (!this.db) {
      throw new Error('SQLite database failed to initialize.');
    }
    return this.db;
  }

  private async getKv(key: string): Promise<string | null> {
    const db = await this.ensureDb();
    const res = await db.query('SELECT value FROM kv_store WHERE key = ?', [key]);
    const row = res.values?.[0] as { value?: string } | undefined;
    return row?.value ?? null;
  }

  private async setKv(key: string, value: string): Promise<void> {
    const db = await this.ensureDb();
    await db.run(
      `INSERT INTO kv_store (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [key, value, Math.floor(Date.now() / 1000)],
    );
  }

  async getUserProfile(): Promise<UserProfileSettings> {
    const raw = await this.getKv('user_profile');
    if (!raw) return { ...DEFAULT_USER_PROFILE };
    try {
      return { ...DEFAULT_USER_PROFILE, ...(JSON.parse(raw) as Partial<UserProfileSettings>) };
    } catch {
      return { ...DEFAULT_USER_PROFILE };
    }
  }

  async saveUserProfile(partial: Partial<UserProfileSettings>): Promise<UserProfileSettings> {
    const current = await this.getUserProfile();
    const next = normalizeUserProfilePatch(current, partial);
    await this.setKv('user_profile', JSON.stringify(next));
    return next;
  }

  async getSyncStatus(): Promise<SyncStatusInfo> {
    const raw = await this.getKv('sync_status');
    if (!raw) return { ...EMPTY_SYNC_STATUS };
    try {
      return JSON.parse(raw) as SyncStatusInfo;
    } catch {
      return { ...EMPTY_SYNC_STATUS };
    }
  }

  async saveSyncStatus(status: SyncStatusInfo): Promise<void> {
    await this.setKv('sync_status', JSON.stringify(status));
  }

  async upsertBatch(batch: ParsedSyncBatch, timeZone: string): Promise<SyncResult> {
    const db = await this.ensureDb();

    if (batch.heartRate.length > 0) {
      const hrSet: capSQLiteSet[] = batch.heartRate.map((s) => ({
        statement: `INSERT INTO heart_rate_samples (ts, date, bpm, source) VALUES (?, ?, ?, ?)
                    ON CONFLICT(ts) DO UPDATE SET bpm = excluded.bpm, source = excluded.source`,
        values: [s.timestamp, formatDateInTz(s.timestamp, timeZone), s.bpm, s.source ?? 'heart_rate'],
      }));
      await runChunkedSet(db, hrSet);
    }

    if (batch.restingHr.length > 0) {
      const rhrSet: capSQLiteSet[] = batch.restingHr.map((s) => ({
        statement: `INSERT INTO resting_hr_daily (date, ts, bpm) VALUES (?, ?, ?)
                    ON CONFLICT(date) DO UPDATE SET ts = excluded.ts, bpm = excluded.bpm`,
        values: [s.date, s.timestamp, s.bpm],
      }));
      await runChunkedSet(db, rhrSet);
    }

    if (batch.sleep.length > 0) {
      const sleepSet: capSQLiteSet[] = batch.sleep.map((s) => ({
        statement: `INSERT INTO sleep_sessions (
                      start_ts, end_ts, date, duration_min, deep_min, light_min, rem_min, awake_min,
                      efficiency, stages_json, avg_hrv, min_hrv, max_hrv, hrv_ts, avg_hr
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(start_ts) DO UPDATE SET
                      end_ts = excluded.end_ts,
                      date = excluded.date,
                      duration_min = excluded.duration_min,
                      deep_min = excluded.deep_min,
                      light_min = excluded.light_min,
                      rem_min = excluded.rem_min,
                      awake_min = excluded.awake_min,
                      efficiency = excluded.efficiency,
                      stages_json = excluded.stages_json,
                      avg_hrv = COALESCE(excluded.avg_hrv, sleep_sessions.avg_hrv),
                      min_hrv = COALESCE(excluded.min_hrv, sleep_sessions.min_hrv),
                      max_hrv = COALESCE(excluded.max_hrv, sleep_sessions.max_hrv),
                      hrv_ts = COALESCE(excluded.hrv_ts, sleep_sessions.hrv_ts),
                      avg_hr = COALESCE(excluded.avg_hr, sleep_sessions.avg_hr)`,
        values: [
          s.startTime,
          s.endTime,
          formatDateInTz(s.endTime, timeZone),
          s.durationMin,
          s.deepMin,
          s.lightMin,
          s.remMin,
          s.awakeMin,
          s.efficiency,
          JSON.stringify(s.stages),
          s.avgHrvMs,
          s.minHrvMs,
          s.maxHrvMs,
          s.hrvAnalysisTimeSec,
          s.avgHr,
        ],
      }));
      await runChunkedSet(db, sleepSet);
    }

    if (batch.spo2.length > 0) {
      const spo2Set: capSQLiteSet[] = batch.spo2.map((s) => ({
        statement: `INSERT INTO spo2_samples (ts, date, value) VALUES (?, ?, ?)
                    ON CONFLICT(ts) DO UPDATE SET value = excluded.value`,
        values: [s.timestamp, formatDateInTz(s.timestamp, timeZone), s.value],
      }));
      await runChunkedSet(db, spo2Set);
    }

    if (batch.steps.length > 0) {
      const stepsSet: capSQLiteSet[] = batch.steps.map((r) => ({
        statement: `INSERT INTO steps_hourly (ts, date, steps) VALUES (?, ?, ?)
                    ON CONFLICT(ts) DO UPDATE SET steps = MAX(steps_hourly.steps, excluded.steps)`,
        values: [r.timestamp, formatDateInTz(r.timestamp, timeZone), r.steps],
      }));
      await runChunkedSet(db, stepsSet);
    }

    if (batch.calories.length > 0) {
      const calSet: capSQLiteSet[] = batch.calories.map((r) => ({
        statement: `INSERT INTO calories_hourly (ts, date, calories) VALUES (?, ?, ?)
                    ON CONFLICT(ts) DO UPDATE SET calories = MAX(calories_hourly.calories, excluded.calories)`,
        values: [r.timestamp, formatDateInTz(r.timestamp, timeZone), r.calories],
      }));
      await runChunkedSet(db, calSet);
    }

    if (batch.workouts.length > 0) {
      const workoutSet: capSQLiteSet[] = batch.workouts.map((w) => ({
        statement: `INSERT INTO workouts (
                      start_ts, end_ts, date, sport_key, category, sport_type,
                      duration_sec, distance_m, calories, avg_hr, max_hr, min_hr,
                      avg_pace, max_speed, steps, avg_cadence, zones_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(start_ts, sport_key) DO UPDATE SET
                      end_ts = excluded.end_ts,
                      date = excluded.date,
                      category = excluded.category,
                      sport_type = excluded.sport_type,
                      duration_sec = excluded.duration_sec,
                      distance_m = excluded.distance_m,
                      calories = excluded.calories,
                      avg_hr = excluded.avg_hr,
                      max_hr = excluded.max_hr,
                      min_hr = excluded.min_hr,
                      avg_pace = excluded.avg_pace,
                      max_speed = excluded.max_speed,
                      steps = excluded.steps,
                      avg_cadence = excluded.avg_cadence,
                      zones_json = excluded.zones_json`,
        values: [
          w.startTime,
          w.endTime,
          formatDateInTz(w.startTime, timeZone),
          w.sportKey,
          w.category,
          w.sportType,
          w.durationSec,
          w.distanceM,
          w.calories,
          w.avgHr,
          w.maxHr,
          w.minHr,
          w.avgPaceSecPerKm,
          w.maxSpeedKmh,
          w.steps,
          w.avgCadence,
          JSON.stringify(w.zonesSec),
        ],
      }));
      await runChunkedSet(db, workoutSet);
    }

    return {
      heartRate: batch.heartRate.length,
      restingHr: batch.restingHr.length,
      sleep: batch.sleep.length,
      spo2: batch.spo2.length,
      steps: batch.steps.length,
      calories: batch.calories.length,
      workouts: batch.workouts.length,
      hrvSessionsFound: batch.sleep.filter((s) => s.avgHrvMs != null).length,
    };
  }

  async pruneOldData(timeZone: string, retentionDays = RETENTION_DAYS): Promise<void> {
    const db = await this.ensureDb();
    const today = formatDateInTz(Math.floor(Date.now() / 1000), timeZone);
    const cutoffDate = shiftIsoDate(today, -Math.max(60, retentionDays));
    const tables = [
      'heart_rate_samples',
      'resting_hr_daily',
      'sleep_sessions',
      'spo2_samples',
      'steps_hourly',
      'calories_hourly',
      'workouts',
    ];
    await db.executeSet(
      tables.map((t) => ({
        statement: `DELETE FROM ${t} WHERE date < ?`,
        values: [cutoffDate],
      })),
      true,
    );
  }

  async clearHealthMetrics(): Promise<void> {
    const db = await this.ensureDb();
    await db.execute(
      `DELETE FROM heart_rate_samples;
       DELETE FROM resting_hr_daily;
       DELETE FROM sleep_sessions;
       DELETE FROM spo2_samples;
       DELETE FROM steps_hourly;
       DELETE FROM calories_hourly;
       DELETE FROM workouts;`,
    );
    await this.saveSyncStatus({ ...EMPTY_SYNC_STATUS });
  }

  async getHeartRateByDateRange(
    startDate: string,
    endDate: string,
  ): Promise<Map<string, HeartRateSample[]>> {
    const db = await this.ensureDb();
    const res = await db.query(
      'SELECT ts, date, bpm, source FROM heart_rate_samples WHERE date >= ? AND date <= ? ORDER BY ts ASC',
      [startDate, endDate],
    );
    const map = new Map<string, HeartRateSample[]>();
    for (const r of (res.values ?? []) as Array<{
      ts: number;
      date: string;
      bpm: number;
      source: string;
    }>) {
      let arr = map.get(r.date);
      if (!arr) {
        arr = [];
        map.set(r.date, arr);
      }
      arr.push({ timestamp: r.ts, bpm: r.bpm, source: r.source });
    }
    return map;
  }

  async getRestingHrRange(startDate: string, endDate: string): Promise<Map<string, number>> {
    const db = await this.ensureDb();
    const res = await db.query(
      'SELECT date, bpm FROM resting_hr_daily WHERE date >= ? AND date <= ?',
      [startDate, endDate],
    );
    const map = new Map<string, number>();
    for (const r of (res.values ?? []) as Array<{ date: string; bpm: number }>) {
      map.set(r.date, r.bpm);
    }
    return map;
  }

  async getSleepSessionsByDateRange(
    startDate: string,
    endDate: string,
  ): Promise<StoredSleepRow[]> {
    const db = await this.ensureDb();
    const res = await db.query(
      `SELECT start_ts, end_ts, date, duration_min, deep_min, light_min, rem_min, awake_min,
              efficiency, stages_json, avg_hrv, min_hrv, max_hrv, hrv_ts, avg_hr
       FROM sleep_sessions WHERE date >= ? AND date <= ? ORDER BY start_ts ASC`,
      [startDate, endDate],
    );
    return ((res.values ?? []) as Array<{
      start_ts: number;
      end_ts: number;
      date: string;
      duration_min: number;
      deep_min: number;
      light_min: number;
      rem_min: number;
      awake_min: number;
      efficiency: number;
      stages_json: string;
      avg_hrv: number | null;
      min_hrv: number | null;
      max_hrv: number | null;
      hrv_ts: number | null;
      avg_hr: number | null;
    }>).map((r) => ({
      startTime: r.start_ts,
      endTime: r.end_ts,
      date: r.date,
      durationMin: r.duration_min,
      deepMin: r.deep_min,
      lightMin: r.light_min,
      remMin: r.rem_min,
      awakeMin: r.awake_min,
      efficiency: r.efficiency,
      stages: JSON.parse(r.stages_json || '[]') as SleepStage[],
      avgHrvMs: r.avg_hrv,
      minHrvMs: r.min_hrv,
      maxHrvMs: r.max_hrv,
      hrvAnalysisTimeSec: r.hrv_ts,
      avgHr: r.avg_hr,
    }));
  }

  async getSpO2ByDateRange(startDate: string, endDate: string): Promise<Map<string, number[]>> {
    const db = await this.ensureDb();
    const res = await db.query(
      'SELECT date, value FROM spo2_samples WHERE date >= ? AND date <= ? ORDER BY ts ASC',
      [startDate, endDate],
    );
    const map = new Map<string, number[]>();
    for (const r of (res.values ?? []) as Array<{ date: string; value: number }>) {
      let arr = map.get(r.date);
      if (!arr) {
        arr = [];
        map.set(r.date, arr);
      }
      arr.push(r.value);
    }
    return map;
  }

  async getSpO2SamplesByTimestampRange(startTs: number, endTs: number): Promise<number[]> {
    const db = await this.ensureDb();
    const res = await db.query(
      'SELECT value FROM spo2_samples WHERE ts >= ? AND ts <= ? ORDER BY ts ASC',
      [Math.floor(startTs), Math.floor(endTs)],
    );
    return ((res.values ?? []) as Array<{ value: number }>).map((r) => r.value);
  }

  async getStepsByDateRange(startDate: string, endDate: string): Promise<Map<string, number>> {
    const db = await this.ensureDb();
    const res = await db.query(
      'SELECT date, SUM(steps) as total FROM steps_hourly WHERE date >= ? AND date <= ? GROUP BY date',
      [startDate, endDate],
    );
    const map = new Map<string, number>();
    for (const r of (res.values ?? []) as Array<{ date: string; total: number }>) {
      map.set(r.date, Number(r.total ?? 0));
    }
    return map;
  }

  async getCaloriesByDateRange(startDate: string, endDate: string): Promise<Map<string, number>> {
    const db = await this.ensureDb();
    const res = await db.query(
      'SELECT date, SUM(calories) as total FROM calories_hourly WHERE date >= ? AND date <= ? GROUP BY date',
      [startDate, endDate],
    );
    const map = new Map<string, number>();
    for (const r of (res.values ?? []) as Array<{ date: string; total: number }>) {
      map.set(r.date, Number(r.total ?? 0));
    }
    return map;
  }

  async getWorkoutsByDateRange(startDate: string, endDate: string): Promise<StoredWorkoutRow[]> {
    const db = await this.ensureDb();
    const res = await db.query(
      `SELECT start_ts, end_ts, date, sport_key, category, sport_type,
              duration_sec, distance_m, calories, avg_hr, max_hr, min_hr,
              avg_pace, max_speed, steps, avg_cadence, zones_json
       FROM workouts WHERE date >= ? AND date <= ? ORDER BY start_ts DESC`,
      [startDate, endDate],
    );
    return ((res.values ?? []) as Array<{
      start_ts: number;
      end_ts: number;
      date: string;
      sport_key: string;
      category: string;
      sport_type: number | null;
      duration_sec: number;
      distance_m: number | null;
      calories: number | null;
      avg_hr: number | null;
      max_hr: number | null;
      min_hr: number | null;
      avg_pace: number | null;
      max_speed: number | null;
      steps: number | null;
      avg_cadence: number | null;
      zones_json: string;
    }>).map((r) => ({
      startTime: r.start_ts,
      endTime: r.end_ts,
      date: r.date,
      sportKey: r.sport_key,
      category: r.category,
      sportType: r.sport_type,
      durationSec: r.duration_sec,
      distanceM: r.distance_m,
      calories: r.calories,
      avgHr: r.avg_hr,
      maxHr: r.max_hr,
      minHr: r.min_hr,
      avgPaceSecPerKm: r.avg_pace,
      maxSpeedKmh: r.max_speed,
      steps: r.steps,
      avgCadence: r.avg_cadence,
      zonesSec: JSON.parse(r.zones_json || '{}') as WorkoutHrZonesSec,
    }));
  }
}

/**
 * Lightweight in-memory store used for non-native browser preview and automated tests.
 */
export class InMemoryHealthStore implements MobileHealthStore {
  private profile: UserProfileSettings = { ...DEFAULT_USER_PROFILE };
  private syncStatus: SyncStatusInfo = { ...EMPTY_SYNC_STATUS };
  private readonly hr = new Map<number, { date: string; sample: HeartRateSample }>();
  private readonly rhr = new Map<string, { ts: number; bpm: number }>();
  private readonly sleep = new Map<number, StoredSleepRow>();
  private readonly spo2 = new Map<number, { date: string; value: number }>();
  private readonly steps = new Map<number, { date: string; steps: number }>();
  private readonly calories = new Map<number, { date: string; calories: number }>();
  private readonly workouts = new Map<string, StoredWorkoutRow>();

  async init(): Promise<void> {}

  async getUserProfile(): Promise<UserProfileSettings> {
    return { ...this.profile };
  }

  async saveUserProfile(partial: Partial<UserProfileSettings>): Promise<UserProfileSettings> {
    this.profile = normalizeUserProfilePatch(this.profile, partial);
    return { ...this.profile };
  }

  async getSyncStatus(): Promise<SyncStatusInfo> {
    return { ...this.syncStatus };
  }

  async saveSyncStatus(status: SyncStatusInfo): Promise<void> {
    this.syncStatus = { ...status };
  }

  async upsertBatch(batch: ParsedSyncBatch, timeZone: string): Promise<SyncResult> {
    for (const s of batch.heartRate) {
      this.hr.set(s.timestamp, {
        date: formatDateInTz(s.timestamp, timeZone),
        sample: { ...s },
      });
    }
    for (const s of batch.restingHr) {
      this.rhr.set(s.date, { ts: s.timestamp, bpm: s.bpm });
    }
    for (const s of batch.sleep) {
      const existing = this.sleep.get(s.startTime);
      this.sleep.set(s.startTime, {
        startTime: s.startTime,
        endTime: s.endTime,
        date: formatDateInTz(s.endTime, timeZone),
        durationMin: s.durationMin,
        deepMin: s.deepMin,
        lightMin: s.lightMin,
        remMin: s.remMin,
        awakeMin: s.awakeMin,
        efficiency: s.efficiency,
        stages: s.stages,
        avgHrvMs: s.avgHrvMs ?? existing?.avgHrvMs ?? null,
        minHrvMs: s.minHrvMs ?? existing?.minHrvMs ?? null,
        maxHrvMs: s.maxHrvMs ?? existing?.maxHrvMs ?? null,
        hrvAnalysisTimeSec: s.hrvAnalysisTimeSec ?? existing?.hrvAnalysisTimeSec ?? null,
        avgHr: s.avgHr ?? existing?.avgHr ?? null,
      });
    }
    for (const s of batch.spo2) {
      this.spo2.set(s.timestamp, {
        date: formatDateInTz(s.timestamp, timeZone),
        value: s.value,
      });
    }
    for (const r of batch.steps) {
      const prev = this.steps.get(r.timestamp)?.steps ?? 0;
      this.steps.set(r.timestamp, {
        date: formatDateInTz(r.timestamp, timeZone),
        steps: Math.max(prev, r.steps),
      });
    }
    for (const r of batch.calories) {
      const prev = this.calories.get(r.timestamp)?.calories ?? 0;
      this.calories.set(r.timestamp, {
        date: formatDateInTz(r.timestamp, timeZone),
        calories: Math.max(prev, r.calories),
      });
    }
    for (const w of batch.workouts) {
      this.workouts.set(`${w.startTime}:${w.sportKey}`, {
        ...w,
        date: formatDateInTz(w.startTime, timeZone),
      });
    }

    return {
      heartRate: batch.heartRate.length,
      restingHr: batch.restingHr.length,
      sleep: batch.sleep.length,
      spo2: batch.spo2.length,
      steps: batch.steps.length,
      calories: batch.calories.length,
      workouts: batch.workouts.length,
      hrvSessionsFound: batch.sleep.filter((s) => s.avgHrvMs != null).length,
    };
  }

  async pruneOldData(timeZone: string, retentionDays = RETENTION_DAYS): Promise<void> {
    const today = formatDateInTz(Math.floor(Date.now() / 1000), timeZone);
    const cutoffDate = shiftIsoDate(today, -Math.max(60, retentionDays));
    for (const [k, v] of this.hr.entries()) if (v.date < cutoffDate) this.hr.delete(k);
    for (const [k] of this.rhr.entries()) if (k < cutoffDate) this.rhr.delete(k);
    for (const [k, v] of this.sleep.entries()) if (v.date < cutoffDate) this.sleep.delete(k);
    for (const [k, v] of this.spo2.entries()) if (v.date < cutoffDate) this.spo2.delete(k);
    for (const [k, v] of this.steps.entries()) if (v.date < cutoffDate) this.steps.delete(k);
    for (const [k, v] of this.calories.entries()) if (v.date < cutoffDate) this.calories.delete(k);
    for (const [k, v] of this.workouts.entries()) if (v.date < cutoffDate) this.workouts.delete(k);
  }

  async clearHealthMetrics(): Promise<void> {
    this.hr.clear();
    this.rhr.clear();
    this.sleep.clear();
    this.spo2.clear();
    this.steps.clear();
    this.calories.clear();
    this.workouts.clear();
    this.syncStatus = { ...EMPTY_SYNC_STATUS };
  }

  async getHeartRateByDateRange(
    startDate: string,
    endDate: string,
  ): Promise<Map<string, HeartRateSample[]>> {
    const map = new Map<string, HeartRateSample[]>();
    const rows = [...this.hr.values()]
      .filter((r) => r.date >= startDate && r.date <= endDate)
      .sort((a, b) => a.sample.timestamp - b.sample.timestamp);
    for (const r of rows) {
      let arr = map.get(r.date);
      if (!arr) {
        arr = [];
        map.set(r.date, arr);
      }
      arr.push(r.sample);
    }
    return map;
  }

  async getRestingHrRange(startDate: string, endDate: string): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    for (const [d, v] of this.rhr.entries()) {
      if (d >= startDate && d <= endDate) map.set(d, v.bpm);
    }
    return map;
  }

  async getSleepSessionsByDateRange(
    startDate: string,
    endDate: string,
  ): Promise<StoredSleepRow[]> {
    return [...this.sleep.values()]
      .filter((s) => s.date >= startDate && s.date <= endDate)
      .sort((a, b) => a.startTime - b.startTime);
  }

  async getSpO2ByDateRange(startDate: string, endDate: string): Promise<Map<string, number[]>> {
    const map = new Map<string, number[]>();
    const rows = [...this.spo2.entries()]
      .filter(([, v]) => v.date >= startDate && v.date <= endDate)
      .sort(([a], [b]) => a - b);
    for (const [, v] of rows) {
      let arr = map.get(v.date);
      if (!arr) {
        arr = [];
        map.set(v.date, arr);
      }
      arr.push(v.value);
    }
    return map;
  }

  async getSpO2SamplesByTimestampRange(startTs: number, endTs: number): Promise<number[]> {
    return [...this.spo2.entries()]
      .filter(([ts]) => ts >= Math.floor(startTs) && ts <= Math.floor(endTs))
      .sort(([a], [b]) => a - b)
      .map(([, v]) => v.value);
  }

  async getStepsByDateRange(startDate: string, endDate: string): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    for (const v of this.steps.values()) {
      if (v.date >= startDate && v.date <= endDate) {
        map.set(v.date, (map.get(v.date) ?? 0) + v.steps);
      }
    }
    return map;
  }

  async getCaloriesByDateRange(startDate: string, endDate: string): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    for (const v of this.calories.values()) {
      if (v.date >= startDate && v.date <= endDate) {
        map.set(v.date, (map.get(v.date) ?? 0) + v.calories);
      }
    }
    return map;
  }

  async getWorkoutsByDateRange(startDate: string, endDate: string): Promise<StoredWorkoutRow[]> {
    return [...this.workouts.values()]
      .filter((w) => w.date >= startDate && w.date <= endDate)
      .sort((a, b) => b.startTime - a.startTime);
  }
}

export function createDefaultHealthStore(): MobileHealthStore {
  return Capacitor.isNativePlatform()
    ? new CapacitorSqliteHealthStore()
    : new InMemoryHealthStore();
}
