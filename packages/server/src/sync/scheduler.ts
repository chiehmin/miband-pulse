import { discoverRegion, refreshSession } from '../miclient/auth.js';
import { MiAuthExpiredError, MiDataClient } from '../miclient/client.js';
import {
  parseCaloriesRecords,
  parseHeartRateSamples,
  parseRestingHeartRateSamples,
  parseSleepSessions,
  parseSpO2Samples,
  parseSportRecords,
  parseStepsRecords,
} from '../miclient/parsers.js';
import { MiCredentials } from '../miclient/types.js';
import { DEFAULT_USER_ID, PulseDatabase, SyncStatusInfo } from '../storage/db.js';

export interface SyncResult {
  heartRate: number;
  restingHr: number;
  sleep: number;
  spo2: number;
  steps: number;
  calories: number;
  workouts: number;
  hrvSessionsFound: number;
}

export class SyncScheduler {
  private timer: NodeJS.Timeout | null = null;
  private readonly inFlightByUser = new Map<string, Promise<SyncResult>>();
  private tickBusy = false;

  constructor(
    private readonly db: PulseDatabase,
    private readonly timeZone: string,
    private intervalMinutes: number,
  ) {}

  private hasAnyScheduledUsers(): boolean {
    if (this.intervalMinutes > 0) return true;
    return this.db.listUsers().some((u) => this.db.getUserProfile(u.id).syncIntervalMinutes > 0);
  }

