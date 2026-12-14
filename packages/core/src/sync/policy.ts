import type { SyncStatusInfo } from '../storage/types.js';

/**
 * Shared sync scheduling, backoff, and stale-status recovery policies used identically
 * by both Server (`SyncScheduler`) and Mobile (`MobileSyncManager`).
 */
export const SYNC_FAILURE_BACKOFF_SEC: readonly number[] = [5 * 60, 15 * 60, 60 * 60];

export function computeSyncFailureBackoffSec(consecutiveFailures: number): number {
  const idx = Math.max(0, Math.min(consecutiveFailures - 1, SYNC_FAILURE_BACKOFF_SEC.length - 1));
  return SYNC_FAILURE_BACKOFF_SEC[idx];
}

export interface ScheduledSyncDueParams {
  intervalMinutes: number;
  lastSyncAt: number | null;
  lastAttemptAt: number | null;
  lastSyncStatus: SyncStatusInfo['lastSyncStatus'];
  consecutiveFailures: number;
  authExpired: boolean;
  nowSec: number;
  minGapSec?: number;
}

/**
 * Determines whether an automatic scheduled sync is currently due for a user/device,
 * respecting `authExpired`, configured sync interval, initial crash-recovery gap, and
 * exponential failure backoff.
 */
export function isScheduledSyncDue(params: ScheduledSyncDueParams): boolean {
  const {
    intervalMinutes,
    lastSyncAt,
    lastAttemptAt,
    lastSyncStatus,
    consecutiveFailures,
    authExpired,
    nowSec,
    minGapSec = 0,
  } = params;
  if (intervalMinutes <= 0 || authExpired) return false;
  const intervalSec = Math.max(minGapSec, intervalMinutes * 60);
  const sinceSuccess = lastSyncAt ? nowSec - lastSyncAt : Infinity;
  if (sinceSuccess < intervalSec) return false;

  const effectiveAttempt = lastAttemptAt ?? lastSyncAt ?? 0;
  if (
    consecutiveFailures > 0 &&
    (lastSyncStatus === 'error' || effectiveAttempt > (lastSyncAt ?? 0))
  ) {
    const backoffSec = Math.max(minGapSec, computeSyncFailureBackoffSec(consecutiveFailures));
    if (effectiveAttempt > 0 && nowSec - effectiveAttempt < backoffSec) return false;
    return true;
  }

  if (!lastSyncAt) {
    const initialRetryGap = Math.max(minGapSec, SYNC_FAILURE_BACKOFF_SEC[0]);
    if (effectiveAttempt > 0 && nowSec - effectiveAttempt < initialRetryGap) return false;
    return true;
  }

  return true;
}

/**
 * Clears persisted `authExpired` / transient failure flags right after a successful re-login
 * so an interrupted post-login sync can never leave scheduled auto-sync permanently paused.
 */
export function buildAuthResetSyncStatus(prev: SyncStatusInfo): SyncStatusInfo {
  return {
    ...prev,
    lastSyncStatus:
      prev.lastSyncStatus === 'error' || prev.lastSyncStatus === 'syncing'
        ? prev.lastSyncAt
          ? 'ok'
          : 'idle'
        : prev.lastSyncStatus,
    lastSyncError: null,
    authExpired: false,
    consecutiveFailures: 0,
  };
}

/**
 * Recovers a persisted `'syncing'` status left on disk if the process/app was killed mid-sync.
 */
export function recoverStaleSyncStatus(prev: SyncStatusInfo): SyncStatusInfo {
  if (prev.lastSyncStatus !== 'syncing') return prev;
  return {
    ...prev,
    lastSyncStatus: prev.lastSyncAt ? 'ok' : 'idle',
  };
}
