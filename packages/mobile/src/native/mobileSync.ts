import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { BackgroundTask } from '@capawesome/capacitor-background-task';
import {
  MiHttpTransport,
  pullMiFitnessWithAutoRefresh,
  SyncResult,
  SyncStatusInfo,
} from '@miband-pulse/core';
import type { MobileSyncPhase, MobileSyncState } from '@miband-pulse/web';
import type { MobileCredentialStore } from './secureCredentials';
import type { MobileHealthStore } from './sqliteStore';

const MIN_AUTO_SYNC_GAP_SEC = 5 * 60;

export class MobileSyncManager {
  private inFlight: Promise<SyncResult> | null = null;
  private activePhase: MobileSyncPhase | null = null;
  private activeDays: number | null = null;
  private betweenInitialPhases = false;
  private generation = 0;
  private readonly listeners = new Set<() => void>();
  private lifecycleAttached = false;

  constructor(
    private readonly store: MobileHealthStore,
    private readonly credentials: MobileCredentialStore,
    private readonly transport: MiHttpTransport,
    private readonly getTimeZone: () => string,
  ) {}

  isSyncing(): boolean {
    return this.inFlight !== null;
  }

  /** True across the full quick -> 60d backfill initial sync, including the microtask handoff. */
  isInitialSyncing(): boolean {
    return this.inFlight !== null || this.betweenInitialPhases;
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
   * never written after logout, region switch, or local cache clearing.
   */
  cancelPending(): void {
    this.generation += 1;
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
    if (this.inFlight) return this.inFlight;
    const clampedDays = Math.min(60, Math.max(1, Math.round(days)));
    const expectedGen = this.generation;

    this.activePhase = phase;
    this.activeDays = clampedDays;
    this.inFlight = this.executeSync(clampedDays, expectedGen, options).finally(() => {
      this.inFlight = null;
      this.activePhase = null;
      this.activeDays = null;
      this.notify();
    });
    this.notify();
    return this.inFlight;
  }

  /**
   * Two-phase initial sync right after Xiaomi sign-in:
   * 1. Quick 3-day sync so Today's Recovery, Strain, Sleep & Vitals populate within seconds.
   * 2. Full 60-day background backfill immediately afterward to establish rolling baselines & Trends.
   */
  async syncInitial(): Promise<void> {
    const expectedGen = this.generation;
    this.betweenInitialPhases = true;
    try {
      try {
        await this.syncNow(3, 'quick');
      } catch (err) {
        this.betweenInitialPhases = false;
        this.notify();
        console.error('[MiBand Pulse Mobile] Quick initial sync failed:', (err as Error).message);
        return;
      }

      // Abort backfill if user disconnected, switched region, or cleared cache mid-sync
      if (this.generation !== expectedGen) {
        this.betweenInitialPhases = false;
        this.notify();
        return;
      }
      const stillConnected = await this.credentials.loadCredentials();
      if (!stillConnected || this.generation !== expectedGen) {
        this.betweenInitialPhases = false;
        this.notify();
        return;
      }

      try {
        const backfillPromise = this.syncNow(60, 'backfill');
        // Backfill has registered `this.inFlight`, so the inter-phase gap is over.
        this.betweenInitialPhases = false;
        await backfillPromise;
      } catch (err) {
        this.betweenInitialPhases = false;
        console.error('[MiBand Pulse Mobile] 60-day background backfill failed:', (err as Error).message);
      }
    } finally {
      this.betweenInitialPhases = false;
    }
  }

  private async executeSync(
    days: number,
    expectedGen: number,
    options: { incremental?: boolean } = {},
  ): Promise<SyncResult> {
    const creds = await this.credentials.loadCredentials();
    if (!creds) {
      throw new Error('Mi Fitness account is not connected.');
    }

    const timeZone = this.getTimeZone();
    const prevStatus = await this.store.getSyncStatus();
    const sinceSec =
      options.incremental && prevStatus.lastSyncAt && prevStatus.lastSyncStatus === 'ok'
        ? prevStatus.lastSyncAt
        : undefined;
    await this.store.saveSyncStatus({
      ...prevStatus,
      lastSyncStatus: 'syncing',
      lastSyncError: null,
    });

    try {
      const { batch, credentials: activeCreds, credentialsUpdated } =
        await pullMiFitnessWithAutoRefresh(
          creds,
          days,
          timeZone,
          this.transport,
          sinceSec ? { sinceSec } : {},
        );
      if (this.generation !== expectedGen) {
        return {
          heartRate: 0,
          restingHr: 0,
          sleep: 0,
          hrvSessionsFound: 0,
          spo2: 0,
          steps: 0,
          calories: 0,
          workouts: 0,
        };
      }
      if (credentialsUpdated) {
        await this.credentials.saveCredentials(activeCreds);
      }

      const result = await this.store.upsertBatch(batch, timeZone);
      await this.store.pruneOldData(timeZone);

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
      await this.store.saveSyncStatus(doneStatus);
      return result;
    } catch (err) {
      if (this.generation === expectedGen) {
        const message = (err as Error).message || 'Sync failed';
        await this.store.saveSyncStatus({
          ...prevStatus,
          lastSyncStatus: 'error',
          lastSyncError: message,
        });
      }
      throw err;
    }
  }

  /**
   * Checks whether a foreground or background auto-sync is due based on the user's
   * configured sync interval (throttled to at least 5 minutes between automatic runs).
   */
  async isSyncDue(nowSec = Math.floor(Date.now() / 1000)): Promise<boolean> {
    const creds = await this.credentials.loadCredentials();
    if (!creds) return false;
    const profile = await this.store.getUserProfile();
    if (profile.syncIntervalMinutes <= 0) return false;

    const status = await this.store.getSyncStatus();
    if (!status.lastSyncAt) return true;

    const minGapSec = Math.max(MIN_AUTO_SYNC_GAP_SEC, profile.syncIntervalMinutes * 60);
    return nowSec - status.lastSyncAt >= minGapSec;
  }

  async maybeAutoSync(days = 7): Promise<boolean> {
    if (this.inFlight) return false;
    const due = await this.isSyncDue();
    if (!due) return false;
    try {
      await this.syncNow(days, 'auto', { incremental: true });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Hooks Capacitor native App lifecycle:
   * - Foreground launch & resume: triggers throttled automatic sync.
   * - Moving to background: uses OS BackgroundTask to finish any active or due sync cleanly.
   */
  attachLifecycleHooks(): void {
    if (this.lifecycleAttached) return;
    this.lifecycleAttached = true;

    // Kick off foreground check shortly after launch
    void this.maybeAutoSync(7);

    if (!Capacitor.isNativePlatform()) {
      return;
    }

    void App.addListener('appStateChange', ({ isActive }) => {
      if (isActive) {
        void this.maybeAutoSync(7);
        return;
      }

      // Best-effort OS background refresh / clean completion when backgrounding
      void (async () => {
        const shouldRun = this.isSyncing() || (await this.isSyncDue());
        if (!shouldRun) return;
        let taskId: string | null = null;
        try {
          taskId = await BackgroundTask.beforeExit(async () => {
            try {
              if (this.inFlight) {
                await this.inFlight;
              } else {
                await this.maybeAutoSync(7);
              }
            } finally {
              if (taskId) {
                BackgroundTask.finish({ taskId });
              }
            }
          });
        } catch {
          // Best-effort: ignore OS background denial
        }
      })();
    });
  }
}
