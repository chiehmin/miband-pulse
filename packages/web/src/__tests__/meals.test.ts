import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MealsCard } from '../components/today/MealsCard';
import {
  buildEatenTimestampForDate,
  defaultMealTypeForHm,
  formatMealDateHeading,
} from '../components/meals/mealUtils';
import { PulseApiClient } from '../lib/api';
import { demoApiRequest } from '../lib/demoData';
import { resetDemoMeals } from '../lib/demoMeals';
import { copy, SUPPORTED_LANGUAGES } from '../lib/i18n';
import {
  compressMealImageFromBlob,
  formatBytesCompact,
  MealImageError,
} from '../lib/imageCompress';
import {
  enterSamplePreview,
  exitSamplePreview,
  registerLocalApiAdapter,
} from '../lib/localAdapter';
import type {
  MealDatesResponse,
  MealLogRecord,
  MealsDayResponse,
  MealsHistoryResponse,
  MealStorageInfo,
} from '../lib/types';

const SAMPLE_MEAL: MealLogRecord = {
  id: '11111111-1111-4111-8111-111111111111',
  date: '2026-01-02',
  eatenTs: 1767328200,
  tzOffsetMin: 480,
  mealType: 'lunch',
  title: 'Chicken Bento',
  notes: 'Extra broccoli',
  calories: 640,
  proteinG: 46,
  carbsG: 62,
  fatG: 18,
  hasPhoto: false,
  photoSha256: null,
  photoWidth: null,
  photoHeight: null,
  createdAt: 1767328200,
  updatedAt: 1767328200,
};

