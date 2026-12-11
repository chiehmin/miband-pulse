import {
  DEFAULT_USER_ID,
  pullMiFitnessWithAutoRefresh,
  SyncResult,
  SyncStatusInfo,
} from '@miband-pulse/core';
import { PulseDatabase } from '../storage/db.js';

export type { SyncResult };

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
          await this.syncNow(7, user.id, { incremental: true }).catch((err) => {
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

  async syncNow(
    days = 7,
    userId = DEFAULT_USER_ID,
    options: { incremental?: boolean } = {},
  ): Promise<SyncResult> {
    const existing = this.inFlightByUser.get(userId);
    if (existing) return existing;
    const clampedDays = Math.min(90, Math.max(1, Math.round(days)));

    const promise = this.executeSync(clampedDays, userId, options).finally(() => {
      this.inFlightByUser.delete(userId);
    });
    this.inFlightByUser.set(userId, promise);
    return promise;
  }

  private async executeSync(
    days: number,
    userId: string,
    options: { incremental?: boolean } = {},
  ): Promise<SyncResult> {
    const creds = this.db.loadMiCredentials(userId);
    if (!creds) {
      throw new Error('Mi Fitness account is not connected.');
    }

    const prevStatus = this.db.getSyncStatus(userId);
    const sinceSec =
      options.incremental && prevStatus.lastSyncAt && prevStatus.lastSyncStatus === 'ok'
        ? prevStatus.lastSyncAt
        : undefined;
    this.db.saveSyncStatus(
      {
        ...prevStatus,
        lastSyncStatus: 'syncing',
        lastSyncError: null,
      },
      userId,
    );

    try {
      const { batch, credentials, credentialsUpdated } = await pullMiFitnessWithAutoRefresh(
        creds,
        days,
        this.timeZone,
        undefined,
        sinceSec ? { sinceSec } : {},
      );
      if (credentialsUpdated) {
        this.db.saveMiCredentials(credentials, userId);
      }

      const heartRate = this.db.upsertHeartRateSamples(batch.heartRate, this.timeZone, userId);
      const restingHr = this.db.upsertRestingHr(batch.restingHr, userId);
      const sleep = this.db.upsertSleepSessions(batch.sleep, this.timeZone, userId);
      const spo2 = this.db.upsertSpO2(batch.spo2, this.timeZone, userId);
      const steps = this.db.upsertSteps(batch.steps, this.timeZone, userId);
      const calories = this.db.upsertCalories(batch.calories, this.timeZone, userId);
      const workouts = this.db.upsertWorkouts(batch.workouts, this.timeZone, userId);
      const hrvSessionsFound = batch.sleep.filter((s) => s.avgHrvMs != null).length;

      const result: SyncResult = {
        heartRate,
        restingHr,
        sleep,
        spo2,
        steps,
        calories,
        workouts,
        hrvSessionsFound,
      };

      const doneStatus: SyncStatusInfo = {
        lastSyncAt: Math.floor(Date.now() / 1000),
        lastSyncStatus: 'ok',
        lastSyncError: null,
        deviceModel: batch.deviceModel ?? prevStatus.deviceModel ?? null,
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
}
