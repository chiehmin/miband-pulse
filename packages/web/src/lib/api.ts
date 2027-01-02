import type { PingResult } from '@miband-pulse/core/contracts';
import { IS_DEMO_MODE } from './demoMode';
import { getLocalApiAdapter } from './localAdapter';
import {
  AccountInfoResponse,
  AiChatListResponse,
  AiChatRequestInput,
  AiChatSendResponse,
  AiErrorCode,
  AiEstimateMealRequestInput,
  AiListModelsResponse,
  AiMealEstimateResponse,
  AiProfile,
  AiReasoningEffort,
  AiStateResponse,
  AiTestConnectionInput,
  AiTestConnectionResponse,
  AuthUser,
  CreateMealInput,
  DailyOverview,
  FamilyMemberSummary,
  MealDatesResponse,
  MealLogRecord,
  MealsDayResponse,
  MealsHistoryResponse,
  MealStorageInfo,
  MealType,
  MiStatusResponse,
  TrendsResponse,
  UpdateMealInput,
  UpsertAiProfileInput,
  UserProfileSettings,
  UserRole,
} from './types';

export type { PingResult };

export class ApiAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApiAuthError';
  }
}

export class ApiAiError extends Error {
  readonly code: AiErrorCode;
  readonly upstreamStatus?: number;

  constructor(code: AiErrorCode, message: string, upstreamStatus?: number) {
    super(message);
    this.name = 'ApiAiError';
    this.code = code;
    this.upstreamStatus = upstreamStatus;
  }
}

export async function pingServer(token = ''): Promise<PingResult> {
  const local = getLocalApiAdapter();
  if (local) {
    return local.ping();
  }
  if (IS_DEMO_MODE) {
    const { demoPingServer } = await import('./demoData');
    return demoPingServer();
  }
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), 10_000) : null;
  let res: Response;
  try {
    res = await fetch('/api/auth/ping', {
      headers,
      signal: controller?.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Server connection timed out.');
    }
    throw err;
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId);
  }

  if (!res.ok) {
    throw new Error(`Server responded with HTTP ${res.status}`);
  }
  let data: PingResult;
  try {
    data = (await res.json()) as PingResult;
  } catch {
    throw new Error('Unexpected non-JSON response from MiBand Pulse backend.');
  }
  if (data.service !== 'miband-pulse') {
    throw new Error('Unexpected response from MiBand Pulse backend.');
  }
  return data;
}

