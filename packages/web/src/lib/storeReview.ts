import { FIRST_SEEN_KEY, readStorage, writeStorage } from './analytics/identity';
import { getBuildAppVersion, isNightlyVersion } from './appUpdate';
import { CAN_SHOW_STORE_UI_BUILD, isPublicDemoMode, resolveDistributionChannel } from './distribution';
import { APP_STORE_REVIEW_URL, PLAY_STORE_REVIEW_URL } from './legalLinks';
import { getLocalApiAdapter, isSamplePreviewActive, isStandaloneMobile } from './localAdapter';
import type { DailyOverview } from './types';

export const STORE_REVIEW_STATE_KEY = 'miband_pulse_review_state_v1';

export const DAY_MS = 86_400_000;
export const MIN_REVIEW_INSTALL_AGE_DAYS = 5;
export const MIN_REVIEW_ACTIVE_DAYS = 3;
export const REVIEW_PROMPT_COOLDOWN_DAYS = 90;
export const MIN_REVIEW_RECOVERY_SCORE = 45;
const MAX_TRACKED_ACTIVE_DAYS = 14;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface StoreReviewResult {
  requested: boolean;
}

export interface StoreReviewAdapter {
  requestReview(): Promise<StoreReviewResult>;
}

export interface StoreReviewState {
  firstSeenAt: number;
  activeDays: string[];
  lastPromptedAt: number | null;
  lastPromptedVersion: string | null;
  ratedManuallyAt: number | null;
  tippedAt: number | null;
}

export interface StoreReviewPromptSnapshot {
  appVersion: string;
  connected: boolean;
  syncing: boolean;
  hasError: boolean;
  hasOpenDialog: boolean;
  samplePreview: boolean;
  hasRealData: boolean;
  healthAlert: boolean;
  lowRecovery: boolean;
  travelActive: boolean;
}

let activeReviewAdapter: StoreReviewAdapter | null = null;
let hasAttemptedPromptThisSession = false;
let inFlightPrompt: Promise<boolean> | null = null;

export function registerStoreReviewAdapter(adapter: StoreReviewAdapter | null): void {
  activeReviewAdapter = adapter;
}

export function getStoreReviewAdapter(): StoreReviewAdapter | null {
  return activeReviewAdapter;
}

export function resetStoreReviewSessionForTests(): void {
  hasAttemptedPromptThisSession = false;
  inFlightPrompt = null;
}

/**
 * Returns whether the manual "Rate on App Store / Google Play" Settings card should be shown.
 * Strictly enabled only on matching native store builds (`appstore` on iOS, `playstore` on Android).
 * Sideload APKs, unsigned IPAs, Web/PWA, and public Demo builds always return `false`.
 */
export function isStoreReviewEntryEnabled(): boolean {
  if (!CAN_SHOW_STORE_UI_BUILD) return false;
  if (isPublicDemoMode()) return false;
  if (!isStandaloneMobile()) return false;
  const platform = getLocalApiAdapter()?.platform ?? null;
  const channel = resolveDistributionChannel();
  return (
    (channel === 'appstore' && platform === 'ios') ||
    (channel === 'playstore' && platform === 'android')
  );
}

/**
 * Returns whether automatic native in-app review prompts may run.
 * Also disables automatic prompting during in-app "Try Sample Data" preview so
 * store reviewers and first-time explorers are never interrupted mid-preview.
 */
export function isStoreReviewPromptEnabled(): boolean {
  return isStoreReviewEntryEnabled() && !isSamplePreviewActive();
}

export function getStoreReviewDisplayName(): 'App Store' | 'Google Play' {
  return getLocalApiAdapter()?.platform === 'ios' ? 'App Store' : 'Google Play';
}

export function getStoreReviewUrl(): string | null {
  if (!isStoreReviewEntryEnabled()) return null;
  return getLocalApiAdapter()?.platform === 'ios' ? APP_STORE_REVIEW_URL : PLAY_STORE_REVIEW_URL;
}

export function normalizeReviewVersion(raw: string | null | undefined): string {
  const cleaned = (raw ?? '').trim().replace(/^[vV]/, '').split(/[-+]/)[0]?.trim() ?? '';
  return cleaned || '0.0.0';
}

function toLocalIsoDate(now: number): string {
  const d = new Date(now);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function readSeedFirstSeenAt(now: number): number {
  const raw = readStorage(FIRST_SEEN_KEY);
  if (raw) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0 && parsed <= now) {
      return parsed;
    }
  }
  return now;
}

function normalizeTimestamp(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
  return raw;
}

