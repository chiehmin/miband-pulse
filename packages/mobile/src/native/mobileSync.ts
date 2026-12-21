import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { BackgroundTask } from '@capawesome/capacitor-background-task';
import {
  buildAuthResetSyncStatus,
  createEmptySyncResult,
  EMPTY_SYNC_STATUS,
  fetchOutdoorWorkoutWeather,
  formatDateInTz,
  isScheduledSyncDue,
  isValidCoarseLocation,
  MiAuthExpiredError,
  MiHttpTransport,
  MobileSyncPhase,
  MobileSyncState,
  pullMiFitnessWithAutoRefresh,
  recoverStaleSyncStatus,
  shiftIsoDate,
  SyncResult,
  SyncStatusInfo,
} from '@miband-pulse/core';
import type { MobileCredentialStore } from './secureCredentials';
import type { MobileHealthStore } from './sqliteStore';

const MIN_AUTO_SYNC_GAP_SEC = 5 * 60;
const BG_TASK_SAFE_TIMEOUT_MS = 24_000;

export class MobileSyncManager {
  private inFlight: Promise<SyncResult> | null = null;
  private activePhase: MobileSyncPhase | null = null;
  private activeDays: number | null = null;
  private activeIncremental = false;
  private initialSyncGen: number | null = null;
  private initialSyncPromise: Promise<void> | null = null;
  private loginTransitionDepth = 0;
  private generation = 0;
  private readonly listeners = new Set<() => void>();
  private lifecycleAttached = false;
  private disposed = false;
  private fgTimer: ReturnType<typeof setInterval> | null = null;
  private activeBgTask = false;
  private bgTaskGen = 0;
  private activeBgFinish: (() => void) | null = null;
  private dbWriteChain: Promise<unknown> = Promise.resolve();

  // Cached metadata so entering background can register BackgroundTask.beforeExit synchronously
  // without waiting on async native bridge round-trips first.
  private cachedHasCreds = false;
  private cachedLastSyncAt: number | null = null;
  private cachedLastAttemptAt: number | null = null;
  private cachedConsecutiveFailures = 0;
  private cachedLastSyncStatus: SyncStatusInfo['lastSyncStatus'] = 'idle';
  private cachedSyncIntervalMin = 60;
  private cachedAuthExpired = false;
  private lastPrunedDate: string | null = null;

  constructor(
    private readonly store: MobileHealthStore,
    private readonly credentials: MobileCredentialStore,
    private readonly transport: MiHttpTransport,
    private readonly getTimeZone: () => string,
  ) {}

  private enqueueDbOp<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.dbWriteChain.then(fn, fn);
    this.dbWriteChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private syncCacheFromStatus(status: SyncStatusInfo): void {
    this.cachedLastSyncAt = status.lastSyncAt;
    this.cachedLastAttemptAt = status.lastAttemptAt ?? null;
    this.cachedConsecutiveFailures = status.consecutiveFailures ?? 0;
    this.cachedLastSyncStatus = status.lastSyncStatus;
    this.cachedAuthExpired = Boolean(status.authExpired);
  }

  private async refreshCachedSchedule(): Promise<void> {
    try {
      const [creds, profile, rawStatus] = await Promise.all([
        this.credentials.loadCredentials(),
        this.store.getUserProfile(),
        this.store.getSyncStatus(),
      ]);
      let status = rawStatus;
      // Recover stale 'syncing' status left on disk if the OS killed the app mid-sync.
      if (status.lastSyncStatus === 'syncing' && !this.inFlight) {
        const recovered = recoverStaleSyncStatus(status);
        await this.enqueueDbOp(async () => {
          if (this.inFlight) return;
          const latest = await this.store.getSyncStatus();
          if (latest.lastSyncStatus === 'syncing') {
            await this.store.saveSyncStatus(recoverStaleSyncStatus(latest));
          }
        });
        status = recovered;
      }
      this.cachedHasCreds = creds !== null;
      this.cachedSyncIntervalMin = profile.syncIntervalMinutes;
      this.syncCacheFromStatus(status);
    } catch {
      // best-effort cache refresh
    }
  }

  isSyncing(): boolean {
    return this.inFlight !== null;
  }

