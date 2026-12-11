import {
  DEFAULT_USER_ID,
  MiAuthExpiredError,
  pullMiFitnessWithAutoRefresh,
  SyncResult,
  SyncStatusInfo,
} from '@miband-pulse/core';
import { PulseDatabase } from '../storage/db.js';

export type { SyncResult };

const FAILURE_BACKOFF_SEC = [5 * 60, 15 * 60, 60 * 60];
const MAX_CONCURRENT_USER_SYNCS = 3;

interface ActiveSyncEntry {
  promise: Promise<SyncResult>;
  days: number;
  incremental: boolean;
}

export class SyncScheduler {
  private timer: NodeJS.Timeout | null = null;
  private readonly inFlightByUser = new Map<string, ActiveSyncEntry>();
  private tickBusy = false;

  constructor(
    private readonly db: PulseDatabase,
    private readonly timeZone: string,
    private readonly defaultIntervalMinutes: number,
  ) {}

  private effectiveIntervalMinutes(userId: string): number {
    if (this.db.hasCustomSyncInterval(userId)) {
      return this.db.getUserProfile(userId).syncIntervalMinutes;
    }
    return this.defaultIntervalMinutes;
  }

  private hasAnyScheduledUsers(): boolean {
    if (this.defaultIntervalMinutes > 0) return true;
    return this.db.listUsers().some((u) => this.effectiveIntervalMinutes(u.id) > 0);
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

  updateInterval(_minutes?: number): void {
    // Re-evaluate whether any user has a non-zero schedule (supports turning off too).
    this.start();
  }

  isSyncing(userId = DEFAULT_USER_ID): boolean {
    return this.inFlightByUser.has(userId);
  }

  private isUserDue(status: SyncStatusInfo, intervalMin: number, nowSec: number): boolean {
    // Pause automatic retries when Xiaomi credentials expired until user signs in again.
    if (status.authExpired) return false;

    const failures = status.consecutiveFailures ?? 0;
    if (status.lastSyncStatus === 'error' && failures > 0) {
      const backoffSec =
        FAILURE_BACKOFF_SEC[Math.min(failures - 1, FAILURE_BACKOFF_SEC.length - 1)];
      const lastAttempt = status.lastAttemptAt ?? status.lastSyncAt ?? 0;
      return nowSec - lastAttempt >= backoffSec;
    }

    return !status.lastSyncAt || nowSec - status.lastSyncAt >= intervalMin * 60;
  }

  private async runDueSyncs(): Promise<void> {
    if (this.tickBusy) return;
    this.tickBusy = true;
    try {
      const nowSec = Math.floor(Date.now() / 1000);
      const dueUsers = this.db.listUsers().filter((user) => {
        if (!this.db.loadMiCredentials(user.id)) return false;
        if (this.isSyncing(user.id)) return false;
        const intervalMin = this.effectiveIntervalMinutes(user.id);
        if (intervalMin <= 0) return false;
        const status = this.db.getSyncStatus(user.id);
        return this.isUserDue(status, intervalMin, nowSec);
      });

      let idx = 0;
      await Promise.all(
        Array.from({ length: Math.min(MAX_CONCURRENT_USER_SYNCS, dueUsers.length) }, async () => {
          while (idx < dueUsers.length) {
            const user = dueUsers[idx++];
            await this.syncNow(7, user.id, { incremental: true }).catch((err) => {
              console.error(
                `[MiBand Pulse] Scheduled sync failed for "${user.username}":`,
                (err as Error).message,
              );
            });
          }
        }),
      );
    } catch (err) {
      console.error(
        '[MiBand Pulse] Scheduled sync tick error:',
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      this.tickBusy = false;
    }
  }

  async syncNow(
    days = 7,
    userId = DEFAULT_USER_ID,
    options: { incremental?: boolean } = {},
  ): Promise<SyncResult> {
    const clampedDays = Math.min(90, Math.max(1, Math.round(days)));
    const incremental = Boolean(options.incremental);
    const existing = this.inFlightByUser.get(userId);
    if (existing) {
      // Only coalesce if the in-flight sync already covers the requested scope;
      // otherwise wait for it to finish and run the broader/full sync next.
      const existingCoversScope =
        existing.days >= clampedDays && (!existing.incremental || incremental);
      if (existingCoversScope) {
        return existing.promise;
      }
      await existing.promise.catch(() => undefined);
    }

    const promise = this.executeSync(clampedDays, userId, { incremental }).finally(() => {
      const current = this.inFlightByUser.get(userId);
      if (current?.promise === promise) {
        this.inFlightByUser.delete(userId);
      }
    });
    this.inFlightByUser.set(userId, { promise, days: clampedDays, incremental });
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

    const attemptAt = Math.floor(Date.now() / 1000);
    const prevStatus = this.db.getSyncStatus(userId);
    const sinceSec =
      options.incremental && prevStatus.lastSyncAt && prevStatus.lastSyncStatus === 'ok'
        ? prevStatus.lastSyncAt
        : undefined;
    const lastHrDataSec = sinceSec ? (this.db.getLatestHeartRateTimestamp(userId) ?? undefined) : undefined;

    this.db.saveSyncStatus(
      {
        ...prevStatus,
        lastSyncStatus: 'syncing',
        lastSyncError: null,
        lastAttemptAt: attemptAt,
      },
      userId,
    );

    try {
      const { batch, credentials, credentialsUpdated } = await pullMiFitnessWithAutoRefresh(
        creds,
        days,
        this.timeZone,
        undefined,
        {
          ...(sinceSec ? { sinceSec } : {}),
          ...(lastHrDataSec ? { lastHrDataSec } : {}),
          onCredentialsRefreshed: (refreshed) => {
            if (this.db.getUserById(userId)) {
              this.db.saveMiCredentials(refreshed, userId);
            }
          },
        },
      );

      // Guard against the user being deleted while the network pull was in flight.
      if (!this.db.getUserById(userId)) {
        return {
          heartRate: 0,
          restingHr: 0,
          sleep: 0,
          spo2: 0,
          steps: 0,
          calories: 0,
          workouts: 0,
          hrvSessionsFound: 0,
        };
      }

      const hrvSessionsFound = batch.sleep.filter((s) => s.avgHrvMs != null).length;
      const result: SyncResult = {
        heartRate: batch.heartRate.length,
        restingHr: batch.restingHr.length,
        sleep: batch.sleep.length,
        spo2: batch.spo2.length,
        steps: batch.steps.length,
        calories: batch.calories.length,
        workouts: batch.workouts.length,
        hrvSessionsFound,
      };

      const doneStatus: SyncStatusInfo = {
        lastSyncAt: Math.floor(Date.now() / 1000),
        lastSyncStatus: 'ok',
        lastSyncError: null,
        lastAttemptAt: attemptAt,
        consecutiveFailures: 0,
        authExpired: false,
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
      this.db.commitSyncBatch(
        batch,
        this.timeZone,
        userId,
        doneStatus,
        credentialsUpdated ? credentials : undefined,
      );
      return result;
    } catch (err) {
      const message = (err as Error).message || 'Sync failed';
      if (this.db.getUserById(userId)) {
        try {
          this.db.saveSyncStatus(
            {
              ...prevStatus,
              lastSyncStatus: 'error',
              lastSyncError: message,
              lastAttemptAt: attemptAt,
              consecutiveFailures: (prevStatus.consecutiveFailures ?? 0) + 1,
              authExpired: err instanceof MiAuthExpiredError,
            },
            userId,
          );
        } catch {
          // Ignore if user was concurrently deleted
        }
      }
      throw err;
    }
  }
}
