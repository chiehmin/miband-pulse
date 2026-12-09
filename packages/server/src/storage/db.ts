import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  HeartRateSample,
  MiCredentials,
  RestingHrSample,
  SleepSession,
  SleepStage,
  SpO2Sample,
  StepsRecord,
} from '../miclient/types.js';
import { formatDateInTz } from '../miclient/parsers.js';
import { decryptString, encryptString } from './secret.js';

export interface UserProfileSettings {
  age: number;
  sex: 'male' | 'female' | 'other';
  customMaxHr: number | null;
  baseSleepNeedMin: number;
  syncIntervalMinutes: number;
  language: 'zh-TW' | 'en';
}

export const DEFAULT_USER_PROFILE: UserProfileSettings = {
  age: 30,
  sex: 'male',
  customMaxHr: null,
  baseSleepNeedMin: 450,
  syncIntervalMinutes: 60,
  language: 'zh-TW',
};

export interface StoredSleepRow {
  startTime: number;
  endTime: number;
  date: string;
  durationMin: number;
  deepMin: number;
  lightMin: number;
  remMin: number;
  awakeMin: number;
  efficiency: number;
  stages: SleepStage[];
  avgHrvMs: number | null;
  minHrvMs: number | null;
  maxHrvMs: number | null;
  hrvAnalysisTimeSec: number | null;
  avgHr: number | null;
}

export interface SyncStatusInfo {
  lastSyncAt: number | null;
  lastSyncStatus: 'idle' | 'syncing' | 'ok' | 'error';
  lastSyncError: string | null;
  lastCounts: {
    heartRate: number;
    restingHr: number;
    sleep: number;
    spo2: number;
    steps: number;
  } | null;
}

export class PulseDatabase {
  readonly db: DatabaseSync;