  /** True across the full login-transition -> quick -> 60d backfill initial sync. */
  isInitialSyncing(): boolean {
    return (
      this.inFlight !== null ||
      this.initialSyncGen !== null ||
      this.loginTransitionDepth > 0
    );
  }

  /**
   * Serializes post-login credential save, account-switch clear, and initial sync handoff
   * so foreground timers or resume hooks cannot trigger `maybeAutoSync` mid-transition.
   */
  async runLoginTransition<T>(fn: () => Promise<T>): Promise<T> {
    this.loginTransitionDepth += 1;
    try {
      return await fn();
    } finally {
      this.loginTransitionDepth = Math.max(0, this.loginTransitionDepth - 1);
    }
  }

  getSyncState(): MobileSyncState {
    return {
      syncing: this.inFlight !== null,
      phase: this.activePhase,
      days: this.activeDays,
    };
  }

  /**
   * Invalidates any in-flight sync or queued backfill phase so stale results are
   * never written after logout, region switch, or local cache clearing, AND detaches
   * `inFlight` immediately so a subsequent sync starts fresh instead of joining a cancelled one.
   */
  cancelPending(): void {
    this.generation += 1;
    this.inFlight = null;
    this.activePhase = null;
    this.activeDays = null;
    this.activeIncremental = false;
    this.initialSyncGen = null;
    this.initialSyncPromise = null;
    this.cachedAuthExpired = false;
    this.notify();
  }

  /**
   * Cancels any active sync and clears all on-device health metrics serialized behind any
   * in-flight SQLite write so cleared data can never be resurrected by stale chunks.
   */
  async clearLocalData(): Promise<void> {
    this.cancelPending();
    await this.enqueueDbOp(async () => {
      await this.store.clearHealthMetrics();
      this.syncCacheFromStatus({ ...EMPTY_SYNC_STATUS });
    });
    this.notify();
  }

  /**
   * Resets the incremental sync cursor (e.g. after switching Xiaomi regional shards)
   * without erasing cached local history.
   */
  async resetSyncCursor(): Promise<void> {
    this.cancelPending();
    await this.enqueueDbOp(async () => {
      const prev = await this.store.getSyncStatus();
      const resetStatus: SyncStatusInfo = {
        ...EMPTY_SYNC_STATUS,
        deviceModel: prev.deviceModel ?? null,
      };
      await this.store.saveSyncStatus(resetStatus);
      this.syncCacheFromStatus(resetStatus);
    });
    this.notify();
  }

  /**
   * Clears persisted authExpired/error flags right after a successful re-login so an
   * interrupted post-login sync can never leave auto-sync permanently disabled on disk.
   */
  async resetAuthStatus(): Promise<void> {
    this.cachedAuthExpired = false;
    this.cachedHasCreds = true;
    await this.enqueueDbOp(async () => {
      const prev = await this.store.getSyncStatus();
      const nextStatus = buildAuthResetSyncStatus(prev);
      await this.store.saveSyncStatus(nextStatus);
      this.syncCacheFromStatus(nextStatus);
    });
    this.notify();
  }

  /**
   * Marks the account disconnected in memory and clears any stale 'syncing' disk state.
   */
  async markDisconnected(): Promise<void> {
    this.cancelPending();
    this.cachedHasCreds = false;
    await this.enqueueDbOp(async () => {
      const prev = await this.store.getSyncStatus();
      if (prev.lastSyncStatus === 'syncing') {
        const nextStatus: SyncStatusInfo = {
          ...prev,
          lastSyncStatus: 'idle',
        };
        await this.store.saveSyncStatus(nextStatus);
        this.syncCacheFromStatus(nextStatus);
      }
    });
    this.notify();
  }

  notifySettingsChanged(): void {
    void this.refreshCachedSchedule().then(() => {
      if (!this.disposed) {
        void this.maybeAutoSync(7);
      }
    });
  }

