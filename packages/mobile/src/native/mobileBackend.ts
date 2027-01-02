import { Capacitor } from '@capacitor/core';
import {
  type AiHttpTransport,
  ALL_MI_REGIONS,
  buildDailyOverviewAsync,
  buildTrendsAsync,
  cancelAuthChallenge,
  DailyOverview,
  discoverRegion,
  formatDateInTz,
  getLocalHourInTz,
  isMealDateRangeValid,
  isValidMealIsoDate,
  LocalApiAdapter,
  loginWithPassword,
  type MiCredentials,
  miHealthHost,
  MiHttpTransport,
  MobilePlatform,
  normalizeCreateMealInput,
  normalizeMealId,
  parseMealHistoryQuery,
  resolveWearableModelName,
  sendEmailOtp,
  ThemeMode,
  TrendsResponse,
  UserProfileSettings,
  verifyEmailOtp,
} from '@miband-pulse/core';
import type { MobileCredentialStore } from './secureCredentials';
import type { MobileHealthStore } from './sqliteStore';
import { createMobileAiHttpTransport } from './aiHttpTransport';
import { createMobileAiRouteHandler } from './aiRoutes';
import { createDefaultAiStore, type MobileAiStore } from './aiStore';
import { createDefaultMealStore, type MobileMealStore } from './mealStore';
import { MobileSyncManager } from './mobileSync';

export interface CreateMobileBackendOptions {
  store: MobileHealthStore;
  credentials: MobileCredentialStore;
  transport: MiHttpTransport;
  meals?: MobileMealStore;
  aiStore?: MobileAiStore;
  aiTransport?: AiHttpTransport;
  syncManager?: MobileSyncManager;
  getTimeZone?: () => string;
  platform?: MobilePlatform;
  onThemeChange?: (theme: ThemeMode) => void;
  getAppVersion?: () => Promise<string>;
}

export function detectDeviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Taipei';
  } catch {
    return 'Asia/Taipei';
  }
}

function detectPlatform(): MobilePlatform {
  const p = Capacitor.getPlatform();
  if (p === 'android' || p === 'ios') return p;
  return 'web';
}