  constructor(
    dbPath: string,
    private readonly masterKey: Buffer,
  ) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS kv_store (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS heart_rate_samples (
        ts INTEGER PRIMARY KEY,
        date TEXT NOT NULL,
        bpm INTEGER NOT NULL,
        source TEXT NOT NULL DEFAULT 'heart_rate'
      );
      CREATE INDEX IF NOT EXISTS idx_hr_date ON heart_rate_samples(date);

      CREATE TABLE IF NOT EXISTS resting_hr_daily (
        date TEXT PRIMARY KEY,
        ts INTEGER NOT NULL,
        bpm INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sleep_sessions (
        start_ts INTEGER PRIMARY KEY,
        end_ts INTEGER NOT NULL,
        date TEXT NOT NULL,
        duration_min INTEGER NOT NULL,
        deep_min INTEGER NOT NULL,
        light_min INTEGER NOT NULL,
        rem_min INTEGER NOT NULL,
        awake_min INTEGER NOT NULL,
        efficiency INTEGER NOT NULL,
        stages_json TEXT NOT NULL,
        avg_hrv REAL,
        min_hrv REAL,
        max_hrv REAL,
        hrv_ts INTEGER,
        avg_hr INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_sleep_date ON sleep_sessions(date);

      CREATE TABLE IF NOT EXISTS spo2_samples (
        ts INTEGER PRIMARY KEY,
        date TEXT NOT NULL,
        value INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_spo2_date ON spo2_samples(date);

      CREATE TABLE IF NOT EXISTS steps_hourly (
        ts INTEGER PRIMARY KEY,
        date TEXT NOT NULL,
        steps INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_steps_date ON steps_hourly(date);
    `);
  }

  close(): void {
    this.db.close();
  }

  // --- Key-Value helpers ---

  private setKv(key: string, value: string): void {
    const stmt = this.db.prepare(
      `INSERT INTO kv_store (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    );
    stmt.run(key, value, Math.floor(Date.now() / 1000));
  }

  private getKv(key: string): string | null {
    const stmt = this.db.prepare('SELECT value FROM kv_store WHERE key = ?');
    const row = stmt.get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  private deleteKv(key: string): void {
    this.db.prepare('DELETE FROM kv_store WHERE key = ?').run(key);
  }

  // --- Mi Credentials (AES-256-GCM encrypted at rest) ---

  saveMiCredentials(creds: MiCredentials): void {
    const encrypted = encryptString(JSON.stringify(creds), this.masterKey);
    this.setKv('mi_credentials', encrypted);
    this.setKv('mi_device_id', creds.deviceId);
  }

  loadMiCredentials(): MiCredentials | null {
    const encrypted = this.getKv('mi_credentials');
    if (!encrypted) return null;
    try {
      return JSON.parse(decryptString(encrypted, this.masterKey)) as MiCredentials;
    } catch {
      return null;
    }
  }

  clearMiCredentials(): void {
    this.deleteKv('mi_credentials');
  }

  getStableDeviceId(): string | null {
    return this.getKv('mi_device_id');
  }

  // --- User Profile ---

  getUserProfile(): UserProfileSettings {
    const raw = this.getKv('user_profile');
    if (!raw) return { ...DEFAULT_USER_PROFILE };
    try {
      return { ...DEFAULT_USER_PROFILE, ...(JSON.parse(raw) as Partial<UserProfileSettings>) };
    } catch {
      return { ...DEFAULT_USER_PROFILE };
    }
  }

  saveUserProfile(partial: Partial<UserProfileSettings>): UserProfileSettings {
    const current = this.getUserProfile();
    const next: UserProfileSettings = {
      age:
        typeof partial.age === 'number' && partial.age >= 10 && partial.age <= 110
          ? Math.round(partial.age)
          : current.age,
      sex:
        partial.sex === 'male' || partial.sex === 'female' || partial.sex === 'other'
          ? partial.sex
          : current.sex,
      customMaxHr:
        partial.customMaxHr === null
          ? null
          : typeof partial.customMaxHr === 'number' &&
              partial.customMaxHr >= 120 &&
              partial.customMaxHr <= 230
            ? Math.round(partial.customMaxHr)
            : current.customMaxHr,
      baseSleepNeedMin:
        typeof partial.baseSleepNeedMin === 'number' &&
        partial.baseSleepNeedMin >= 240 &&
        partial.baseSleepNeedMin <= 720
          ? Math.round(partial.baseSleepNeedMin)
          : current.baseSleepNeedMin,
      syncIntervalMinutes:
        typeof partial.syncIntervalMinutes === 'number' &&
        partial.syncIntervalMinutes >= 0 &&
        partial.syncIntervalMinutes <= 1440
          ? Math.round(partial.syncIntervalMinutes)
          : current.syncIntervalMinutes,
      language:
        partial.language === 'zh-TW' || partial.language === 'en'
          ? partial.language
          : current.language,
    };
    this.setKv('user_profile', JSON.stringify(next));
    return next;
  }

  // --- Sync Status ---

  getSyncStatus(): SyncStatusInfo {
    const raw = this.getKv('sync_status');
    if (!raw) {
      return {
        lastSyncAt: null,
        lastSyncStatus: 'idle',
        lastSyncError: null,
        lastCounts: null,
      };
    }
    try {
      return JSON.parse(raw) as SyncStatusInfo;
    } catch {
      return {
        lastSyncAt: null,
        lastSyncStatus: 'idle',
        lastSyncError: null,
        lastCounts: null,
      };
    }
  }

  saveSyncStatus(status: SyncStatusInfo): void {
    this.setKv('sync_status', JSON.stringify(status));
  }

  // --- Upserts ---

  upsertHeartRateSamples(samples: HeartRateSample[], timeZone: string): number {
    if (samples.length === 0) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO heart_rate_samples (ts, date, bpm, source) VALUES (?, ?, ?, ?)
       ON CONFLICT(ts) DO UPDATE SET bpm = excluded.bpm, source = excluded.source`,
    );
    this.db.exec('BEGIN');
    try {
      for (const s of samples) {
        stmt.run(s.timestamp, formatDateInTz(s.timestamp, timeZone), s.bpm, s.source ?? 'heart_rate');
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return samples.length;
  }

  upsertRestingHr(samples: RestingHrSample[]): number {
    if (samples.length === 0) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO resting_hr_daily (date, ts, bpm) VALUES (?, ?, ?)
       ON CONFLICT(date) DO UPDATE SET ts = excluded.ts, bpm = excluded.bpm`,
    );
    this.db.exec('BEGIN');
    try {
      for (const s of samples) {
        stmt.run(s.date, s.timestamp, s.bpm);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return samples.length;
  }

  upsertSleepSessions(sessions: SleepSession[], timeZone: string): number {
    if (sessions.length === 0) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO sleep_sessions (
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
    );
    this.db.exec('BEGIN');
    try {
      for (const s of sessions) {
        // Assign sleep session to wake-up date (standard for Recovery morning reports)
        const date = formatDateInTz(s.endTime, timeZone);
        stmt.run(
          s.startTime,
          s.endTime,
          date,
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
        );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return sessions.length;
  }

  upsertSpO2(samples: SpO2Sample[], timeZone: string): number {
    if (samples.length === 0) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO spo2_samples (ts, date, value) VALUES (?, ?, ?)
       ON CONFLICT(ts) DO UPDATE SET value = excluded.value`,
    );
    this.db.exec('BEGIN');
    try {
      for (const s of samples) {
        stmt.run(s.timestamp, formatDateInTz(s.timestamp, timeZone), s.value);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return samples.length;
  }

  upsertSteps(records: StepsRecord[], timeZone: string): number {
    if (records.length === 0) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO steps_hourly (ts, date, steps) VALUES (?, ?, ?)
       ON CONFLICT(ts) DO UPDATE SET steps = MAX(steps_hourly.steps, excluded.steps)`,
    );
    this.db.exec('BEGIN');
    try {
      for (const r of records) {
        stmt.run(r.timestamp, formatDateInTz(r.timestamp, timeZone), r.steps);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return records.length;
  }

  // --- Queries ---

  getHeartRateByDate(date: string): HeartRateSample[] {
    const rows = this.db
      .prepare('SELECT ts, bpm, source FROM heart_rate_samples WHERE date = ? ORDER BY ts ASC')
      .all(date) as Array<{ ts: number; bpm: number; source: string }>;
    return rows.map((r) => ({ timestamp: r.ts, bpm: r.bpm, source: r.source }));
  }

  getHeartRateByDateRange(startDate: string, endDate: string): Map<string, HeartRateSample[]> {
    const rows = this.db
      .prepare(
        'SELECT ts, date, bpm, source FROM heart_rate_samples WHERE date >= ? AND date <= ? ORDER BY ts ASC',
      )
      .all(startDate, endDate) as Array<{ ts: number; date: string; bpm: number; source: string }>;
    const map = new Map<string, HeartRateSample[]>();
    for (const r of rows) {
      let arr = map.get(r.date);
      if (!arr) {
        arr = [];
        map.set(r.date, arr);
      }
      arr.push({ timestamp: r.ts, bpm: r.bpm, source: r.source });
    }
    return map;
  }

  getRestingHrRange(startDate: string, endDate: string): Map<string, number> {
    const rows = this.db
      .prepare('SELECT date, bpm FROM resting_hr_daily WHERE date >= ? AND date <= ?')
      .all(startDate, endDate) as Array<{ date: string; bpm: number }>;
    const map = new Map<string, number>();
    for (const r of rows) map.set(r.date, r.bpm);
    return map;
  }

  getSleepSessionsByDateRange(startDate: string, endDate: string): StoredSleepRow[] {
    const rows = this.db
      .prepare(
        `SELECT start_ts, end_ts, date, duration_min, deep_min, light_min, rem_min, awake_min,
                efficiency, stages_json, avg_hrv, min_hrv, max_hrv, hrv_ts, avg_hr
         FROM sleep_sessions WHERE date >= ? AND date <= ? ORDER BY start_ts ASC`,
      )
      .all(startDate, endDate) as Array<{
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
    }>;

    return rows.map((r) => ({
      startTime: r.start_ts,
      endTime: r.end_ts,
      date: r.date,
      durationMin: r.duration_min,
      deepMin: r.deep_min,
      lightMin: r.light_min,
      remMin: r.rem_min,
      awakeMin: r.awake_min,
      efficiency: r.efficiency,
      stages: JSON.parse(r.stages_json) as SleepStage[],
      avgHrvMs: r.avg_hrv,
      minHrvMs: r.min_hrv,
      maxHrvMs: r.max_hrv,
      hrvAnalysisTimeSec: r.hrv_ts,
      avgHr: r.avg_hr,
    }));
  }

  getSpO2ByDateRange(startDate: string, endDate: string): Map<string, number[]> {
    const rows = this.db
      .prepare('SELECT date, value FROM spo2_samples WHERE date >= ? AND date <= ? ORDER BY ts ASC')
      .all(startDate, endDate) as Array<{ date: string; value: number }>;
    const map = new Map<string, number[]>();
    for (const r of rows) {
      let arr = map.get(r.date);
      if (!arr) {
        arr = [];
        map.set(r.date, arr);
      }
      arr.push(r.value);
    }
    return map;
  }

  getStepsByDateRange(startDate: string, endDate: string): Map<string, number> {
    const rows = this.db
      .prepare(
        'SELECT date, SUM(steps) as total FROM steps_hourly WHERE date >= ? AND date <= ? GROUP BY date',
      )
      .all(startDate, endDate) as Array<{ date: string; total: number }>;
    const map = new Map<string, number>();
    for (const r of rows) map.set(r.date, Number(r.total ?? 0));
    return map;
  }
}