describe('web meals UI, helpers, and demo adapter', () => {
  beforeEach(() => {
    resetDemoMeals();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    exitSamplePreview();
    registerLocalApiAdapter(null);
  });

  it('renders MealsCard empty and populated states across all supported locales', () => {
    for (const { code } of SUPPORTED_LANGUAGES) {
      const t = copy[code];
      const emptyHtml = renderToStaticMarkup(
        createElement(MealsCard, {
          lang: code,
          api: null,
          meals: [],
          summary: {
            mealCount: 0,
            calories: 0,
            proteinG: 0,
            carbsG: 0,
            fatG: 0,
            hasCalories: false,
            hasMacros: false,
          },
          loading: false,
          error: null,
          totalBurnCalories: 2100,
          hasBmr: true,
          onAddMeal: () => {},
          onSelectMeal: () => {},
          onOpenHistory: () => {},
        }),
      );
      expect(emptyHtml).toContain(t.mealsTitle);
      expect(emptyHtml).toContain(t.mealsEmptyTitle);
      expect(emptyHtml).toContain(t.mealsHistoryBtn);

      const fullHtml = renderToStaticMarkup(
        createElement(MealsCard, {
          lang: code,
          api: null,
          meals: [SAMPLE_MEAL],
          summary: {
            mealCount: 1,
            calories: 640,
            proteinG: 46,
            carbsG: 62,
            fatG: 18,
            hasCalories: true,
            hasMacros: true,
          },
          loading: false,
          error: null,
          totalBurnCalories: 2100,
          hasBmr: true,
          onAddMeal: () => {},
          onSelectMeal: () => {},
          onOpenHistory: () => {},
        }),
      );
      expect(fullHtml).toContain('Chicken Bento');
      expect(fullHtml).toContain('640');
      expect(fullHtml).toContain('-1,460');
      expect(fullHtml).toContain('46g');
    }

    // Error state with zero meals suppresses the "no meals yet" empty CTA
    const errHtml = renderToStaticMarkup(
      createElement(MealsCard, {
        lang: 'en',
        api: null,
        meals: [],
        summary: {
          mealCount: 0,
          calories: 0,
          proteinG: 0,
          carbsG: 0,
          fatG: 0,
          hasCalories: false,
          hasMacros: false,
        },
        loading: false,
        error: 'Network failed',
        totalBurnCalories: null,
        hasBmr: false,
        onAddMeal: () => {},
        onSelectMeal: () => {},
        onOpenHistory: () => {},
      }),
    );
    expect(errHtml).toContain('Network failed');
    expect(errHtml).not.toContain(copy.en.mealsEmptyTitle);
  });

  it('handles /api/meals* in demoApiRequest (seed, filter, create, delete)', async () => {
    const history = await demoApiRequest<MealsHistoryResponse>('/api/meals?limit=10');
    expect(history.meals.length).toBeGreaterThanOrEqual(5);

    const storage = await demoApiRequest<MealStorageInfo>('/api/meals/storage');
    expect(storage.count).toBe(history.meals.length);
    expect(storage.photoCount).toBe(history.meals.length);

    const firstDate = history.meals[0].date;
    const day = await demoApiRequest<MealsDayResponse>(`/api/meals?date=${firstDate}`);
    expect(day.meals.length).toBeGreaterThanOrEqual(1);

    const dates = await demoApiRequest<MealDatesResponse>(
      `/api/meals/dates?from=${history.meals[history.meals.length - 1].date}&to=${firstDate}`,
    );
    expect(dates.counts[firstDate]).toBe(day.meals.length);

    const ramen = await demoApiRequest<MealsHistoryResponse>('/api/meals?q=ramen');
    expect(ramen.meals).toHaveLength(1);

    const created = await demoApiRequest<{ ok: boolean; meal: MealLogRecord }>('/api/meals', {
      method: 'POST',
      body: JSON.stringify({ title: 'Demo espresso', calories: 15, mealType: 'snack' }),
    });
    expect(created.ok).toBe(true);

    await demoApiRequest('/api/meals/' + created.meal.id, { method: 'DELETE' });
    const cleared = await demoApiRequest<{ ok: boolean; deleted: number }>('/api/meals', {
      method: 'DELETE',
      body: JSON.stringify({ confirm: true }),
    });
    expect(cleared.deleted).toBe(history.meals.length);
  });

  it('formats helper values accurately', () => {
    expect(formatBytesCompact(0)).toBe('0 KB');
    expect(formatBytesCompact(512)).toBe('1 KB');
    expect(formatBytesCompact(250 * 1024)).toBe('250 KB');
    expect(formatBytesCompact(2.5 * 1024 * 1024)).toBe('2.5 MB');
    expect(defaultMealTypeForHm('08:30')).toBe('breakfast');
    expect(defaultMealTypeForHm('19:15')).toBe('dinner');
    const built = buildEatenTimestampForDate('2026-01-02', '12:30');
    expect(Number.isFinite(built.eatenTs)).toBe(true);
    expect(Math.abs(built.tzOffsetMin)).toBeLessThanOrEqual(840);
    expect(formatMealDateHeading('2026-01-02', '2026-01-02', 'zh-TW', copy['zh-TW'])).toBe('今天 · 01-02');
    expect(formatMealDateHeading('2026-01-01', '2026-01-02', 'en', copy.en)).toBe('Yesterday · 01-01');
  });

  it('classifies truncated (<4 byte) or non-JPEG canvas.toDataURL output as encoder_unavailable', async () => {
    try {
      for (const badDataUrl of ['data:image/jpeg;base64,', 'data:image/jpeg;base64,/9j/', 'data:image/png;base64,iVBORw==']) {
        vi.stubGlobal('createImageBitmap', async () => ({ width: 10, height: 10, close: () => {} }));
        vi.stubGlobal('document', {
          createElement: () => ({
            width: 0,
            height: 0,
            getContext: () => ({ fillStyle: '', fillRect: () => {}, drawImage: () => {} }),
            toDataURL: () => badDataUrl,
          }),
        });
        await expect(
          compressMealImageFromBlob(new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/jpeg' })),
        ).rejects.toSatisfy((err: unknown) => err instanceof MealImageError && err.code === 'encoder_unavailable');
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('guards PulseApiClient blob: URL cache against in-flight revocation, failed deleteAll, and mounted LRU eviction', async () => {
    let seq = 0;
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:test/${++seq}`);
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    let resolveFetch!: (res: Response) => void;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () => new Promise<Response>((res) => { resolveFetch = res; }),
    );

    const client = new PulseApiClient('tok-1');
    const photoMeal: MealLogRecord = { ...SAMPLE_MEAL, hasPhoto: true, photoSha256: 'abc' };

    // Revoke while fetch is in flight -> must NOT leak a blob: URL into cache
    const pending = client.resolveMealPhotoUrl(photoMeal, 'full');
    client.revokeCachedMealPhotos();
    resolveFetch(new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), { status: 200 }));
    expect(await pending).toBeNull();
    expect(createSpy).not.toHaveBeenCalled();

    // Normal fetch -> retain -> failed deleteAllMeals must NOT revoke
    fetchSpy.mockResolvedValueOnce(new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), { status: 200 }));
    const url = await client.resolveMealPhotoUrl(photoMeal, 'full');
    expect(url).toBe('blob:test/1');
    client.retainMealPhotoUrl(url!);

    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'boom' }), { status: 500, headers: { 'Content-Type': 'application/json' } }));
    await expect(client.deleteAllMeals()).rejects.toThrow('boom');
    expect(revokeSpy).not.toHaveBeenCalled();

    // Delete single meal evicts entry but defers revoke across additional retains until all release
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await client.deleteMeal(photoMeal.id);
    expect(revokeSpy).not.toHaveBeenCalled();
    expect(client.retainMealPhotoUrl(url!)).toBe(true);
    client.releaseMealPhotoUrl(url!);
    expect(revokeSpy).not.toHaveBeenCalled();
    client.releaseMealPhotoUrl(url!);
    expect(revokeSpy).toHaveBeenCalledTimes(1);
    expect(revokeSpy).toHaveBeenCalledWith('blob:test/1');

    // Already-revoked URL cannot be re-retained
    expect(client.retainMealPhotoUrl(url!)).toBe(false);
    expect(client.isMealPhotoUrlAlive(url!)).toBe(false);

    // Atomic { retain: true } on concurrent in-flight join + cache hit defers revocation across eviction
    let resolveShared!: (res: Response) => void;
    fetchSpy.mockImplementationOnce(
      () => new Promise<Response>((res) => { resolveShared = res; }),
    );
    const p1 = client.resolveMealPhotoUrl(photoMeal, 'full', { retain: true });
    const p2 = client.resolveMealPhotoUrl(photoMeal, 'full', { retain: true });
    resolveShared(new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), { status: 200 }));
    const [u1, u2] = await Promise.all([p1, p2]);
    expect(u1).toBe('blob:test/2');
    expect(u2).toBe('blob:test/2');

    // Cache hit with { retain: true } adds a 3rd retainer synchronously
    const u3 = await client.resolveMealPhotoUrl(photoMeal, 'full', { retain: true });
    expect(u3).toBe('blob:test/2');

    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await client.deleteMeal(photoMeal.id);
    client.releaseMealPhotoUrl(u1!);
    client.releaseMealPhotoUrl(u2!);
    expect(revokeSpy).toHaveBeenCalledTimes(1);
    client.releaseMealPhotoUrl(u3!);
    expect(revokeSpy).toHaveBeenCalledTimes(2);
    expect(revokeSpy).toHaveBeenLastCalledWith('blob:test/2');

    // Evicting mid-flight (even if res.blob() rejects with TypeError) returns null and clears waiters
    let rejectBlob!: (err: unknown) => void;
    fetchSpy.mockResolvedValueOnce({
      ok: true,
      status: 200,
      blob: () => new Promise<Blob>((_res, rej) => { rejectBlob = rej; }),
    } as unknown as Response);
    const evictedPending = client.resolveMealPhotoUrl(photoMeal, 'full', { retain: true });
    await Promise.resolve();
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await client.deleteMeal(photoMeal.id);
    rejectBlob(new TypeError('stream aborted'));
    expect(await evictedPending).toBeNull();
    expect(createSpy).toHaveBeenCalledTimes(2);
  });

  it('resets demo meals on enterSamplePreview and ignores concurrent double-entry', async () => {
    registerLocalApiAdapter({
      mode: 'mobile',
      platform: 'android',
      ping: async () => ({
        ok: true,
        service: 'miband-pulse',
        authRequired: false,
        hasPasswordAuth: false,
        authenticated: true,
        multiUser: false,
        userCount: 1,
        user: null,
      }),
      request: async () => ({}) as never,
    });

    const [a, b] = await Promise.all([enterSamplePreview(), enterSamplePreview()]);
    expect(Number(a) + Number(b)).toBe(1);

    await demoApiRequest('/api/meals', { method: 'DELETE', body: JSON.stringify({ confirm: true }) });
    const afterClear = await demoApiRequest<MealsHistoryResponse>('/api/meals?limit=10');
    expect(afterClear.meals).toHaveLength(0);

    expect(exitSamplePreview()).toBe(true);
    expect(await enterSamplePreview()).toBe(true);
    const reseeded = await demoApiRequest<MealsHistoryResponse>('/api/meals?limit=10');
    expect(reseeded.meals.length).toBeGreaterThanOrEqual(5);
  });
});