function parseJsonBody(init?: RequestInit): Record<string, unknown> {
  if (!init?.body || typeof init.body !== 'string') return {};
  try {
    return JSON.parse(init.body) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * On-device LocalApiAdapter replacing the HTTP backend for standalone Capacitor apps.
 * Every `/api/*` request executes locally against on-device SQLite + Keychain/Keystore +
 * direct native HTTPS to Xiaomi Mi Fitness Cloud.
 */
export function createMobileBackendAdapter(options: CreateMobileBackendOptions): {
  adapter: LocalApiAdapter;
  syncManager: MobileSyncManager;
} {
  const { store, credentials, transport, onThemeChange, getAppVersion } = options;
  const getTimeZone = options.getTimeZone ?? detectDeviceTimeZone;
  const platform = options.platform ?? detectPlatform();
  const mealStore = options.meals ?? createDefaultMealStore(store);
  const aiStore = options.aiStore ?? createDefaultAiStore(store);
  const aiTransport = options.aiTransport ?? createMobileAiHttpTransport();
  const aiRoutes = createMobileAiRouteHandler({
    aiStore,
    aiTransport,
    mealStore,
    platform,
  });
  const syncManager =
    options.syncManager ?? new MobileSyncManager(store, credentials, transport, getTimeZone);

  // Bounded 16-entry LRU analytics cache keyed by monotonic dataVersion so switching tabs
  // (Today / Activity / Trends) or revisiting dates is instant without re-querying SQLite.
  const MAX_ANALYTICS_CACHE = 16;
  let dataVersion = 0;
  const analyticsCache = new Map<string, DailyOverview | TrendsResponse>();
  const invalidateAnalyticsCache = () => {
    dataVersion += 1;
    analyticsCache.clear();
  };
  syncManager.subscribe(() => {
    invalidateAnalyticsCache();
  });

  async function getOrComputeAnalytics<R extends DailyOverview | TrendsResponse>(
    cacheKey: string,
    compute: () => Promise<R>,
  ): Promise<R> {
    const versionAtStart = dataVersion;
    const hit = analyticsCache.get(cacheKey);
    if (hit) {
      analyticsCache.delete(cacheKey);
      analyticsCache.set(cacheKey, hit);
      return hit as R;
    }
    const result = await compute();
    if (dataVersion === versionAtStart) {
      if (analyticsCache.size >= MAX_ANALYTICS_CACHE) {
        const oldestKey = analyticsCache.keys().next().value;
        if (oldestKey !== undefined) analyticsCache.delete(oldestKey);
      }
      analyticsCache.set(cacheKey, result);
    }
    return result;
  }

  const adapter: LocalApiAdapter = {
    mode: 'mobile',
    platform,
    onThemeChange,
    subscribeDataUpdated: (listener) => syncManager.subscribe(listener),
    getSyncState: () => syncManager.getSyncState(),
    getAppVersion,
    clearLocalData: async () => {
      aiRoutes.abortAll();
      invalidateAnalyticsCache();
      await syncManager.clearLocalData();
      await aiStore.clearChatMessages();
    },

    async ping() {
      await store.init();
      return {
        ok: true,
        service: 'miband-pulse',
        authRequired: false,
        hasPasswordAuth: false,
        authenticated: true,
        multiUser: false,
        userCount: 1,
        user: null,
      };
    },

    async request<T>(rawPath: string, init: RequestInit = {}): Promise<T> {
      await store.init();
      const method = (init.method ?? 'GET').toUpperCase();
      const url = new URL(rawPath, 'https://miband-pulse.local');
      const path = url.pathname;
      const body = parseJsonBody(init);
      const timeZone = getTimeZone();
      const nowSec = Math.floor(Date.now() / 1000);
      const today = formatDateInTz(nowSec, timeZone);
      const hourBucket = getLocalHourInTz(nowSec, timeZone);

      const completeMobileMiLogin = async (creds: MiCredentials) => {
        const region = await discoverRegion(creds, transport);
        const saved: MiCredentials = { ...creds, region };
        return syncManager.runLoginTransition(async () => {
          const existingCreds = await credentials.loadCredentials();
          const prevMiUserId = (await store.getLastMiUserId()) ?? existingCreds?.userId ?? null;
          const switchedMiAccount = Boolean(
            prevMiUserId && saved.userId && prevMiUserId !== saved.userId,
          );
          syncManager.cancelPending();
          // Save new credentials BEFORE clearing local data so a Keystore/Keychain write failure
          // never permanently wipes the prior account's history. Do not re-persist Account A's
          // deviceId into DEVICE_ID_KEY when switching Mi accounts.
          await credentials.saveCredentials(saved, { persistStableDeviceId: !switchedMiAccount });
          if (switchedMiAccount) {
            aiRoutes.abortAll();
            try {
              await syncManager.clearLocalData();
              await aiStore.clearChatMessages();
            } catch (clearErr) {
              if (existingCreds) {
                await credentials.saveCredentials(existingCreds).catch(() => undefined);
              } else {
                await credentials.clearCredentials().catch(() => undefined);
                await credentials.clearStableDeviceId().catch(() => undefined);
              }
              throw clearErr;
            }
            // Clear Account A's stable deviceId AFTER saveCredentials so it is not immediately
            // re-persisted into Keychain/Keystore for Account B's future logins.
            await credentials.clearStableDeviceId();
          }
          await store.setLastMiUserId(saved.userId);
          await syncManager.resetAuthStatus();
          void syncManager.syncInitial();
          return saved;
        });
      };

      // --- Dashboard & Analytics ---
      if (method === 'GET' && path === '/api/dashboard/today') {
        const [overview, creds, syncStatus] = await Promise.all([
          getOrComputeAnalytics(`day:${today}:${hourBucket}:${timeZone}`, () =>
            buildDailyOverviewAsync(store, today, timeZone),
          ),
          credentials.loadCredentials(),
          store.getSyncStatus(),
        ]);
        return {
          ...overview,
          miConnected: creds !== null,
          syncStatus,
          syncing: syncManager.isInitialSyncing(),
        } as T;
      }

      if (method === 'GET' && path.startsWith('/api/dashboard/day/')) {
        const date = decodeURIComponent(path.slice('/api/dashboard/day/'.length));
        const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
        const isRealDate =
          dateMatch !== null &&
          (() => {
            const y = Number(dateMatch[1]);
            const m = Number(dateMatch[2]);
            const d = Number(dateMatch[3]);
            const dt = new Date(Date.UTC(y, m - 1, d));
            return (
              dt.getUTCFullYear() === y &&
              dt.getUTCMonth() + 1 === m &&
              dt.getUTCDate() === d
            );
          })();
        if (!isRealDate) {
          throw new Error('Invalid date format. Expected YYYY-MM-DD.');
        }
        const dayHourBucket = date === today ? hourBucket : 0;
        const [overview, creds, syncStatus] = await Promise.all([
          getOrComputeAnalytics(`day:${date}:${today}:${dayHourBucket}:${timeZone}`, () =>
            buildDailyOverviewAsync(store, date, timeZone),
          ),
          credentials.loadCredentials(),
          store.getSyncStatus(),
        ]);
        return {
          ...overview,
          miConnected: creds !== null,
          syncStatus,
          syncing: syncManager.isInitialSyncing(),
        } as T;
      }

      if (method === 'GET' && path === '/api/dashboard/trends') {
        const rawDays = Number(url.searchParams.get('days') ?? 30);
        const days = Math.min(90, Math.max(7, Math.round(Number.isFinite(rawDays) && rawDays > 0 ? rawDays : 30)));
        return (await getOrComputeAnalytics(`trends:${days}:${today}:${hourBucket}:${timeZone}`, () =>
          buildTrendsAsync(store, days, today, 'default', timeZone),
        )) as T;
      }

      // --- Mi Fitness Account ---
      if (method === 'GET' && path === '/api/mi/status') {
        const [creds, syncStatus] = await Promise.all([
          credentials.loadCredentials(),
          store.getSyncStatus(),
        ]);
        return {
          connected: creds !== null,
          userId: creds?.userId ?? null,
          region: creds?.region ?? null,
          healthHost: creds ? miHealthHost(creds.region) : null,
          deviceModelName: resolveWearableModelName(syncStatus.deviceModel),
          syncing: syncManager.isInitialSyncing(),
          syncStatus,
        } as T;
      }

      if (method === 'PUT' && path === '/api/mi/region') {
        const creds = await credentials.loadCredentials();
        if (!creds) {
          throw new Error('Mi Fitness account is not connected.');
        }
        const region = String(body.region ?? '').trim().toLowerCase();
        if (!(ALL_MI_REGIONS as readonly string[]).includes(region)) {
          throw new Error(`Invalid region. Expected one of: ${ALL_MI_REGIONS.join(', ')}`);
        }
        syncManager.cancelPending();
        const updated = { ...creds, region };
        await credentials.saveCredentials(updated, { persistStableDeviceId: false });
        // Reset incremental cursor so next sync fetches the full window from the new shard.
        await syncManager.resetSyncCursor();
        return {
          ok: true,
          region: updated.region,
          healthHost: miHealthHost(updated.region),
        } as T;
      }

      if (method === 'POST' && path === '/api/mi/login/password') {
        const email = typeof body.email === 'string' ? body.email : '';
        const password = typeof body.password === 'string' ? body.password : '';
        const challengeId = typeof body.challengeId === 'string' ? body.challengeId.trim() : '';
        const captchaCode = typeof body.captchaCode === 'string' ? body.captchaCode.trim() : '';

        if (!challengeId && (!email.trim() || !password)) {
          throw new Error('Email/phone and password are required.');
        }
        if (challengeId && !captchaCode) {
          throw new Error('Captcha code is required.');
        }

        const stableDeviceId = (await credentials.getStableDeviceId()) ?? undefined;
        let outcome;
        try {
          outcome = await loginWithPassword(
            email,
            password,
            stableDeviceId,
            challengeId ? { challengeId, code: captchaCode } : undefined,
            transport,
          );
        } catch (err) {
          if (challengeId) {
            cancelAuthChallenge(challengeId);
          }
          throw err;
        }

        if (outcome.status === 'challenge') {
          return { ok: false, challenge: outcome.challenge } as T;
        }

        const saved = await completeMobileMiLogin(outcome.credentials);
        return {
          ok: true,
          userId: saved.userId,
          region: saved.region,
          healthHost: miHealthHost(saved.region),
        } as T;
      }

      if (method === 'POST' && path === '/api/mi/login/otp') {
        const challengeId = typeof body.challengeId === 'string' ? body.challengeId.trim() : '';
        const code = typeof body.code === 'string' ? body.code.trim() : '';
        if (!challengeId || !code) {
          throw new Error('challengeId and code are required.');
        }
        const creds = await verifyEmailOtp(challengeId, code, transport);
        const saved = await completeMobileMiLogin(creds);
        return {
          ok: true,
          userId: saved.userId,
          region: saved.region,
          healthHost: miHealthHost(saved.region),
        } as T;
      }

      if (method === 'POST' && path === '/api/mi/login/otp/resend') {
        const challengeId = typeof body.challengeId === 'string' ? body.challengeId.trim() : '';
        if (!challengeId) {
          throw new Error('challengeId is required.');
        }
        const rawChannel = typeof body.channel === 'string' ? body.channel.trim().toLowerCase() : '';
        const channel = rawChannel === 'phone' || rawChannel === 'email' ? rawChannel : undefined;
        const captchaCode =
          typeof body.captchaCode === 'string' && body.captchaCode.trim()
            ? body.captchaCode.trim()
            : undefined;
        const result = await sendEmailOtp(challengeId, transport, { channel, captchaCode });
        return {
          ok: true,
          sent: result.sent,
          channel: result.channel,
          availableChannels: result.availableChannels,
          maskedTarget: result.maskedTarget,
          captchaImageBase64: result.captchaImageBase64,
          otpSendNeedsCaptcha: result.otpSendNeedsCaptcha,
          message: result.message,
        } as T;
      }

      if (method === 'POST' && path === '/api/mi/logout') {
        // Cancel any in-flight sync synchronously first so token-refresh callbacks cannot
        // re-save credentials after clearCredentials() deletes them.
        syncManager.cancelPending();
        aiRoutes.abortAll();
        const existingCreds = await credentials.loadCredentials();
        if (existingCreds?.userId && !(await store.getLastMiUserId())) {
          await store.setLastMiUserId(existingCreds.userId);
        }
        await credentials.clearCredentials();
        await syncManager.markDisconnected();
        await aiStore.clearChatMessages();
        return { ok: true } as T;
      }

      // --- Sync ---
      if (method === 'POST' && path === '/api/sync/now') {
        const days = typeof body.days === 'number' && Number.isFinite(body.days) ? body.days : 7;
        const incremental = typeof body.incremental === 'boolean' ? body.incremental : days <= 7;
        const result = await syncManager.syncNow(days, 'manual', { incremental });
        const syncStatus = await store.getSyncStatus();
        return { ok: true, result, syncStatus } as T;
      }

      // --- Profile Settings ---
      if (method === 'GET' && path === '/api/settings') {
        const profile = await store.getUserProfile();
        return {
          profile,
          timeZone,
          authRequired: false,
        } as T;
      }

      if (method === 'PUT' && path === '/api/settings') {
        const prevProfile = await store.getUserProfile();
        const updated = await store.saveUserProfile(body as Partial<UserProfileSettings>);
        const locChanged =
          updated.weatherHeatAdjust &&
          updated.weatherLat != null &&
          updated.weatherLon != null &&
          (!prevProfile.weatherHeatAdjust ||
            updated.weatherLat !== prevProfile.weatherLat ||
            updated.weatherLon !== prevProfile.weatherLon);
        if (locChanged) {
          await syncManager.enrichWorkoutWeather().catch(() => undefined);
        }
        invalidateAnalyticsCache();
        syncManager.notifySettingsChanged();
        return { ok: true, profile: updated } as T;
      }

      // --- Meal Photo Logs (stored locally; never wiped by Xiaomi cache clears) ---
      if (method === 'GET' && path === '/api/meals/dates') {
        const from = (url.searchParams.get('from') ?? '').trim();
        const to = (url.searchParams.get('to') ?? '').trim();
        if (!isMealDateRangeValid(from, to)) {
          throw new Error('Invalid date range. Provide valid YYYY-MM-DD from and to parameters.');
        }
        return (await mealStore.getDatesInRange(from, to)) as T;
      }

      if (method === 'GET' && path === '/api/meals/storage') {
        return (await mealStore.getStorageInfo()) as T;
      }

      if (method === 'GET' && path === '/api/meals') {
        const dateParam = url.searchParams.get('date');
        if (dateParam !== null) {
          const date = dateParam.trim();
          if (!isValidMealIsoDate(date)) {
            throw new Error('Invalid date format. Expected YYYY-MM-DD.');
          }
          return (await mealStore.listByDate(date)) as T;
        }
        const query = parseMealHistoryQuery({
          beforeTs: url.searchParams.get('beforeTs'),
          beforeId: url.searchParams.get('beforeId'),
          limit: url.searchParams.get('limit'),
          mealType: url.searchParams.get('mealType'),
          q: url.searchParams.get('q'),
        });
        return (await mealStore.listHistory(query)) as T;
      }

      if (method === 'POST' && path === '/api/meals') {
        const normalized = normalizeCreateMealInput(body, { nowSec, timeZone });
        if (!normalized.ok) {
          throw new Error(normalized.error);
        }
        const meal = await mealStore.create(normalized.value, nowSec);
        return { ok: true, meal } as T;
      }

      if (method === 'DELETE' && path === '/api/meals') {
        if (body.confirm !== true) {
          throw new Error('Confirmation required: pass {"confirm": true}.');
        }
        const deleted = await mealStore.deleteAll();
        return { ok: true, deleted } as T;
      }

      if (path.startsWith('/api/meals/')) {
        const rawId = decodeURIComponent(path.slice('/api/meals/'.length));
        if (!rawId.includes('/')) {
          const id = normalizeMealId(rawId);
          if (!id) {
            throw new Error('Invalid meal ID.');
          }
          if (method === 'GET') {
            const meal = await mealStore.getById(id);
            if (!meal) throw new Error('Meal log not found.');
            return { meal } as T;
          }
          if (method === 'PUT') {
            const result = await mealStore.update(id, body, { nowSec, timeZone });
            if (!result.ok) throw new Error(result.error);
            return { ok: true, meal: result.meal } as T;
          }
          if (method === 'DELETE') {
            const deleted = await mealStore.delete(id);
            if (!deleted) throw new Error('Meal log not found.');
            return { ok: true } as T;
          }
        }
      }

      // --- Optional BYOK AI Assistant & Meal Photo Estimation ---
      const aiResult = await aiRoutes.handle(method, path, body, init.signal);
      if (aiResult.handled) {
        return aiResult.value as T;
      }

      throw new Error(`Unsupported standalone mobile route: ${method} ${path}`);
    },
  };

  return { adapter, syncManager };
}
