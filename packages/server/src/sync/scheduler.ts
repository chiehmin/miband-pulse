import { discoverRegion, refreshSession } from '../miclient/auth.js';
import { MiAuthExpiredError, MiDataClient } from '../miclient/client.js';
import {
  parseHeartRateSamples,
  parseRestingHeartRateSamples,
  parseSleepSessions,
  parseSpO2Samples,
  parseStepsRecords,
} from '../miclient/parsers.js';
import { MiCredentials } from '../miclient/types.js';
import { PulseDatabase, SyncStatusInfo } from '../storage/db.js';

export interface SyncResult {
  heartRate: number;
  restingHr: number;
  sleep: number;
  spo2: number;
  steps: number;
  hrvSessionsFound: number;
}

export class SyncScheduler {
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<SyncResult> | null = null;

  constructor(
    private readonly db: PulseDatabase,
    private readonly timeZone: string,
    private intervalMinutes: number,
  ) {}

  start(): void {
    this.stop();
    const profile = this.db.getUserProfile();
    const minutes =
      profile.syncIntervalMinutes >= 0 ? profile.syncIntervalMinutes : this.intervalMinutes;
    if (minutes <= 0) return;

    this.timer = setInterval(() => {
      if (!this.db.loadMiCredentials()) return;
      void this.syncNow(3).catch((err) => {
        console.error('[MiBand Pulse] Scheduled sync failed:', (err as Error).message);
      });
    }, minutes * 60 * 1000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  updateInterval(minutes: number): void {
    this.intervalMinutes = Math.max(0, Math.round(minutes));
    this.start();
  }

  isSyncing(): boolean {
    return this.inFlight !== null;
  }

  async syncNow(days = 7): Promise<SyncResult> {
    if (this.inFlight) return this.inFlight;
    const clampedDays = Math.min(90, Math.max(1, Math.round(days)));

    this.inFlight = this.executeSync(clampedDays).finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async executeSync(days: number): Promise<SyncResult> {
    let creds = this.db.loadMiCredentials();
    if (!creds) {
      throw new Error('Mi Fitness account is not connected.');
    }

    const prevStatus = this.db.getSyncStatus();
    this.db.saveSyncStatus({
      ...prevStatus,
      lastSyncStatus: 'syncing',
      lastSyncError: null,
    });

    try {
      const result = await this.pullWithAutoRefresh(creds, days);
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
        },
      };
      this.db.saveSyncStatus(doneStatus);
      return result;
    } catch (err) {
      const message = (err as Error).message || 'Sync failed';
      this.db.saveSyncStatus({
        ...prevStatus,
        lastSyncStatus: 'error',
        lastSyncError: message,
      });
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

  private async pullWithAutoRefresh(creds: MiCredentials, days: number): Promise<SyncResult> {
    let activeCreds = creds;
    let result: SyncResult;
    try {
      result = await this.pullFromClient(activeCreds, days);
    } catch (err) {
      if (err instanceof MiAuthExpiredError && activeCreds.passToken) {
        const refreshed = await refreshSession(activeCreds);
        const region = await discoverRegion(refreshed);
        activeCreds = { ...refreshed, region };
        this.db.saveMiCredentials(activeCreds);
        result = await this.pullFromClient(activeCreds, days);
      } else {
        throw err;
      }
    }

    const total = result.heartRate + result.sleep + result.restingHr + result.spo2 + result.steps;
    if (total === 0) {
      const detected = await discoverRegion(activeCreds);
      if (detected !== activeCreds.region) {
        activeCreds = { ...activeCreds, region: detected };
        this.db.saveMiCredentials(activeCreds);
        result = await this.pullFromClient(activeCreds, days);
      }
    }
    return result;
  }

  private async pullFromClient(creds: MiCredentials, days: number): Promise<SyncResult> {
    const client = new MiDataClient(creds);
    const nowSec = Math.floor(Date.now() / 1000);
    const startSec = nowSec - days * 24 * 3600;

    // Fetch metrics concurrently; rethrow MiAuthExpiredError so auto-refresh triggers
    const [hrMain, hrSingle, sleepMain, sleepWatch, restingByTime, restingLatest, spo2Raw, stepsRaw] =
      await Promise.all([
        this.catchNonAuth(client.fetchAllByTime('heart_rate', startSec, nowSec), []),
        this.catchNonAuth(client.fetchAllByTime('single_heart_rate', startSec, nowSec), []),
        this.catchNonAuth(client.fetchAllByTime('sleep', startSec, nowSec), []),
        this.catchNonAuth(client.fetchAllByTime('watch_night_sleep', startSec, nowSec), []),
        this.catchNonAuth(client.fetchAllByTime('resting_heart_rate', startSec, nowSec), []),
        this.catchNonAuth(client.fetchLatest(['resting_heart_rate'], Math.max(days + 5, 60)), []),
        this.catchNonAuth(client.fetchAllByTime('spo2', startSec, nowSec), []),
        this.catchNonAuth(client.fetchAllByTime('steps', startSec, nowSec), []),
      ]);

    const hrSamples = parseHeartRateSamples([...hrMain, ...hrSingle]);
    const restingSamples = parseRestingHeartRateSamples(
      [...restingByTime, ...restingLatest],
      this.timeZone,
    );
    const sleepSessions = parseSleepSessions([...sleepMain, ...sleepWatch]);
    const spo2Samples = parseSpO2Samples(spo2Raw);
    const stepsRecords = parseStepsRecords(stepsRaw);

    const heartRate = this.db.upsertHeartRateSamples(hrSamples, this.timeZone);
    const restingHr = this.db.upsertRestingHr(restingSamples);
    const sleep = this.db.upsertSleepSessions(sleepSessions, this.timeZone);
    const spo2 = this.db.upsertSpO2(spo2Samples, this.timeZone);
    const steps = this.db.upsertSteps(stepsRecords, this.timeZone);
    const hrvSessionsFound = sleepSessions.filter((s) => s.avgHrvMs != null).length;

    return { heartRate, restingHr, sleep, spo2, steps, hrvSessionsFound };
  }
}