export function loadStoreReviewState(): StoreReviewState | null {
  const raw = readStorage(STORE_REVIEW_STATE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoreReviewState> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    const firstSeenAt = normalizeTimestamp(parsed.firstSeenAt);
    if (firstSeenAt === null) return null;
    const activeDays = Array.isArray(parsed.activeDays)
      ? Array.from(
          new Set(
            parsed.activeDays.filter(
              (entry): entry is string => typeof entry === 'string' && ISO_DATE_RE.test(entry),
            ),
          ),
        )
          .sort()
          .slice(-MAX_TRACKED_ACTIVE_DAYS)
      : [];
    const lastPromptedVersion =
      typeof parsed.lastPromptedVersion === 'string' && parsed.lastPromptedVersion.trim()
        ? parsed.lastPromptedVersion.trim()
        : null;
    return {
      firstSeenAt,
      activeDays,
      lastPromptedAt: normalizeTimestamp(parsed.lastPromptedAt),
      lastPromptedVersion,
      ratedManuallyAt: normalizeTimestamp(parsed.ratedManuallyAt),
      tippedAt: normalizeTimestamp(parsed.tippedAt),
    };
  } catch {
    return null;
  }
}

function saveStoreReviewState(state: StoreReviewState): void {
  writeStorage(STORE_REVIEW_STATE_KEY, JSON.stringify(state));
}

function ensureState(now: number): StoreReviewState {
  const existing = loadStoreReviewState();
  if (existing) return existing;
  return {
    firstSeenAt: readSeedFirstSeenAt(now),
    activeDays: [],
    lastPromptedAt: null,
    lastPromptedVersion: null,
    ratedManuallyAt: null,
    tippedAt: null,
  };
}

/**
 * Records that the user opened the app on a local calendar day and seeds `firstSeenAt`
 * (reusing an earlier `FIRST_SEEN_KEY` when present while staying independent of analytics opt-out).
 */
export function recordStoreReviewActiveDay(
  now: number = Date.now(),
  localDate: string = toLocalIsoDate(now),
): StoreReviewState | null {
  if (!isStoreReviewPromptEnabled()) return null;
  const state = ensureState(now);
  const seed = readSeedFirstSeenAt(now);
  let changed = loadStoreReviewState() === null;
  if (seed < state.firstSeenAt) {
    state.firstSeenAt = seed;
    changed = true;
  }
  if (ISO_DATE_RE.test(localDate) && !state.activeDays.includes(localDate)) {
    state.activeDays = [...state.activeDays, localDate].sort().slice(-MAX_TRACKED_ACTIVE_DAYS);
    changed = true;
  }
  if (changed) {
    saveStoreReviewState(state);
  }
  return state;
}

/** Marks that the user tapped the manual store review link, suppressing future auto-prompts. */
export function markStoreReviewRatedManually(now: number = Date.now()): void {
  const state = ensureState(now);
  state.ratedManuallyAt = now;
  saveStoreReviewState(state);
}

/**
 * Marks that the user completed a voluntary coffee tip purchase so the next calm,
 * eligible visit to Today / Trends may skip the initial install-age/active-day wait
 * (still honoring the 90-day cooldown, per-version cap, and health/error guards).
 */
export function markStoreReviewTipPurchased(now: number = Date.now()): void {
  if (!isStoreReviewEntryEnabled()) return;
  const state = ensureState(now);
  state.tippedAt = now;
  saveStoreReviewState(state);
}

export function buildStoreReviewPromptSnapshot(params: {
  dayData: DailyOverview | null;
  syncing: boolean;
  hasActionError: boolean;
  samplePreview: boolean;
  hasOpenDialog: boolean;
  appVersion?: string;
}): StoreReviewPromptSnapshot {
  const { dayData, syncing, hasActionError, samplePreview, hasOpenDialog } = params;
  const appVersion = params.appVersion ?? getBuildAppVersion();
  if (!dayData) {
    return {
      appVersion,
      connected: false,
      syncing,
      hasError: hasActionError,
      hasOpenDialog,
      samplePreview,
      hasRealData: false,
      healthAlert: false,
      lowRecovery: false,
      travelActive: false,
    };
  }
  const hasRealData =
    dayData.recovery.score !== null ||
    dayData.sleep.hasOvernight ||
    dayData.sleep.durationMin > 0 ||
    dayData.heartRateSeries.length > 0 ||
    dayData.steps > 0;
  const healthAlert =
    dayData.healthMonitor.status === 'alert' || Boolean(dayData.healthMonitor.recommendRest);
  const lowRecovery =
    dayData.recovery.zone === 'red' ||
    (dayData.recovery.score !== null && dayData.recovery.score < MIN_REVIEW_RECOVERY_SCORE);
  const travelActive = Boolean(dayData.travelStatus.active);
  const hasError = hasActionError || dayData.syncStatus?.lastSyncStatus === 'error';

  return {
    appVersion,
    connected: Boolean(dayData.miConnected),
    syncing: syncing || Boolean(dayData.syncing),
    hasError,
    hasOpenDialog,
    samplePreview,
    hasRealData,
    healthAlert,
    lowRecovery,
    travelActive,
  };
}