export async function loginToServer(credentials: {
  username?: string;
  password?: string;
  token?: string;
}): Promise<{ token: string; expiresAt: number | null; user: AuthUser | null }> {
  const local = getLocalApiAdapter();
  if (local) {
    return { token: '', expiresAt: null, user: null };
  }
  if (IS_DEMO_MODE) {
    const { demoLoginToServer } = await import('./demoData');
    return demoLoginToServer();
  }
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(credentials),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    token?: string;
    expiresAt?: number | null;
    user?: AuthUser | null;
    error?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Login failed (HTTP ${res.status})`);
  }
  return {
    token: data.token ?? '',
    expiresAt: data.expiresAt ?? null,
    user: data.user ?? null,
  };
}

const MAX_MEAL_PHOTO_BLOB_CACHE = 60;

function safeRevokeObjectUrl(url: string): void {
  if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return;
  try {
    URL.revokeObjectURL(url);
  } catch {
    // ignore revocation errors
  }
}

export class PulseApiClient {
  private readonly token: string;
  private readonly mealPhotoBlobCache = new Map<string, string>();
  private readonly mealPhotoInFlight = new Map<string, Promise<string | null>>();
  private readonly mealPhotoControllers = new Map<string, AbortController>();
  private readonly mealPhotoRetainedWaiters = new Map<string, number>();
  private readonly mealPhotoLiveUrls = new Set<string>();
  private readonly mealPhotoRefCounts = new Map<string, number>();
  private readonly mealPhotoPendingRevoke = new Set<string>();
  private mealPhotoCacheEpoch = 0;

  constructor(token = '') {
    this.token = token;
  }

  private revokeTrackedBlob(url: string): void {
    this.mealPhotoLiveUrls.delete(url);
    this.mealPhotoPendingRevoke.delete(url);
    this.mealPhotoRefCounts.delete(url);
    safeRevokeObjectUrl(url);
  }

  /** Returns true when `url` is non-`blob:` or a `blob:` URL that has not been revoked. */
  isMealPhotoUrlAlive(url: string): boolean {
    if (!url.startsWith('blob:')) return true;
    return this.mealPhotoLiveUrls.has(url);
  }

  /**
   * Marks an authenticated `blob:` URL as actively rendered by a mounted component.
   * Returns `false` if the URL was already revoked. Never clears `mealPhotoPendingRevoke`
   * so already-evicted URLs are still revoked once the last active retainer releases them.
   */
  retainMealPhotoUrl(url: string): boolean {
    if (!url.startsWith('blob:')) return true;
    if (!this.mealPhotoLiveUrls.has(url)) return false;
    this.mealPhotoRefCounts.set(url, (this.mealPhotoRefCounts.get(url) ?? 0) + 1);
    return true;
  }

  /** Releases a previously retained `blob:` URL, revoking it if already evicted from LRU. */
  releaseMealPhotoUrl(url: string): void {
    if (!url.startsWith('blob:')) return;
    const next = (this.mealPhotoRefCounts.get(url) ?? 0) - 1;
    if (next <= 0) {
      this.mealPhotoRefCounts.delete(url);
      if (this.mealPhotoPendingRevoke.has(url)) {
        this.revokeTrackedBlob(url);
      }
    } else {
      this.mealPhotoRefCounts.set(url, next);
    }
  }

  private scheduleBlobRevoke(url: string): void {
    if (!this.mealPhotoLiveUrls.has(url)) return;
    if ((this.mealPhotoRefCounts.get(url) ?? 0) > 0) {
      this.mealPhotoPendingRevoke.add(url);
    } else {
      this.revokeTrackedBlob(url);
    }
  }

  private evictMealPhotoEntries(mealId: string): void {
    const prefix = `${mealId}:`;
    for (const [key, url] of [...this.mealPhotoBlobCache.entries()]) {
      if (key.startsWith(prefix)) {
        this.mealPhotoBlobCache.delete(key);
        this.scheduleBlobRevoke(url);
      }
    }
    const toAbort: AbortController[] = [];
    for (const key of [...this.mealPhotoInFlight.keys()]) {
      if (key.startsWith(prefix)) {
        const ctrl = this.mealPhotoControllers.get(key);
        if (ctrl) {
          this.mealPhotoControllers.delete(key);
          toAbort.push(ctrl);
        }
        this.mealPhotoInFlight.delete(key);
        this.mealPhotoRetainedWaiters.delete(key);
      }
    }
    for (const ctrl of toAbort) {
      ctrl.abort();
    }
  }

  /**
   * Aborts all in-flight photo fetches, bumps the cache epoch so late completions are
   * discarded, and revokes all tracked `blob:` URLs (call on logout, user switch, or unmount).
   */
  revokeCachedMealPhotos(): void {
    this.mealPhotoCacheEpoch += 1;
    const toAbort = [...this.mealPhotoControllers.values()];
    const liveUrls = [...this.mealPhotoLiveUrls];
    this.mealPhotoControllers.clear();
    this.mealPhotoInFlight.clear();
    this.mealPhotoRetainedWaiters.clear();
    this.mealPhotoBlobCache.clear();
    this.mealPhotoLiveUrls.clear();
    this.mealPhotoPendingRevoke.clear();
    this.mealPhotoRefCounts.clear();
    for (const ctrl of toAbort) {
      ctrl.abort();
    }
    for (const url of liveUrls) {
      safeRevokeObjectUrl(url);
    }
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const local = getLocalApiAdapter();
    if (local) {
      return local.request<T>(path, init);
    }
    if (IS_DEMO_MODE) {
      const { demoApiRequest } = await import('./demoData');
      return demoApiRequest<T>(path, init);
    }
    const headers = new Headers(init.headers);
    if (!headers.has('Content-Type') && init.body) {
      headers.set('Content-Type', 'application/json');
    }
    if (this.token) {
      headers.set('Authorization', `Bearer ${this.token}`);
    }
    const res = await fetch(path, { ...init, headers });
    if (res.status === 401) {
      throw new ApiAuthError('Session expired or unauthorized.');
    }
    if (res.status === 204) {
      return {} as T;
    }

    const contentType = res.headers.get('content-type') ?? '';
    let data: (T & { error?: string; code?: string; status?: number }) | null = null;
    try {
      data = (await res.json()) as T & { error?: string; code?: string; status?: number };
    } catch {
      data = null;
    }

    if (!res.ok && res.status !== 202) {
      if (data?.code && typeof data.code === 'string') {
        throw new ApiAiError(
          data.code as AiErrorCode,
          data.error || `Request failed (HTTP ${res.status})`,
          typeof data.status === 'number' ? data.status : res.status,
        );
      }
      throw new Error(data?.error || `Request failed (HTTP ${res.status})`);
    }
    if (data === null) {
      throw new Error(
        `Unexpected non-JSON response from server (HTTP ${res.status}${contentType ? `, ${contentType.split(';')[0]}` : ''}).`,
      );
    }
    return data;
  }

  getToday(signal?: AbortSignal): Promise<DailyOverview> {
    return this.request('/api/dashboard/today', signal ? { signal } : {});
  }

  getDay(date: string, signal?: AbortSignal): Promise<DailyOverview> {
    return this.request(`/api/dashboard/day/${date}`, signal ? { signal } : {});
  }

  getTrends(days = 30, signal?: AbortSignal): Promise<TrendsResponse> {
    return this.request(`/api/dashboard/trends?days=${days}`, signal ? { signal } : {});
  }

  getMiStatus(signal?: AbortSignal): Promise<MiStatusResponse> {
    return this.request('/api/mi/status', signal ? { signal } : {});
  }

  updateMiRegion(region: string): Promise<{ ok: boolean; region: string; healthHost: string }> {
    return this.request('/api/mi/region', {
      method: 'PUT',
      body: JSON.stringify({ region }),
    });
  }

  loginMiPassword(payload: {
    email?: string;
    password?: string;
    challengeId?: string;
    captchaCode?: string;
  }): Promise<{
    ok: boolean;
    userId?: string;
    region?: string;
    challenge?: {
      type: 'otp' | 'captcha';
      challengeId: string;
      message: string;
      channel?: 'email' | 'phone';
      availableChannels?: Array<'email' | 'phone'>;
      maskedTarget?: string;
      notificationUrl?: string;
      captchaImageBase64?: string;
      otpSendNeedsCaptcha?: boolean;
    };
  }> {
    return this.request('/api/mi/login/password', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  verifyMiOtp(
    challengeId: string,
    code: string,
  ): Promise<{ ok: boolean; userId: string; region: string }> {
    return this.request('/api/mi/login/otp', {
      method: 'POST',
      body: JSON.stringify({ challengeId, code }),
    });
  }

  resendMiOtp(
    challengeId: string,
    options?: { channel?: 'email' | 'phone'; captchaCode?: string },
  ): Promise<{
    ok: boolean;
    sent?: boolean;
    channel?: 'email' | 'phone';
    availableChannels?: Array<'email' | 'phone'>;
    maskedTarget: string;
    captchaImageBase64?: string;
    otpSendNeedsCaptcha?: boolean;
    message?: string;
  }> {
    return this.request('/api/mi/login/otp/resend', {
      method: 'POST',
      body: JSON.stringify({
        challengeId,
        ...(options?.channel ? { channel: options.channel } : {}),
        ...(options?.captchaCode ? { captchaCode: options.captchaCode } : {}),
      }),
    });
  }

  logoutMi(): Promise<{ ok: boolean }> {
    return this.request('/api/mi/logout', { method: 'POST' });
  }

  syncNow(days = 7): Promise<{ ok: boolean; result: Record<string, number> }> {
    return this.request('/api/sync/now', {
      method: 'POST',
      body: JSON.stringify({ days }),
    });
  }

  getSettings(): Promise<{ profile: UserProfileSettings; timeZone: string }> {
    return this.request('/api/settings');
  }

  updateSettings(profile: Partial<UserProfileSettings>): Promise<{ profile: UserProfileSettings }> {
    return this.request('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(profile),
    });
  }

  getAccount(): Promise<AccountInfoResponse> {
    return this.request('/api/account');
  }

  updateAccount(patch: {
    displayName?: string;
    username?: string;
    currentPassword?: string;
    newPassword?: string;
  }): Promise<{ ok: boolean; user: AuthUser; token?: string }> {
    return this.request('/api/account', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  }

  rotatePersonalToken(): Promise<{ ok: boolean; personalApiToken: string }> {
    return this.request('/api/account/token/rotate', { method: 'POST' });
  }

  listUsers(): Promise<{ users: FamilyMemberSummary[] }> {
    return this.request('/api/users');
  }

  createUser(payload: {
    username: string;
    displayName: string;
    password?: string;
    role?: UserRole;
  }): Promise<{ ok: boolean; user: AuthUser }> {
    return this.request('/api/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateUser(
    id: string,
    payload: {
      username?: string;
      displayName?: string;
      password?: string;
      role?: UserRole;
    },
  ): Promise<{ ok: boolean; user: AuthUser; token?: string }> {
    return this.request(`/api/users/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  deleteUser(id: string): Promise<{ ok: boolean }> {
    return this.request(`/api/users/${id}`, { method: 'DELETE' });
  }

  switchUser(userId: string): Promise<{ ok: boolean; token: string; user: AuthUser }> {
    return this.request('/api/auth/switch', {
      method: 'POST',
      body: JSON.stringify({ userId }),
    });
  }

  getMealsByDate(date: string, signal?: AbortSignal): Promise<MealsDayResponse> {
    return this.request(
      `/api/meals?date=${encodeURIComponent(date)}`,
      signal ? { signal } : {},
    );
  }

  getMealsHistory(
    params: {
      beforeTs?: number;
      beforeId?: string;
      limit?: number;
      mealType?: MealType | 'all';
      q?: string;
    } = {},
    signal?: AbortSignal,
  ): Promise<MealsHistoryResponse> {
    const qs = new URLSearchParams();
    if (params.beforeTs !== undefined && params.beforeId) {
      qs.set('beforeTs', String(params.beforeTs));
      qs.set('beforeId', params.beforeId);
    }
    if (params.limit !== undefined) qs.set('limit', String(params.limit));
    if (params.mealType && params.mealType !== 'all') qs.set('mealType', params.mealType);
    if (params.q && params.q.trim()) qs.set('q', params.q.trim());
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request(`/api/meals${suffix}`, signal ? { signal } : {});
  }

  getMealDates(from: string, to: string, signal?: AbortSignal): Promise<MealDatesResponse> {
    return this.request(
      `/api/meals/dates?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
      signal ? { signal } : {},
    );
  }

  getMealStorage(signal?: AbortSignal): Promise<MealStorageInfo> {
    return this.request('/api/meals/storage', signal ? { signal } : {});
  }

  createMeal(input: CreateMealInput): Promise<{ ok: boolean; meal: MealLogRecord }> {
    return this.request('/api/meals', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async updateMeal(
    id: string,
    patch: UpdateMealInput,
  ): Promise<{ ok: boolean; meal: MealLogRecord }> {
    const res = await this.request<{ ok: boolean; meal: MealLogRecord }>(
      `/api/meals/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(patch),
      },
    );
    if (patch.photoDataUrl !== undefined || patch.thumbDataUrl !== undefined || patch.removePhoto) {
      this.evictMealPhotoEntries(id);
    }
    return res;
  }

  async deleteMeal(id: string): Promise<{ ok: boolean }> {
    const res = await this.request<{ ok: boolean }>(`/api/meals/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    this.evictMealPhotoEntries(id);
    return res;
  }

  async deleteAllMeals(): Promise<{ ok: boolean; deleted: number }> {
    const res = await this.request<{ ok: boolean; deleted: number }>('/api/meals', {
      method: 'DELETE',
      body: JSON.stringify({ confirm: true }),
    });
    this.revokeCachedMealPhotos();
    return res;
  }

  getAiState(signal?: AbortSignal): Promise<AiStateResponse> {
    return this.request('/api/ai/state', signal ? { signal } : {});
  }

  updateAiState(patch: {
    enabled?: boolean;
    activeProfileId?: string | null;
  }): Promise<AiStateResponse> {
    return this.request('/api/ai/state', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  }

  upsertAiProfile(
    id: string,
    input: UpsertAiProfileInput,
  ): Promise<{ ok: true; profile: AiProfile; state: AiStateResponse }> {
    return this.request(`/api/ai/profiles/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  }

  patchAiProfileReasoningEffort(
    id: string,
    reasoningEffort: AiReasoningEffort,
  ): Promise<{ ok: true; profile: AiProfile; state: AiStateResponse }> {
    return this.request(`/api/ai/profiles/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ reasoningEffort }),
    });
  }

  deleteAiProfile(id: string): Promise<{ ok: true; state: AiStateResponse }> {
    return this.request(`/api/ai/profiles/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  clearAiProfileKey(id: string): Promise<{ ok: true; state: AiStateResponse }> {
    return this.request(`/api/ai/profiles/${encodeURIComponent(id)}/key`, {
      method: 'DELETE',
    });
  }

  testAiConnection(
    input: AiTestConnectionInput,
    signal?: AbortSignal,
  ): Promise<AiTestConnectionResponse> {
    return this.request('/api/ai/test', {
      method: 'POST',
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    });
  }

  listAiModels(
    input: AiTestConnectionInput,
    signal?: AbortSignal,
  ): Promise<AiListModelsResponse> {
    return this.request('/api/ai/models', {
      method: 'POST',
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    });
  }

  getAiChat(signal?: AbortSignal): Promise<AiChatListResponse> {
    return this.request('/api/ai/chat', signal ? { signal } : {});
  }

  clearAiChat(): Promise<{ ok: true; deleted: number }> {
    return this.request('/api/ai/chat', {
      method: 'DELETE',
      body: JSON.stringify({ confirm: true }),
    });
  }

  sendAiChat(
    input: AiChatRequestInput,
    signal?: AbortSignal,
  ): Promise<AiChatSendResponse> {
    return this.request('/api/ai/chat', {
      method: 'POST',
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    });
  }

  estimateMealWithAi(
    input: AiEstimateMealRequestInput,
    signal?: AbortSignal,
  ): Promise<AiMealEstimateResponse> {
    return this.request('/api/ai/estimate-meal', {
      method: 'POST',
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    });
  }

  /**
   * Resolves a renderable image URL for a meal photo.
   * On Mobile/Demo, returns the local `Capacitor.convertFileSrc` or data URL directly.
   * On Server HTTP mode, fetches with the `Authorization: Bearer` header (never leaking
   * tokens in URL query strings) and stores a bounded LRU cache of `blob:` URLs.
   * Pass `{ retain: true }` to atomically increment the `blob:` ref-count synchronously
   * before resolving (eliminating microtask eviction races); caller must invoke
   * `releaseMealPhotoUrl(url)` whenever a non-null `blob:` URL is returned.
   */
  async resolveMealPhotoUrl(
    meal: MealLogRecord,
    variant: 'full' | 'thumb' = 'full',
    options: { retain?: boolean } = {},
  ): Promise<string | null> {
    if (!meal.hasPhoto) return null;
    if (variant === 'thumb') {
      if (meal.thumbUrl) return meal.thumbUrl;
      if (meal.thumbDataUrl) return meal.thumbDataUrl;
    } else if (meal.photoUrl) {
      return meal.photoUrl;
    }
    if (getLocalApiAdapter() || IS_DEMO_MODE) {
      return meal.photoUrl || meal.thumbUrl || meal.thumbDataUrl || null;
    }

    const retain = options.retain === true;
    const cacheKey = `${meal.id}:${variant}:${meal.photoSha256 ?? ''}`;
    const hit = this.mealPhotoBlobCache.get(cacheKey);
    if (hit && this.mealPhotoLiveUrls.has(hit)) {
      this.mealPhotoBlobCache.delete(cacheKey);
      this.mealPhotoBlobCache.set(cacheKey, hit);
      if (retain) {
        this.mealPhotoRefCounts.set(hit, (this.mealPhotoRefCounts.get(hit) ?? 0) + 1);
      }
      return hit;
    }
    const existing = this.mealPhotoInFlight.get(cacheKey);
    if (existing) {
      if (retain) {
        this.mealPhotoRetainedWaiters.set(
          cacheKey,
          (this.mealPhotoRetainedWaiters.get(cacheKey) ?? 0) + 1,
        );
      }
      return existing;
    }

    const epoch = this.mealPhotoCacheEpoch;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    if (controller) this.mealPhotoControllers.set(cacheKey, controller);
    if (retain) {
      this.mealPhotoRetainedWaiters.set(cacheKey, 1);
    }

    let promise!: Promise<string | null>;
    promise = (async (): Promise<string | null> => {
      const qs = new URLSearchParams({ variant });
      // Only send `?v=` for full photos where `photoSha256` matches the full-image bytes;
      // thumbnails rely on server `ETag` (`private, no-cache`) so updated thumbs never stall.
      if (variant === 'full' && meal.photoSha256) qs.set('v', meal.photoSha256);
      const headers: Record<string, string> = {};
      if (this.token) headers.Authorization = `Bearer ${this.token}`;
      let blob: Blob;
      try {
        const res = await fetch(`/api/meals/${encodeURIComponent(meal.id)}/photo?${qs.toString()}`, {
          headers,
          signal: controller?.signal,
        });
        if (
          epoch !== this.mealPhotoCacheEpoch ||
          controller?.signal.aborted ||
          this.mealPhotoInFlight.get(cacheKey) !== promise
        ) {
          return null;
        }
        if (res.status === 401) {
          throw new ApiAuthError('Session expired or unauthorized.');
        }
        if (!res.ok) return null;
        blob = await res.blob();
      } catch (err) {
        if (
          (err instanceof Error && err.name === 'AbortError') ||
          epoch !== this.mealPhotoCacheEpoch ||
          controller?.signal.aborted ||
          this.mealPhotoInFlight.get(cacheKey) !== promise
        ) {
          return null;
        }
        throw err;
      }
      if (
        epoch !== this.mealPhotoCacheEpoch ||
        controller?.signal.aborted ||
        this.mealPhotoInFlight.get(cacheKey) !== promise
      ) {
        return null;
      }
      if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
        return null;
      }
      const objectUrl = URL.createObjectURL(blob);
      this.mealPhotoLiveUrls.add(objectUrl);
      const waiters = this.mealPhotoRetainedWaiters.get(cacheKey) ?? 0;
      this.mealPhotoRetainedWaiters.delete(cacheKey);
      if (waiters > 0) {
        this.mealPhotoRefCounts.set(objectUrl, waiters);
      }
      if (this.mealPhotoBlobCache.size >= MAX_MEAL_PHOTO_BLOB_CACHE) {
        const oldestKey = this.mealPhotoBlobCache.keys().next().value;
        if (oldestKey !== undefined) {
          const oldestUrl = this.mealPhotoBlobCache.get(oldestKey);
          this.mealPhotoBlobCache.delete(oldestKey);
          if (oldestUrl) {
            this.scheduleBlobRevoke(oldestUrl);
          }
        }
      }
      this.mealPhotoBlobCache.set(cacheKey, objectUrl);
      if (this.mealPhotoInFlight.get(cacheKey) === promise) {
        this.mealPhotoInFlight.delete(cacheKey);
      }
      if (controller && this.mealPhotoControllers.get(cacheKey) === controller) {
        this.mealPhotoControllers.delete(cacheKey);
      }
      return objectUrl;
    })().finally(() => {
      if (this.mealPhotoInFlight.get(cacheKey) === promise) {
        this.mealPhotoInFlight.delete(cacheKey);
        this.mealPhotoRetainedWaiters.delete(cacheKey);
      }
      if (controller && this.mealPhotoControllers.get(cacheKey) === controller) {
        this.mealPhotoControllers.delete(cacheKey);
      }
    });

    this.mealPhotoInFlight.set(cacheKey, promise);
    return promise;
  }
}