  /**
   * Best-effort enrichment of recent outdoor workouts with Open-Meteo hourly weather
   * strictly when the user has opted into a city (`profile.weatherCityId != null`).
   */
  async enrichWorkoutWeather(): Promise<number> {
    if (this.disposed) return 0;
    const expectedGen = this.generation;
    const profile = await this.store.getUserProfile();
    if (!profile.weatherHeatAdjust || !isValidCoarseLocation(profile.weatherLat, profile.weatherLon)) {
      return 0;
    }
    const timeZone = this.getTimeZone();
    const todayIso = formatDateInTz(Math.floor(Date.now() / 1000), timeZone);
    const startDate = shiftIsoDate(todayIso, -120);
    const workouts = await this.store.getWorkoutsByDateRange(startDate, todayIso);
    if (workouts.length === 0) return 0;
    const updates = await fetchOutdoorWorkoutWeather({
      location: {
        lat: profile.weatherLat as number,
        lon: profile.weatherLon as number,
        tzOffsetMin: profile.weatherTzOffsetMin ?? null,
      },
      workouts,
    });
    if (updates.length === 0 || this.disposed || this.generation !== expectedGen) return 0;
    const updated = await this.enqueueDbOp(async () => {
      if (this.disposed || this.generation !== expectedGen) return 0;
      return this.store.updateWorkoutWeather(updates);
    });
    if (updated > 0) {
      this.notify();
    }
    return updated;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
        // isolate subscriber errors
      }
    }
  }

  async syncNow(
    days = 7,
    phase: MobileSyncPhase = 'manual',
    options: { incremental?: boolean } = {},
  ): Promise<SyncResult> {
    const clampedDays = Math.min(60, Math.max(1, Math.round(days)));
    const incremental = Boolean(options.incremental);
    const expectedGen = this.generation;
    while (this.inFlight) {
      // Only coalesce if existing sync already covers this request's day window & mode
      const existingCovers =
        (this.activeDays ?? 0) >= clampedDays && (!this.activeIncremental || incremental);
      if (existingCovers) {
        return this.inFlight;
      }
      await this.inFlight.catch(() => undefined);
      if (this.generation !== expectedGen) {
        return createEmptySyncResult();
      }
    }

    this.activePhase = phase;
    this.activeDays = clampedDays;
    this.activeIncremental = incremental;
    const promise = this.executeSync(clampedDays, expectedGen, { incremental }).finally(() => {
      if (this.inFlight === promise) {
        this.inFlight = null;
        this.activePhase = null;
        this.activeDays = null;
        this.activeIncremental = false;
        if (phase === 'backfill' && this.initialSyncGen === expectedGen) {
          this.initialSyncGen = null;
        }
        this.notify();
      }
    });
    this.inFlight = promise;
    this.notify();
    return promise;
  }

  /**
   * Two-phase initial sync right after Xiaomi sign-in:
   * 1. Quick 3-day sync so Today's Recovery, Strain, Sleep & Vitals populate within seconds.
   * 2. Full 60-day background backfill immediately afterward to establish rolling baselines & Trends.
   */
  async syncInitial(): Promise<void> {
    const expectedGen = this.generation;
    this.initialSyncGen = expectedGen;
    const run = (async () => {
      try {
        try {
          await this.syncNow(3, 'quick');
        } catch (err) {
          if (this.initialSyncGen === expectedGen) this.initialSyncGen = null;
          this.notify();
          console.error('[MiBand Pulse Mobile] Quick initial sync failed:', (err as Error).message);
          return;
        }

        // Abort backfill if user disconnected, switched region, or cleared cache mid-sync
        if (this.generation !== expectedGen) {
          if (this.initialSyncGen === expectedGen) this.initialSyncGen = null;
          this.notify();
          return;
        }
        const stillConnected = await this.credentials.loadCredentials();
        if (!stillConnected || this.generation !== expectedGen) {
          if (this.initialSyncGen === expectedGen) this.initialSyncGen = null;
          this.notify();
          return;
        }

        try {
          await this.syncNow(60, 'backfill');
        } catch (err) {
          console.error('[MiBand Pulse Mobile] 60-day background backfill failed:', (err as Error).message);
        }
      } finally {
        if (this.initialSyncGen === expectedGen) {
          this.initialSyncGen = null;
          this.notify();
        }
      }
    })();
    const tracked = run.finally(() => {
      if (this.initialSyncPromise === tracked) {
        this.initialSyncPromise = null;
      }
    });
    this.initialSyncPromise = tracked;
    return tracked;
  }

  private async executeSync(
    days: number,
    expectedGen: number,
    options: { incremental?: boolean } = {},
  ): Promise<SyncResult> {
    const creds = await this.credentials.loadCredentials();
    if (!creds) {
      this.cachedHasCreds = false;
      throw new Error('Mi Fitness account is not connected.');
    }
    this.cachedHasCreds = true;

    const timeZone = this.getTimeZone();
    const attemptAt = Math.floor(Date.now() / 1000);
    let prevStatus: SyncStatusInfo = { ...EMPTY_SYNC_STATUS };
    let sinceSec: number | undefined;
    let lastHrDataSec: number | undefined;
    let cancelledBeforeStart = false;

    await this.enqueueDbOp(async () => {
      if (this.generation !== expectedGen) {
        cancelledBeforeStart = true;
        return;
      }
      // Backfill `last_mi_user_id` for users upgraded from v0.1.7 so switching Mi accounts clears old SQLite rows.
      if (creds.userId && !(await this.store.getLastMiUserId())) {
        await this.store.setLastMiUserId(creds.userId);
      }
      prevStatus = await this.store.getSyncStatus();
      sinceSec =
        options.incremental && prevStatus.lastSyncAt && prevStatus.lastSyncStatus === 'ok'
          ? prevStatus.lastSyncAt
          : undefined;
      lastHrDataSec = sinceSec
        ? ((await this.store.getLatestHeartRateTimestamp()) ?? undefined)
        : undefined;
      // Preserve consecutiveFailures & authExpired until sync actually succeeds (matching Server scheduler),
      // so an OS kill mid-sync never wipes failure backoff or re-enables polling on expired credentials.
      await this.store.saveSyncStatus({
        ...prevStatus,
        lastSyncStatus: 'syncing',
        lastSyncError: null,
        lastAttemptAt: attemptAt,
      });
    });

    if (cancelledBeforeStart || this.generation !== expectedGen) {
      return createEmptySyncResult();
    }

    // Unlocked variant MUST be called when already inside `enqueueDbOp` to prevent re-entrant deadlock.
    // Guarded by `lastAttemptAt === attemptAt && this.inFlight === null` so a cancelled sync never
    // clobbers a newer sync's or cleared account's sync_status.
    const restoreSyncStatusUnlocked = async () => {
      const current = await this.store.getSyncStatus();
      if (
        current.lastSyncStatus === 'syncing' &&
        current.lastAttemptAt === attemptAt &&
        this.inFlight === null
      ) {
        const restored: SyncStatusInfo = {
          ...prevStatus,
          lastSyncStatus: prevStatus.lastSyncStatus === 'syncing' ? 'idle' : prevStatus.lastSyncStatus,
        };
        await this.store.saveSyncStatus(restored);
        this.syncCacheFromStatus(restored);
      }
    };

    const restoreIfCancelled = async () => {
      await this.enqueueDbOp(restoreSyncStatusUnlocked);
    };

    try {
      const { batch } = await pullMiFitnessWithAutoRefresh(
        creds,
        days,
        timeZone,
        this.transport,
        {
          ...(sinceSec ? { sinceSec } : {}),
          ...(lastHrDataSec ? { lastHrDataSec } : {}),
          knownDeviceModel: prevStatus.deviceModel ?? null,
          onCredentialsRefreshed: async (refreshed) => {
            if (this.generation === expectedGen) {
              await this.credentials.saveCredentials(refreshed, { persistStableDeviceId: false });
            }
          },
        },
      );

      if (this.generation !== expectedGen) {
        await restoreIfCancelled();
        return createEmptySyncResult();
      }

      return await this.enqueueDbOp(async () => {
        if (this.generation !== expectedGen) {
          await restoreSyncStatusUnlocked();
          return createEmptySyncResult();
        }

        const result = await this.store.upsertBatch(
          batch,
          timeZone,
          () => this.generation !== expectedGen,
        );
        if (this.generation !== expectedGen) {
          await restoreSyncStatusUnlocked();
          return createEmptySyncResult();
        }

        const todayIso = formatDateInTz(Math.floor(Date.now() / 1000), timeZone);
        if (this.lastPrunedDate !== todayIso) {
          await this.store.pruneOldData(timeZone);
          this.lastPrunedDate = todayIso;
        }
        if (this.generation !== expectedGen) {
          await restoreSyncStatusUnlocked();
          return createEmptySyncResult();
        }

        const nowDone = Math.floor(Date.now() / 1000);
        const hasPartialFailures = (batch.failedStreams?.length ?? 0) > 0;
        // Do not advance the incremental watermark when non-critical streams failed so the next
        // sync retries the missed window instead of leaving a permanent historical gap, while
        // incrementing consecutiveFailures so auto-sync backs off instead of retrying every 60s.
        const nextLastSyncAt = hasPartialFailures ? (prevStatus.lastSyncAt ?? null) : nowDone;
        const doneStatus: SyncStatusInfo = {
          lastSyncAt: nextLastSyncAt,
          lastSyncStatus: 'ok',
          lastSyncError: null,
          lastAttemptAt: attemptAt,
          consecutiveFailures: hasPartialFailures ? (prevStatus.consecutiveFailures ?? 0) + 1 : 0,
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
            stress: result.stress ?? 0,
          },
        };
        await this.store.saveSyncStatus(doneStatus);
        this.syncCacheFromStatus(doneStatus);
        void this.enrichWorkoutWeather().catch(() => undefined);
        return result;
      });
    } catch (err) {
      if (this.generation === expectedGen) {
        const message = (err as Error).message || 'Sync failed';
        const isExpired = err instanceof MiAuthExpiredError;
        await this.enqueueDbOp(async () => {
          if (this.generation !== expectedGen) return;
          const errStatus: SyncStatusInfo = {
            ...prevStatus,
            lastSyncStatus: 'error',
            lastSyncError: message,
            lastAttemptAt: attemptAt,
            consecutiveFailures: (prevStatus.consecutiveFailures ?? 0) + 1,
            authExpired: isExpired,
          };
          await this.store.saveSyncStatus(errStatus);
          this.syncCacheFromStatus(errStatus);
        });
      } else {
        await restoreIfCancelled();
      }
      throw err;
    }
  }

  private evaluateDue(
    status: {
      lastSyncAt: number | null;
      lastAttemptAt?: number | null;
      consecutiveFailures?: number;
      lastSyncStatus: SyncStatusInfo['lastSyncStatus'];
      authExpired?: boolean;
    },
    syncIntervalMinutes: number,
    nowSec: number,
  ): boolean {
    return isScheduledSyncDue({
      intervalMinutes: syncIntervalMinutes,
      lastSyncAt: status.lastSyncAt,
      lastAttemptAt: status.lastAttemptAt ?? null,
      lastSyncStatus: status.lastSyncStatus,
      consecutiveFailures: status.consecutiveFailures ?? 0,
      authExpired: Boolean(status.authExpired),
      nowSec,
      minGapSec: MIN_AUTO_SYNC_GAP_SEC,
    });
  }

  /**
   * Checks whether a foreground or background auto-sync is due based on the user's
   * configured sync interval and failure backoff (throttled to >= 5 min between auto runs).
   */
  async isSyncDue(nowSec = Math.floor(Date.now() / 1000)): Promise<boolean> {
    const creds = await this.credentials.loadCredentials();
    this.cachedHasCreds = creds !== null;
    if (!creds) return false;
    const profile = await this.store.getUserProfile();
    this.cachedSyncIntervalMin = profile.syncIntervalMinutes;
    if (profile.syncIntervalMinutes <= 0) return false;

    const status = await this.store.getSyncStatus();
    this.syncCacheFromStatus(status);
    return this.evaluateDue(status, profile.syncIntervalMinutes, nowSec);
  }

  private isProbablyDueFromCache(nowSec = Math.floor(Date.now() / 1000)): boolean {
    if (!this.cachedHasCreds) return false;
    return this.evaluateDue(
      {
        lastSyncAt: this.cachedLastSyncAt,
        lastAttemptAt: this.cachedLastAttemptAt,
        consecutiveFailures: this.cachedConsecutiveFailures,
        lastSyncStatus: this.cachedLastSyncStatus,
        authExpired: this.cachedAuthExpired,
      },
      this.cachedSyncIntervalMin,
      nowSec,
    );
  }

  async maybeAutoSync(days = 7): Promise<boolean> {
    if (this.isInitialSyncing()) return false;
    const due = await this.isSyncDue();
    if (!due) return false;
    try {
      await this.syncNow(days, 'auto', { incremental: true });
      return true;
    } catch {
      return false;
    }
  }

  private appListenerHandles: Array<Promise<{ remove: () => Promise<void> }>> = [];

  /**
   * Hooks Capacitor native App lifecycle:
   * - Foreground launch, resume & periodic 60s foreground check: triggers throttled auto-sync.
   * - True background transition (`pause`): immediately claims OS BackgroundTask with a
   *   single-task lock and 24s safety timeout so iOS always receives `BackgroundTask.finish`.
   */
  attachLifecycleHooks(): void {
    if (this.lifecycleAttached) return;
    this.lifecycleAttached = true;
    this.disposed = false;

    void this.refreshCachedSchedule().then(() => {
      if (!this.disposed && this.lifecycleAttached) {
        void this.maybeAutoSync(7);
      }
    });

    // Lightweight foreground interval so leaving the app open honors syncIntervalMinutes
    if (typeof globalThis.setInterval === 'function' && !this.fgTimer) {
      this.fgTimer = setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
        void this.maybeAutoSync(7);
      }, 60 * 1000);
    }

    if (!Capacitor.isNativePlatform()) {
      return;
    }

    this.appListenerHandles.push(
      App.addListener('resume', () => {
        // Release any active OS background task immediately when returning to the foreground.
        this.activeBgFinish?.();
        void this.maybeAutoSync(7);
      }),
    );

    // Listen to `pause` (true backgrounding, not Control Center / Notification Center resignActive)
    this.appListenerHandles.push(
      App.addListener('pause', () => {
        if (this.activeBgTask) return;
        const shouldClaim = this.isInitialSyncing() || this.isProbablyDueFromCache();
        if (!shouldClaim) return;

        const thisGen = ++this.bgTaskGen;
        this.activeBgTask = true;
        let taskId: string | null = null;
        let finishRequested = false;
        let finished = false;
        let settled = false;
        let wakeWaiter: (() => void) | null = null;

        const clearLock = () => {
          if (this.bgTaskGen !== thisGen) return;
          this.activeBgTask = false;
          if (this.activeBgFinish === finishTask) {
            this.activeBgFinish = null;
          }
        };

        const finishTask = () => {
          if (finished) return;
          finishRequested = true;
          const wake = wakeWaiter;
          wakeWaiter = null;
          wake?.();
          if (this.activeBgFinish === finishTask) {
            this.activeBgFinish = null;
          }
          if (taskId) {
            const id = taskId;
            taskId = null;
            finished = true;
            clearLock();
            try {
              BackgroundTask.finish({ taskId: id });
            } catch {
              // ignore OS finish errors
            }
          } else if (settled) {
            finished = true;
            clearLock();
          }
        };
        this.activeBgFinish = finishTask;

        void BackgroundTask.beforeExit(async () => {
          let timer: ReturnType<typeof setTimeout> | null = null;
          try {
            if (finishRequested || this.bgTaskGen !== thisGen) {
              return;
            }
            const activeWork = this.initialSyncPromise ?? this.inFlight;
            const work = activeWork
              ? activeWork.catch(() => undefined)
              : this.maybeAutoSync(7).catch(() => undefined);
            await Promise.race([
              work,
              new Promise<void>((resolve) => {
                if (finishRequested) {
                  resolve();
                  return;
                }
                wakeWaiter = resolve;
                timer = setTimeout(resolve, BG_TASK_SAFE_TIMEOUT_MS);
              }),
            ]);
          } finally {
            wakeWaiter = null;
            if (timer) clearTimeout(timer);
            finishTask();
          }
        })
          .then((id) => {
            settled = true;
            if (!id) {
              finished = true;
              clearLock();
              return;
            }
            taskId = id;
            if (finishRequested) {
              finishTask();
            }
          })
          .catch(() => {
            settled = true;
            finished = true;
            clearLock();
          });
      }),
    );
  }

  /** Tears down timers, native lifecycle listeners, and any active background task lock. */
  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.fgTimer) {
      clearInterval(this.fgTimer);
      this.fgTimer = null;
    }
    this.activeBgFinish?.();
    this.bgTaskGen += 1;
    this.activeBgFinish = null;
    this.activeBgTask = false;
    const handles = this.appListenerHandles.splice(0);
    this.lifecycleAttached = false;
    await Promise.all(
      handles.map((h) => h.then((listener) => listener.remove()).catch(() => undefined)),
    );
  }
}