/**
 * Pure eligibility evaluator for the automatic native review prompt.
 * Never gates on a custom "Do you like this app?" question (compliant with Apple HIG 1.1.7 /
 * 5.6.1 and Google Play In-App Review guidelines) — only waits for a calm, healthy, established
 * session with real synced data.
 */
export function evaluateStoreReviewPrompt(
  snapshot: StoreReviewPromptSnapshot,
  state: StoreReviewState | null,
  now: number = Date.now(),
): { eligible: boolean; reason: string } {
  if (!state) return { eligible: false, reason: 'no_state' };
  if (state.ratedManuallyAt !== null) return { eligible: false, reason: 'rated_manually' };
  if (isNightlyVersion(snapshot.appVersion)) return { eligible: false, reason: 'nightly_build' };
  if (snapshot.samplePreview) return { eligible: false, reason: 'sample_preview' };
  if (!snapshot.connected) return { eligible: false, reason: 'not_connected' };
  if (snapshot.syncing) return { eligible: false, reason: 'syncing' };
  if (snapshot.hasError) return { eligible: false, reason: 'has_error' };
  if (snapshot.hasOpenDialog) return { eligible: false, reason: 'dialog_open' };
  if (!snapshot.hasRealData) return { eligible: false, reason: 'no_real_data' };
  if (snapshot.healthAlert) return { eligible: false, reason: 'health_alert' };
  if (snapshot.lowRecovery) return { eligible: false, reason: 'low_recovery' };
  if (snapshot.travelActive) return { eligible: false, reason: 'travel_active' };

  const normalizedVersion = normalizeReviewVersion(snapshot.appVersion);
  if (state.lastPromptedVersion === normalizedVersion) {
    return { eligible: false, reason: 'already_prompted_version' };
  }
  if (
    state.lastPromptedAt !== null &&
    now - state.lastPromptedAt < REVIEW_PROMPT_COOLDOWN_DAYS * DAY_MS
  ) {
    return { eligible: false, reason: 'cooldown' };
  }

  const hasTipped = state.tippedAt !== null;
  if (!hasTipped) {
    const installAgeMs = now - state.firstSeenAt;
    if (installAgeMs < MIN_REVIEW_INSTALL_AGE_DAYS * DAY_MS) {
      return { eligible: false, reason: 'install_too_new' };
    }
    if (state.activeDays.length < MIN_REVIEW_ACTIVE_DAYS) {
      return { eligible: false, reason: 'insufficient_active_days' };
    }
  }

  return { eligible: true, reason: hasTipped ? 'eligible_after_tip' : 'eligible' };
}

/**
 * Triggers the native StoreKit / Google Play In-App Review flow at most once per app session
 * when all eligibility guards pass. Never throws.
 */
export async function maybeRequestStoreReview(
  snapshot: StoreReviewPromptSnapshot,
  now: number = Date.now(),
): Promise<boolean> {
  if (hasAttemptedPromptThisSession || inFlightPrompt) return false;
  if (!isStoreReviewPromptEnabled()) return false;
  const adapter = activeReviewAdapter;
  if (!adapter || typeof adapter.requestReview !== 'function') return false;

  const state = loadStoreReviewState();
  const verdict = evaluateStoreReviewPrompt(snapshot, state, now);
  if (!verdict.eligible || !state) return false;

  hasAttemptedPromptThisSession = true;
  let promise: Promise<boolean> | null = null;
  promise = (async () => {
    try {
      const res = await adapter.requestReview();
      if (res?.requested === true) {
        const latest = loadStoreReviewState() ?? state;
        latest.lastPromptedAt = now;
        latest.lastPromptedVersion = normalizeReviewVersion(snapshot.appVersion);
        saveStoreReviewState(latest);
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      if (inFlightPrompt === promise) {
        inFlightPrompt = null;
      }
    }
  })();

  inFlightPrompt = promise;
  return promise;
}
