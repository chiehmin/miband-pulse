import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CaloriesRecord,
  HeartRateSample,
  MiCredentials,
  RestingHrSample,
  SleepSession,
  SleepStage,
  SpO2Sample,
  StepsRecord,
  WorkoutHrZonesSec,
  WorkoutRecord,
} from '../miclient/types.js';
import { formatDateInTz } from '../miclient/parsers.js';
import { decryptString, encryptString } from './secret.js';

export const DEFAULT_USER_ID = 'default';

export type UserRole = 'admin' | 'member';

export interface UserRecord {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  createdAt: number;
  hasPassword: boolean;
}

export interface StoredUserRow extends UserRecord {
  passwordHash: string | null;
}

const USERNAME_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/i;

export interface UserProfileSettings {
  age: number;
  sex: 'male' | 'female' | 'other';
  customMaxHr: number | null;
  heightCm: number | null;
  weightKg: number | null;
  baseSleepNeedMin: number;
  stepGoal: number;
  syncIntervalMinutes: number;
  language: 'zh-TW' | 'en';
}

export const DEFAULT_USER_PROFILE: UserProfileSettings = {
  age: 30,
  sex: 'male',
  customMaxHr: null,
  heightCm: null,
  weightKg: null,
  baseSleepNeedMin: 450,
  stepGoal: 8000,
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

export interface StoredWorkoutRow extends WorkoutRecord {
  date: string;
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
    calories?: number;
    workouts?: number;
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

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        display_name TEXT NOT NULL,
        password_hash TEXT,
        role TEXT NOT NULL DEFAULT 'member',
        created_at INTEGER NOT NULL
      );
    `);

    // Ensure default admin account always exists for backward-compatible upgrades
    this.db
      .prepare(
        `INSERT OR IGNORE INTO users (id, username, display_name, password_hash, role, created_at)
         VALUES (?, 'admin', 'Admin', NULL, 'admin', ?)`,
      )
      .run(DEFAULT_USER_ID, Math.floor(Date.now() / 1000));

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS user_kv (
        user_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, key),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
    `);

    const hrCols = this.db.prepare('PRAGMA table_info(heart_rate_samples)').all() as Array<{
      name: string;
    }>;

    if (hrCols.length > 0 && !hrCols.some((c) => c.name === 'user_id')) {
      this.migrateLegacyV1ToMultiUser();
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS heart_rate_samples (
        user_id TEXT NOT NULL DEFAULT 'default',
        ts INTEGER NOT NULL,
        date TEXT NOT NULL,
        bpm INTEGER NOT NULL,
        source TEXT NOT NULL DEFAULT 'heart_rate',
        PRIMARY KEY (user_id, ts),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_hr_user_date ON heart_rate_samples(user_id, date);

      CREATE TABLE IF NOT EXISTS resting_hr_daily (
        user_id TEXT NOT NULL DEFAULT 'default',
        date TEXT NOT NULL,
        ts INTEGER NOT NULL,
        bpm INTEGER NOT NULL,
        PRIMARY KEY (user_id, date),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS sleep_sessions (
        user_id TEXT NOT NULL DEFAULT 'default',
        start_ts INTEGER NOT NULL,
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
        avg_hr INTEGER,
        PRIMARY KEY (user_id, start_ts),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_sleep_user_date ON sleep_sessions(user_id, date);

      CREATE TABLE IF NOT EXISTS spo2_samples (
        user_id TEXT NOT NULL DEFAULT 'default',
        ts INTEGER NOT NULL,
        date TEXT NOT NULL,
        value INTEGER NOT NULL,
        PRIMARY KEY (user_id, ts),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_spo2_user_date ON spo2_samples(user_id, date);

      CREATE TABLE IF NOT EXISTS steps_hourly (
        user_id TEXT NOT NULL DEFAULT 'default',
        ts INTEGER NOT NULL,
        date TEXT NOT NULL,
        steps INTEGER NOT NULL,
        PRIMARY KEY (user_id, ts),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_steps_user_date ON steps_hourly(user_id, date);

      CREATE TABLE IF NOT EXISTS workouts (
        user_id TEXT NOT NULL DEFAULT 'default',
        start_ts INTEGER NOT NULL,
        end_ts INTEGER NOT NULL,
        date TEXT NOT NULL,
        sport_key TEXT NOT NULL,
        category TEXT NOT NULL,
        sport_type INTEGER,
        duration_sec INTEGER NOT NULL,
        distance_m REAL,
        calories REAL,
        avg_hr INTEGER,
        max_hr INTEGER,
        min_hr INTEGER,
        avg_pace REAL,
        max_speed REAL,
        steps INTEGER,
        avg_cadence INTEGER,
        zones_json TEXT NOT NULL,
        PRIMARY KEY (user_id, start_ts, sport_key),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_workouts_user_date ON workouts(user_id, date);

      CREATE TABLE IF NOT EXISTS calories_hourly (
        user_id TEXT NOT NULL DEFAULT 'default',
        ts INTEGER NOT NULL,
        date TEXT NOT NULL,
        calories INTEGER NOT NULL,
        PRIMARY KEY (user_id, ts),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_calories_user_date ON calories_hourly(user_id, date);
    `);

    this.setKv('schema_version', '2');
  }

  private migrateLegacyV1ToMultiUser(): void {
    this.db.exec('PRAGMA foreign_keys = OFF;');
    this.db.exec('BEGIN;');
    try {
      this.db.exec(`
        CREATE TABLE heart_rate_samples_v2 (
          user_id TEXT NOT NULL DEFAULT 'default',
          ts INTEGER NOT NULL,
          date TEXT NOT NULL,
          bpm INTEGER NOT NULL,
          source TEXT NOT NULL DEFAULT 'heart_rate',
          PRIMARY KEY (user_id, ts),
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        INSERT INTO heart_rate_samples_v2 (user_id, ts, date, bpm, source)
        SELECT 'default', ts, date, bpm, source FROM heart_rate_samples;
        DROP TABLE heart_rate_samples;
        ALTER TABLE heart_rate_samples_v2 RENAME TO heart_rate_samples;
        CREATE INDEX idx_hr_user_date ON heart_rate_samples(user_id, date);

        CREATE TABLE resting_hr_daily_v2 (
          user_id TEXT NOT NULL DEFAULT 'default',
          date TEXT NOT NULL,
          ts INTEGER NOT NULL,
          bpm INTEGER NOT NULL,
          PRIMARY KEY (user_id, date),
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        INSERT INTO resting_hr_daily_v2 (user_id, date, ts, bpm)
        SELECT 'default', date, ts, bpm FROM resting_hr_daily;
        DROP TABLE resting_hr_daily;
        ALTER TABLE resting_hr_daily_v2 RENAME TO resting_hr_daily;

        CREATE TABLE sleep_sessions_v2 (
          user_id TEXT NOT NULL DEFAULT 'default',
          start_ts INTEGER NOT NULL,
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
          avg_hr INTEGER,
          PRIMARY KEY (user_id, start_ts),
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        INSERT INTO sleep_sessions_v2 (
          user_id, start_ts, end_ts, date, duration_min, deep_min, light_min, rem_min, awake_min,
          efficiency, stages_json, avg_hrv, min_hrv, max_hrv, hrv_ts, avg_hr
        )
        SELECT 'default', start_ts, end_ts, date, duration_min, deep_min, light_min, rem_min, awake_min,
          efficiency, stages_json, avg_hrv, min_hrv, max_hrv, hrv_ts, avg_hr
        FROM sleep_sessions;
        DROP TABLE sleep_sessions;
        ALTER TABLE sleep_sessions_v2 RENAME TO sleep_sessions;
        CREATE INDEX idx_sleep_user_date ON sleep_sessions(user_id, date);

        CREATE TABLE spo2_samples_v2 (
          user_id TEXT NOT NULL DEFAULT 'default',
          ts INTEGER NOT NULL,
          date TEXT NOT NULL,
          value INTEGER NOT NULL,
          PRIMARY KEY (user_id, ts),
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        INSERT INTO spo2_samples_v2 (user_id, ts, date, value)
        SELECT 'default', ts, date, value FROM spo2_samples;
        DROP TABLE spo2_samples;
        ALTER TABLE spo2_samples_v2 RENAME TO spo2_samples;
        CREATE INDEX idx_spo2_user_date ON spo2_samples(user_id, date);

        CREATE TABLE steps_hourly_v2 (
          user_id TEXT NOT NULL DEFAULT 'default',
          ts INTEGER NOT NULL,
          date TEXT NOT NULL,
          steps INTEGER NOT NULL,
          PRIMARY KEY (user_id, ts),
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        INSERT INTO steps_hourly_v2 (user_id, ts, date, steps)
        SELECT 'default', ts, date, steps FROM steps_hourly;
        DROP TABLE steps_hourly;
        ALTER TABLE steps_hourly_v2 RENAME TO steps_hourly;
        CREATE INDEX idx_steps_user_date ON steps_hourly(user_id, date);

        INSERT OR IGNORE INTO user_kv (user_id, key, value, updated_at)
        SELECT 'default', key, value, updated_at FROM kv_store
        WHERE key IN ('mi_credentials', 'mi_device_id', 'user_profile', 'sync_status');

        DELETE FROM kv_store
        WHERE key IN ('mi_credentials', 'mi_device_id', 'user_profile', 'sync_status');
      `);
      this.setKv('schema_version', '2');
      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    } finally {
      this.db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  close(): void {
    this.db.close();
  }

  // --- Key-Value helpers (global & per-user) ---

  private setKv(key: string, value: string): void {
    const stmt = this.db.prepare(
      `INSERT INTO kv_store (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    );
    stmt.run(key, value, Math.floor(Date.now() / 1000));
  }

  private setUserKv(userId: string, key: string, value: string): void {
    const stmt = this.db.prepare(
      `INSERT INTO user_kv (user_id, key, value, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    );
    stmt.run(userId, key, value, Math.floor(Date.now() / 1000));
  }

  private getUserKv(userId: string, key: string): string | null {
    const stmt = this.db.prepare('SELECT value FROM user_kv WHERE user_id = ? AND key = ?');
    const row = stmt.get(userId, key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  private deleteUserKv(userId: string, key: string): void {
    this.db.prepare('DELETE FROM user_kv WHERE user_id = ? AND key = ?').run(userId, key);
  }

  // --- User Management ---

  private mapStoredUser(row: {
    id: string;
    username: string;
    display_name: string;
    password_hash: string | null;
    role: string;
    created_at: number;
  }): StoredUserRow {
    const role: UserRole = row.role === 'admin' ? 'admin' : 'member';
    return {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      role,
      createdAt: row.created_at,
      hasPassword: Boolean(row.password_hash),
      passwordHash: row.password_hash,
    };
  }

  listUsers(): UserRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, username, display_name, password_hash, role, created_at
         FROM users
         ORDER BY CASE WHEN id = 'default' THEN 0 ELSE 1 END, created_at ASC`,
      )
      .all() as Array<{
      id: string;
      username: string;
      display_name: string;
      password_hash: string | null;
      role: string;
      created_at: number;
    }>;
    return rows.map((r) => {
      const mapped = this.mapStoredUser(r);
      const { passwordHash: _omit, ...pub } = mapped;
      return pub;
    });
  }

  getUserById(id: string): StoredUserRow | null {
    const row = this.db
      .prepare(
        'SELECT id, username, display_name, password_hash, role, created_at FROM users WHERE id = ?',
      )
      .get(id) as
      | {
          id: string;
          username: string;
          display_name: string;
          password_hash: string | null;
          role: string;
          created_at: number;
        }
      | undefined;
    return row ? this.mapStoredUser(row) : null;
  }

  getUserByUsername(username: string): StoredUserRow | null {
    const normalized = username.trim();
    if (!normalized) return null;
    const row = this.db
      .prepare(
        'SELECT id, username, display_name, password_hash, role, created_at FROM users WHERE username = ?',
      )
      .get(normalized) as
      | {
          id: string;
          username: string;
          display_name: string;
          password_hash: string | null;
          role: string;
          created_at: number;
        }
      | undefined;
    return row ? this.mapStoredUser(row) : null;
  }

  countUsers(): number {
    const row = this.db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  hasAnyUserPassword(): boolean {
    const row = this.db
      .prepare("SELECT 1 as found FROM users WHERE password_hash IS NOT NULL AND password_hash != '' LIMIT 1")
      .get() as { found: number } | undefined;
    return Boolean(row?.found);
  }

  private countAdmins(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'admin'")
      .get() as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  createUser(input: {
    username: string;
    displayName: string;
    passwordHash?: string | null;
    role?: UserRole;
  }): UserRecord {
    const username = input.username.trim().toLowerCase();
    const displayName = input.displayName.trim();
    if (!USERNAME_RE.test(username)) {
      throw new Error('Username must be 2–32 characters (letters, digits, _ or -).');
    }
    if (!displayName) {
      throw new Error('Display name is required.');
    }
    if (this.getUserByUsername(username)) {
      throw new Error(`Username "${username}" is already taken.`);
    }

    const id = `usr_${crypto.randomBytes(6).toString('hex')}`;
    const role: UserRole = input.role === 'admin' ? 'admin' : 'member';
    const createdAt = Math.floor(Date.now() / 1000);
    this.db
      .prepare(
        `INSERT INTO users (id, username, display_name, password_hash, role, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, username, displayName, input.passwordHash ?? null, role, createdAt);

    const created = this.getUserById(id)!;
    const { passwordHash: _omit, ...pub } = created;
    return pub;
  }

  updateUser(
    id: string,
    patch: {
      username?: string;
      displayName?: string;
      passwordHash?: string | null;
      role?: UserRole;
    },
  ): UserRecord {
    const existing = this.getUserById(id);
    if (!existing) {
      throw new Error('User not found.');
    }

    let nextUsername = existing.username;
    if (patch.username !== undefined) {
      const normalized = patch.username.trim().toLowerCase();
      if (!USERNAME_RE.test(normalized)) {
        throw new Error('Username must be 2–32 characters (letters, digits, _ or -).');
      }
      const conflict = this.getUserByUsername(normalized);
      if (conflict && conflict.id !== id) {
        throw new Error(`Username "${normalized}" is already taken.`);
      }
      nextUsername = normalized;
    }

    let nextDisplayName = existing.displayName;
    if (patch.displayName !== undefined) {
      const trimmed = patch.displayName.trim();
      if (!trimmed) {
        throw new Error('Display name cannot be empty.');
      }
      nextDisplayName = trimmed;
    }

    let nextRole = existing.role;
    if (patch.role !== undefined) {
      const candidate: UserRole = patch.role === 'admin' ? 'admin' : 'member';
      if (existing.role === 'admin' && candidate !== 'admin' && this.countAdmins() <= 1) {
        throw new Error('Cannot demote the last admin account.');
      }
      nextRole = candidate;
    }

    const nextPasswordHash =
      patch.passwordHash !== undefined ? patch.passwordHash : existing.passwordHash;

    this.db
      .prepare(
        `UPDATE users
         SET username = ?, display_name = ?, password_hash = ?, role = ?
         WHERE id = ?`,
      )
      .run(nextUsername, nextDisplayName, nextPasswordHash, nextRole, id);

    const updated = this.getUserById(id)!;
    const { passwordHash: _omit, ...pub } = updated;
    return pub;
  }

  deleteUser(id: string): boolean {
    const existing = this.getUserById(id);
    if (!existing) return false;
    if (existing.role === 'admin' && this.countAdmins() <= 1) {
      throw new Error('Cannot delete the last admin account.');
    }
    const result = this.db.prepare('DELETE FROM users WHERE id = ?').run(id);
    return Number(result.changes ?? 0) > 0;
  }

  // --- Per-User Personal API Token (for iOS Shortcuts export) ---

  getOrCreatePersonalApiToken(userId = DEFAULT_USER_ID): string {
    const encrypted = this.getUserKv(userId, 'personal_api_token');
    if (encrypted) {
      try {
        const token = decryptString(encrypted, this.masterKey);
        if (token) return token;
      } catch {
        // Rotate if unreadable
      }
    }
    return this.rotatePersonalApiToken(userId);
  }

  rotatePersonalApiToken(userId = DEFAULT_USER_ID): string {
    const token = `mpk_${crypto.randomBytes(16).toString('hex')}`;
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    this.setUserKv(userId, 'personal_api_token', encryptString(token, this.masterKey));
    this.setUserKv(userId, 'personal_api_token_hash', tokenHash);
    return token;
  }

  findUserIdByPersonalApiToken(token: string): string | null {
    const trimmed = token.trim();
    if (!trimmed) return null;
    const tokenHash = crypto.createHash('sha256').update(trimmed).digest('hex');
    const row = this.db
      .prepare("SELECT user_id FROM user_kv WHERE key = 'personal_api_token_hash' AND value = ?")
      .get(tokenHash) as { user_id: string } | undefined;
    return row?.user_id ?? null;
  }

  // --- Mi Credentials (AES-256-GCM encrypted at rest) ---

  saveMiCredentials(creds: MiCredentials, userId = DEFAULT_USER_ID): void {
    const encrypted = encryptString(JSON.stringify(creds), this.masterKey);
    this.setUserKv(userId, 'mi_credentials', encrypted);
    this.setUserKv(userId, 'mi_device_id', creds.deviceId);
  }

  loadMiCredentials(userId = DEFAULT_USER_ID): MiCredentials | null {
    const encrypted = this.getUserKv(userId, 'mi_credentials');
    if (!encrypted) return null;
    try {
      return JSON.parse(decryptString(encrypted, this.masterKey)) as MiCredentials;
    } catch {
      return null;
    }
  }

  clearMiCredentials(userId = DEFAULT_USER_ID): void {
    this.deleteUserKv(userId, 'mi_credentials');
  }

  getStableDeviceId(userId = DEFAULT_USER_ID): string | null {
    return this.getUserKv(userId, 'mi_device_id');
  }

  // --- User Profile ---

  getUserProfile(userId = DEFAULT_USER_ID): UserProfileSettings {
    const raw = this.getUserKv(userId, 'user_profile');
    if (!raw) return { ...DEFAULT_USER_PROFILE };
    try {
      return { ...DEFAULT_USER_PROFILE, ...(JSON.parse(raw) as Partial<UserProfileSettings>) };
    } catch {
      return { ...DEFAULT_USER_PROFILE };
    }
  }

  saveUserProfile(
    partial: Partial<UserProfileSettings>,
    userId = DEFAULT_USER_ID,
  ): UserProfileSettings {
    const current = this.getUserProfile(userId);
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
      heightCm:
        partial.heightCm === null
          ? null
          : typeof partial.heightCm === 'number' &&
              partial.heightCm >= 100 &&
              partial.heightCm <= 250
            ? Math.round(partial.heightCm)
            : current.heightCm,
      weightKg:
        partial.weightKg === null
          ? null
          : typeof partial.weightKg === 'number' &&
              partial.weightKg >= 30 &&
              partial.weightKg <= 250
            ? Math.round(partial.weightKg * 10) / 10
            : current.weightKg,
      baseSleepNeedMin:
        typeof partial.baseSleepNeedMin === 'number' &&
        partial.baseSleepNeedMin >= 240 &&
        partial.baseSleepNeedMin <= 720
          ? Math.round(partial.baseSleepNeedMin)
          : current.baseSleepNeedMin,
      stepGoal:
        typeof partial.stepGoal === 'number' &&
        partial.stepGoal >= 1000 &&
        partial.stepGoal <= 50000
          ? Math.round(partial.stepGoal)
          : current.stepGoal,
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
    this.setUserKv(userId, 'user_profile', JSON.stringify(next));
    return next;
  }

  // --- Sync Status ---

  getSyncStatus(userId = DEFAULT_USER_ID): SyncStatusInfo {
    const raw = this.getUserKv(userId, 'sync_status');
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

  saveSyncStatus(status: SyncStatusInfo, userId = DEFAULT_USER_ID): void {
    this.setUserKv(userId, 'sync_status', JSON.stringify(status));
  }

  // --- Upserts ---

  upsertHeartRateSamples(
    samples: HeartRateSample[],
    timeZone: string,
    userId = DEFAULT_USER_ID,
  ): number {
    if (samples.length === 0) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO heart_rate_samples (user_id, ts, date, bpm, source) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, ts) DO UPDATE SET bpm = excluded.bpm, source = excluded.source`,
    );
    this.db.exec('BEGIN');
    try {
      for (const s of samples) {
        stmt.run(
          userId,
          s.timestamp,
          formatDateInTz(s.timestamp, timeZone),
          s.bpm,
          s.source ?? 'heart_rate',
        );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return samples.length;
  }

  upsertRestingHr(samples: RestingHrSample[], userId = DEFAULT_USER_ID): number {
    if (samples.length === 0) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO resting_hr_daily (user_id, date, ts, bpm) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, date) DO UPDATE SET ts = excluded.ts, bpm = excluded.bpm`,
    );
    this.db.exec('BEGIN');
    try {
      for (const s of samples) {
        stmt.run(userId, s.date, s.timestamp, s.bpm);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return samples.length;
  }

  upsertSleepSessions(
    sessions: SleepSession[],
    timeZone: string,
    userId = DEFAULT_USER_ID,
  ): number {
    if (sessions.length === 0) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO sleep_sessions (
         user_id, start_ts, end_ts, date, duration_min, deep_min, light_min, rem_min, awake_min,
         efficiency, stages_json, avg_hrv, min_hrv, max_hrv, hrv_ts, avg_hr
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, start_ts) DO UPDATE SET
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
          userId,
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

  upsertSpO2(samples: SpO2Sample[], timeZone: string, userId = DEFAULT_USER_ID): number {
    if (samples.length === 0) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO spo2_samples (user_id, ts, date, value) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, ts) DO UPDATE SET value = excluded.value`,
    );
    this.db.exec('BEGIN');
    try {
      for (const s of samples) {
        stmt.run(userId, s.timestamp, formatDateInTz(s.timestamp, timeZone), s.value);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return samples.length;
  }

  upsertSteps(records: StepsRecord[], timeZone: string, userId = DEFAULT_USER_ID): number {
    if (records.length === 0) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO steps_hourly (user_id, ts, date, steps) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, ts) DO UPDATE SET steps = MAX(steps_hourly.steps, excluded.steps)`,
    );
    this.db.exec('BEGIN');
    try {
      for (const r of records) {
        stmt.run(userId, r.timestamp, formatDateInTz(r.timestamp, timeZone), r.steps);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return records.length;
  }

  upsertWorkouts(records: WorkoutRecord[], timeZone: string, userId = DEFAULT_USER_ID): number {
    if (records.length === 0) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO workouts (
         user_id, start_ts, end_ts, date, sport_key, category, sport_type,
         duration_sec, distance_m, calories, avg_hr, max_hr, min_hr,
         avg_pace, max_speed, steps, avg_cadence, zones_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, start_ts, sport_key) DO UPDATE SET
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
    );
    this.db.exec('BEGIN');
    try {
      for (const w of records) {
        stmt.run(
          userId,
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
        );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return records.length;
  }

  upsertCalories(records: CaloriesRecord[], timeZone: string, userId = DEFAULT_USER_ID): number {
    if (records.length === 0) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO calories_hourly (user_id, ts, date, calories) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, ts) DO UPDATE SET calories = MAX(calories_hourly.calories, excluded.calories)`,
    );
    this.db.exec('BEGIN');
    try {
      for (const r of records) {
        stmt.run(userId, r.timestamp, formatDateInTz(r.timestamp, timeZone), r.calories);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return records.length;
  }

  // --- Queries ---

  getHeartRateByDate(date: string, userId = DEFAULT_USER_ID): HeartRateSample[] {
    const rows = this.db
      .prepare(
        'SELECT ts, bpm, source FROM heart_rate_samples WHERE user_id = ? AND date = ? ORDER BY ts ASC',
      )
      .all(userId, date) as Array<{ ts: number; bpm: number; source: string }>;
    return rows.map((r) => ({ timestamp: r.ts, bpm: r.bpm, source: r.source }));
  }

  getHeartRateByDateRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): Map<string, HeartRateSample[]> {
    const rows = this.db
      .prepare(
        'SELECT ts, date, bpm, source FROM heart_rate_samples WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY ts ASC',
      )
      .all(userId, startDate, endDate) as Array<{
      ts: number;
      date: string;
      bpm: number;
      source: string;
    }>;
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

  getRestingHrRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): Map<string, number> {
    const rows = this.db
      .prepare(
        'SELECT date, bpm FROM resting_hr_daily WHERE user_id = ? AND date >= ? AND date <= ?',
      )
      .all(userId, startDate, endDate) as Array<{ date: string; bpm: number }>;
    const map = new Map<string, number>();
    for (const r of rows) map.set(r.date, r.bpm);
    return map;
  }

  getSleepSessionsByDateRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): StoredSleepRow[] {
    const rows = this.db
      .prepare(
        `SELECT start_ts, end_ts, date, duration_min, deep_min, light_min, rem_min, awake_min,
                efficiency, stages_json, avg_hrv, min_hrv, max_hrv, hrv_ts, avg_hr
         FROM sleep_sessions WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY start_ts ASC`,
      )
      .all(userId, startDate, endDate) as Array<{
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

  getSpO2ByDateRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): Map<string, number[]> {
    const rows = this.db
      .prepare(
        'SELECT date, value FROM spo2_samples WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY ts ASC',
      )
      .all(userId, startDate, endDate) as Array<{ date: string; value: number }>;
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

  getStepsByDateRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): Map<string, number> {
    const rows = this.db
      .prepare(
        'SELECT date, SUM(steps) as total FROM steps_hourly WHERE user_id = ? AND date >= ? AND date <= ? GROUP BY date',
      )
      .all(userId, startDate, endDate) as Array<{ date: string; total: number }>;
    const map = new Map<string, number>();
    for (const r of rows) map.set(r.date, Number(r.total ?? 0));
    return map;
  }

  getWorkoutsByDateRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): StoredWorkoutRow[] {
    const rows = this.db
      .prepare(
        `SELECT start_ts, end_ts, date, sport_key, category, sport_type,
                duration_sec, distance_m, calories, avg_hr, max_hr, min_hr,
                avg_pace, max_speed, steps, avg_cadence, zones_json
         FROM workouts
         WHERE user_id = ? AND date >= ? AND date <= ?
         ORDER BY start_ts DESC`,
      )
      .all(userId, startDate, endDate) as Array<{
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
    }>;

    return rows.map((r) => ({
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
      zonesSec: JSON.parse(r.zones_json) as WorkoutHrZonesSec,
    }));
  }

  getSpO2SamplesByTimestampRange(
    startTs: number,
    endTs: number,
    userId = DEFAULT_USER_ID,
  ): number[] {
    const rows = this.db
      .prepare(
        'SELECT value FROM spo2_samples WHERE user_id = ? AND ts >= ? AND ts <= ? ORDER BY ts ASC',
      )
      .all(userId, Math.floor(startTs), Math.floor(endTs)) as Array<{ value: number }>;
    return rows.map((r) => r.value);
  }

  getCaloriesByDateRange(
    startDate: string,
    endDate: string,
    userId = DEFAULT_USER_ID,
  ): Map<string, number> {
    const rows = this.db
      .prepare(
        'SELECT date, SUM(calories) as total FROM calories_hourly WHERE user_id = ? AND date >= ? AND date <= ? GROUP BY date',
      )
      .all(userId, startDate, endDate) as Array<{ date: string; total: number }>;
    const map = new Map<string, number>();
    for (const r of rows) map.set(r.date, Number(r.total ?? 0));
    return map;
  }
}
