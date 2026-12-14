import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StressTrendChart } from '../components/charts/StressTrendChart';
import { DailyBurnCard } from '../components/today/DailyBurnCard';
import { RecoveryBreakdownCard } from '../components/today/RecoveryBreakdownCard';
import { trackSyncFailure } from '../lib/analytics';
import { demoApiRequest } from '../lib/demoData';
import { DEMO_TRAVEL_DAYS_AGO, getDemoTravelDate } from '../lib/demoMode';
import { copy, LocaleContext } from '../lib/i18n';
import type { DailyOverview, TrendPoint } from '../lib/types';

describe('ToT audit regressions — Web charts, Demo TZ, LocaleContext & analytics dedupe', () => {
  const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;

  afterEach(() => {
    vi.restoreAllMocks();
    if (prevStorage === undefined) {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    } else {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevStorage });
    }
  });

  it('P1-10: StressTrendChart filters non-finite NaN values and renders zero NaN SVG attributes', () => {
    const points: TrendPoint[] = [
      {
        date: '2026-12-13',
        recoveryScore: 78,
        recoveryZone: 'green',
        strainPct: 45,
        strainIndex: 9.4,
        rawTrimp: 70,
        aerobicMin: 25,
        sleepScore: 84,
        sleepDurationMin: 440,
        hrvMs: 62,
        restingHrBpm: 52,
        spo2Avg: 98,
        steps: 8000,
        activeCalories: 500,
        stressAvg: Number.NaN,
        highStressMin: Number.NaN,
      },
      {
        date: '2026-12-14',
        recoveryScore: 81,
        recoveryZone: 'green',
        strainPct: 50,
        strainIndex: 10.5,
        rawTrimp: 82,
        aerobicMin: 30,
        sleepScore: 86,
        sleepDurationMin: 450,
        hrvMs: 65,
        restingHrBpm: 51,
        spo2Avg: 98,
        steps: 9000,
        activeCalories: 560,
        stressAvg: 42,
        highStressMin: 95,
      },
    ];

    const html = renderToString(
      createElement(StressTrendChart, {
        points,
        avgStress: Number.NaN,
        avgLabel: 'Avg',
        highTimeLabel: 'High',
      }),
    );

    expect(html).not.toContain('NaN');
    expect(html).toContain('<rect');
  });

  it('P1-11: LocaleContext updates memoized card copy even when lang prop stays identical', () => {
    const sampleDay = {
      activeCalories: 520,
      bmrCalories: 1680,
      totalCalories: 2200,
      caloriesSource: 'heart_rate',
    } as DailyOverview;

    const customDict = {
      ...copy.en,
      dailyBurnTitle: 'Custom Lazy Locale Burn Title',
    };

    const html = renderToString(
      createElement(
        LocaleContext.Provider,
        { value: customDict },
        createElement(DailyBurnCard, {
          lang: 'en',
          data: sampleDay,
          onGoSettings: () => {},
        }),
      ),
    );
    expect(html).toContain('Custom Lazy Locale Burn Title');
  });

  it('P1-9: demoData anchors Today workouts to local UTC offset and triggers travelAlert on DEMO_TRAVEL_DAYS_AGO', async () => {
    const today = await demoApiRequest<DailyOverview>('/api/dashboard/today');
    expect(today.workouts.length).toBeGreaterThan(0);

    const [y, m, d] = today.date.split('-').map(Number);
    const expectedLocalOffset = -new Date(y, m - 1, d, 12, 0, 0).getTimezoneOffset();
    expect(today.workouts[0].tzOffsetMin).toBe(expectedLocalOffset);

    const travelDate = getDemoTravelDate(today.date);
    expect(travelDate).toBeTruthy();
    expect(DEMO_TRAVEL_DAYS_AGO).toBeGreaterThan(0);
    const travelDay = await demoApiRequest<DailyOverview>(`/api/dashboard/day/${travelDate}`);
    expect(travelDay.travelStatus?.active).toBe(true);

    // Conv-P1: pre-trip nights must align with their stamped tzOffsetMin so Today's Sleep Regularity
    // stays realistic (not ±185m red) and Today is never stuck in Jet Lag Protection.
    expect(today.travelStatus?.active ?? false).toBe(false);
    expect(today.sleep.regularity?.bedtimeStdMin ?? 999).toBeLessThan(45);
  });

  it('Conv-P1: RecoveryBreakdownCard omits unestablished HRV placeholder weight during asymmetric warm-up', () => {
    const sampleDay = {
      hrvMs: 68,
      restingHrBpm: 52,
      spo2Avg: 98,
      sleep: {
        durationMin: 450,
        sleepNeedMin: 450,
        restorativePct: 44,
      },
      recovery: {
        score: 85,
        zone: 'green',
        calibrating: true,
        hrvComponent: 70,
        rhrComponent: 80,
        sleepComponent: 90,
        hrvBaseline: { mean: 68, std: 4, count: 2 },
        rhrBaseline: { mean: 53, std: 2, count: 14 },
        hrvDeltaPct: 0,
        rhrDeltaBpm: -1,
        spo2Penalty: 0,
        notes: [],
      },
    } as unknown as DailyOverview;

    const html = renderToString(
      createElement(RecoveryBreakdownCard, {
        lang: 'en',
        data: sampleDay,
      }),
    );
    // RHR (0.30 / 0.55 = 55%) and Sleep (0.25 / 0.55 = 45%) are weighted; unestablished HRV (< 3d) is omitted.
    const cleanHtml = html.replace(/<!--.*?-->/g, '');
    expect(cleanHtml).toContain('55%');
    expect(cleanHtml).toContain('45%');
    expect(cleanHtml).not.toContain('30%');
    expect(cleanHtml).not.toContain('25%');
  });

  it('P2: trackSyncFailure atomically deduplicates concurrent callers for the same error code', async () => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    });

    let fetchCount = 0;
    const delayedFetch = (async () => {
      fetchCount += 1;
      await new Promise((r) => setTimeout(r, 15));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const status = {
      lastSyncAt: null,
      lastSyncStatus: 'error' as const,
      lastSyncError: 'HTTP 429 rate limited',
      lastCounts: null,
    };

    const [first, second] = await Promise.all([
      trackSyncFailure(status, 'sg', {
        force: true,
        nowMs: Date.parse('2026-12-14T10:00:00Z'),
        versionOverride: '0.2.6',
        fetchImpl: delayedFetch,
      }),
      trackSyncFailure(status, 'sg', {
        force: true,
        nowMs: Date.parse('2026-12-14T10:00:00Z'),
        versionOverride: '0.2.6',
        fetchImpl: delayedFetch,
      }),
    ]);

    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(fetchCount).toBe(1);
  });
});