  start(): void {
    this.stop();
    if (!this.hasAnyScheduledUsers()) return;

    this.timer = setInterval(() => {
      void this.runDueSyncs();
    }, 60 * 1000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  updateInterval(minutes: number): void {
    if (Number.isFinite(minutes) && minutes >= 0) {
      this.intervalMinutes = Math.max(this.intervalMinutes, Math.round(minutes));
    }
    this.start();
  }

  isSyncing(userId = DEFAULT_USER_ID): boolean {
    return this.inFlightByUser.has(userId);
  }

  private async runDueSyncs(): Promise<void> {
    if (this.tickBusy) return;
    this.tickBusy = true;
    try {
      const nowSec = Math.floor(Date.now() / 1000);
      for (const user of this.db.listUsers()) {
        if (!this.db.loadMiCredentials(user.id)) continue;
        if (this.isSyncing(user.id)) continue;
        const profile = this.db.getUserProfile(user.id);
        const intervalMin =
          profile.syncIntervalMinutes >= 0 ? profile.syncIntervalMinutes : this.intervalMinutes;
        if (intervalMin <= 0) continue;

        const status = this.db.getSyncStatus(user.id);
        if (!status.lastSyncAt || nowSec - status.lastSyncAt >= intervalMin * 60) {
          await this.syncNow(3, user.id).catch((err) => {
            console.error(
              `[MiBand Pulse] Scheduled sync failed for "${user.username}":`,
              (err as Error).message,
            );
          });
        }
      }
    } finally {
      this.tickBusy = false;
    }
  }

  async syncNow(days = 7, userId = DEFAULT_USER_ID): Promise<SyncResult> {
    const existing = this.inFlightByUser.get(userId);
    if (existing) return existing;
    const clampedDays = Math.min(90, Math.max(1, Math.round(days)));

    const promise = this.executeSync(clampedDays, userId).finally(() => {
      this.inFlightByUser.delete(userId);
    });
    this.inFlightByUser.set(userId, promise);
    return promise;
  }

  private async executeSync(days: number, userId: string): Promise<SyncResult> {
    const creds = this.db.loadMiCredentials(userId);
    if (!creds) {
      throw new Error('Mi Fitness account is not connected.');
    }

    const prevStatus = this.db.getSyncStatus(userId);
    this.db.saveSyncStatus(
      {
        ...prevStatus,
        lastSyncStatus: 'syncing',
        lastSyncError: null,
      },
      userId,
    );

    try {
      const result = await this.pullWithAutoRefresh(creds, days, userId);
      const doneStatus: SyncStatusInfo = {
        lastSyncAt: Math.floor(Date.now() / 1000),
        lastSyncStatus: 'ok',
        lastSyncError: null,
        lastCounts: {
          heartRate: result.heartRate,
          restingHr: result.restingHr,
          sleep: result.sleep,
          spo2: result.spo2,
          steps: result.steps,
          calories: result.calories,
          workouts: result.workouts,
        },
      };
      this.db.saveSyncStatus(doneStatus, userId);
      return result;
    } catch (err) {
      const message = (err as Error).message || 'Sync failed';
      this.db.saveSyncStatus(
        {
          ...prevStatus,
          lastSyncStatus: 'error',
          lastSyncError: message,
        },
        userId,
      );
      throw err;
    }
  }

  private async catchNonAuth<T>(promise: Promise<T>, fallback: T): Promise<T> {
    try {
      return await promise;
    } catch (err) {
      if (err instanceof MiAuthExpiredError) throw err;
      return fallback;
    }
  }

  private async pullWithAutoRefresh(
    creds: MiCredentials,
    days: number,
    userId: string,
  ): Promise<SyncResult> {
    let activeCreds = creds;
    let result: SyncResult;
    try {
      result = await this.pullFromClient(activeCreds, days, userId);
    } catch (err) {
      if (err instanceof MiAuthExpiredError && activeCreds.passToken) {
        const refreshed = await refreshSession(activeCreds);
        const region = await discoverRegion(refreshed);
        activeCreds = { ...refreshed, region };
        this.db.saveMiCredentials(activeCreds, userId);
        result = await this.pullFromClient(activeCreds, days, userId);
      } else {
        throw err;
      }
    }

    const total = result.heartRate + result.sleep + result.restingHr + result.spo2 + result.steps;
    if (total === 0) {
      const detected = await discoverRegion(activeCreds);
      if (detected !== activeCreds.region) {
        activeCreds = { ...activeCreds, region: detected };
        this.db.saveMiCredentials(activeCreds, userId);
        result = await this.pullFromClient(activeCreds, days, userId);
      }
    }
    return result;
  }

  private async pullFromClient(
    creds: MiCredentials,
    days: number,
    userId: string,
  ): Promise<SyncResult> {
    const client = new MiDataClient(creds);
    const nowSec = Math.floor(Date.now() / 1000);
    const startSec = nowSec - days * 24 * 3600;

    // Fetch metrics concurrently; rethrow MiAuthExpiredError so auto-refresh triggers
    const [
      hrMain,
      hrSingle,
      sleepMain,
      sleepWatch,
      restingByTime,
      restingLatest,
      spo2Raw,
      stepsRaw,
      caloriesRaw,
      sportRaw,
    ] = await Promise.all([
      this.catchNonAuth(client.fetchAllByTime('heart_rate', startSec, nowSec), []),
      this.catchNonAuth(client.fetchAllByTime('single_heart_rate', startSec, nowSec), []),
      this.catchNonAuth(client.fetchAllByTime('sleep', startSec, nowSec), []),
      this.catchNonAuth(client.fetchAllByTime('watch_night_sleep', startSec, nowSec), []),
      this.catchNonAuth(client.fetchAllByTime('resting_heart_rate', startSec, nowSec), []),
      this.catchNonAuth(client.fetchLatest(['resting_heart_rate'], Math.max(days + 5, 60)), []),
      this.catchNonAuth(client.fetchAllByTime('spo2', startSec, nowSec), []),
      this.catchNonAuth(client.fetchAllByTime('steps', startSec, nowSec), []),
      this.catchNonAuth(client.fetchAllByTime('calories', startSec, nowSec), []),
      this.catchNonAuth(client.fetchSportRecords(startSec, nowSec), []),
    ]);

    const hrSamples = parseHeartRateSamples([...hrMain, ...hrSingle]);
    const restingSamples = parseRestingHeartRateSamples(
      [...restingByTime, ...restingLatest],
      this.timeZone,
    );
    const sleepSessions = parseSleepSessions([...sleepMain, ...sleepWatch]);
    const spo2Samples = parseSpO2Samples(spo2Raw);
    const stepsRecords = parseStepsRecords(stepsRaw);
    const caloriesRecords = parseCaloriesRecords(caloriesRaw);
    const workoutRecords = parseSportRecords(sportRaw);

    const heartRate = this.db.upsertHeartRateSamples(hrSamples, this.timeZone, userId);
    const restingHr = this.db.upsertRestingHr(restingSamples, userId);
    const sleep = this.db.upsertSleepSessions(sleepSessions, this.timeZone, userId);
    const spo2 = this.db.upsertSpO2(spo2Samples, this.timeZone, userId);
    const steps = this.db.upsertSteps(stepsRecords, this.timeZone, userId);
    const calories = this.db.upsertCalories(caloriesRecords, this.timeZone, userId);
    const workouts = this.db.upsertWorkouts(workoutRecords, this.timeZone, userId);
    const hrvSessionsFound = sleepSessions.filter((s) => s.avgHrvMs != null).length;

    return { heartRate, restingHr, sleep, spo2, steps, calories, workouts, hrvSessionsFound };
  }
}
