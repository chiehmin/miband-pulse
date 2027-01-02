import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MarkdownText } from '../components/ai/MarkdownText';
import { AiSettingsCard } from '../components/settings/AiSettingsCard';
import {
  cancelAiChatMessage,
  claimAiStateVersion,
  clearAiChatHistory,
  commitAiStateVersion,
  getAiChatStoreSnapshot,
  loadAiChatHistory,
  sendAiChatMessage,
} from '../lib/ai/chatController';
import { shouldCommitSwipeDismiss } from '../hooks/useSwipeToDismiss';
import { formatAiError } from '../lib/ai/errors';
import { filterAiModels } from '../lib/ai/models';
import { buildHealthSnapshot } from '../lib/ai/snapshot';
import { copy } from '../lib/i18n';
import { ApiAiError, PulseApiClient } from '../lib/api';
import { demoApiRequest } from '../lib/demoData';
import { isExternalAccountLinksEnabled, setDistributionConfigOverrideForTests } from '../lib/distribution';
import type { AiStateResponse, DailyOverview, TrendsResponse, WorkoutSummary } from '../lib/types';

function makeWorkout(idx: number, date: string, startTime: number): WorkoutSummary {
  return {
    startTime,
    endTime: startTime + 1800,
    date,
    sportKey: `run_${idx}<script>`,
    category: 'running',
    sportType: 1,
    durationSec: 1800,
    distanceM: 5000,
    calories: 320,
    avgHr: 148,
    maxHr: 168,
    minHr: 110,
    avgPaceSecPerKm: 360,
    maxSpeedKmh: 12,
    steps: 5200,
    avgCadence: 172,
    zonesSec: { warmup: 100, fatBurn: 400, aerobic: 1000, anaerobic: 300, extreme: 0 },
    tzOffsetMin: 480,
    weatherCityId: 'SECRET_CITY_123',
    spo2Avg: null,
    spo2Min: null,
    spo2Max: null,
    vo2MaxEstimate: 48.2,
  };
}

describe('web BYOK AI helpers, MarkdownText, and Demo gating', () => {
  it('returns null snapshot for disconnected zeroed dashboard payloads and preserves latest 24 workouts without PII', () => {
    const emptyDay = {
      date: '2027-01-02',
      miConnected: false,
      steps: 0,
      activeCalories: 0,
      caloriesSource: 'none',
      bmrCalories: null,
      totalCalories: null,
      stepGoal: 10000,
      hrvMs: null,
      hrvRange: null,
      restingHrBpm: null,
      spo2Avg: null,
      sleepStages: [],
      sleepWindow: null,
      heartRateSeries: [],
      stressSeries: [],
      workouts: [],
      hasRecentWorkouts: false,
      recentWorkouts7d: 0,
      hasRecentHrv: false,
      recovery: {
        score: null,
        zone: 'pending',
        calibrating: true,
        hrvComponent: null,
        rhrComponent: null,
        sleepComponent: null,
        hrvBaseline: null,
        rhrBaseline: null,
        hrvDeltaPct: null,
        rhrDeltaBpm: null,
        spo2Penalty: 0,
        notes: [],
      },
      healthMonitor: { status: 'normal', flaggedCount: 0, signals: [], reasonCodes: [], recommendRest: false },
      travelStatus: {
        active: false,
        originOffsetMin: null,
        currentOffsetMin: null,
        circadianShiftHours: null,
        direction: null,
        transitionDate: null,
        daysSinceArrival: null,
        estimatedAdaptationDays: null,
        remainingAdaptationDays: null,
      },
      strain: {
        strainPct: 0,
        strainIndex: 0,
        rawTrimp: 0,
        maxHrUsed: 190,
        restingHrUsed: 55,
        peakBpm: null,
        avgBpm: null,
        sampleCount: 0,
        zones: { warmup: 0, fatBurn: 0, aerobic: 0, anaerobic: 0, extreme: 0 },
      },
      sleep: {
        score: null,
        hasOvernight: false,
        durationMin: 0,
        baseSleepNeedMin: 480,
        sleepNeedMin: 480,
        efficiency: 0,
        deepMin: 0,
        lightMin: 0,
        remMin: 0,
        awakeMin: 0,
        restorativePct: 0,
        debtMin: 0,
      },
      stress: {
        avg: null,
        max: null,
        min: null,
        latest: null,
        level: null,
        sampleCount: 0,
        highStressMin: 0,
        relaxedMin: 0,
        zonesPct: { relaxed: 0, normal: 0, moderate: 0, high: 0 },
        zonesMin: { relaxed: 0, normal: 0, moderate: 0, high: 0 },
        balanceScore: null,
        balanceStatus: null,
      },
      targetStrain: {
        minPct: 0,
        maxPct: 0,
        minIndex: 0,
        maxIndex: 0,
        currentPct: 0,
        progressStatus: 'below',
        loadAdjustment: 'none',
        adviceCode: 'normal',
      },
      trainingLoad: {
        acuteTrimp7d: 0,
        chronicTrimp28d: 0,
        acwr: null,
        status: 'calibrating',
        activeSpanDays: 0,
        wornDays: 0,
        calibrating: true,
        weeklyTrimpTotal: 0,
        weeklyAerobicMin: 0,
        weeklyAerobicGoalMin: 150,
      },
      cardioFitness: {
        vo2Max: null,
        rating: null,
        fitnessAge: null,
        actualAge: 34,
        ageDelta: null,
        method: 'none',
        calibratedRunsCount: 0,
        maxHrUsed: 190,
        restingHrUsed: null,
        normRange: { poor: 30, fair: 35, good: 40, excellent: 45, superior: 50 },
      },
    } as unknown as DailyOverview;

    expect(buildHealthSnapshot(emptyDay, null, 'en')).toBeNull();
    // NaN values and out-of-window workouts alone must still return null
    expect(buildHealthSnapshot({ ...emptyDay, hrvMs: Number.NaN }, null, 'en')).toBeNull();
    const outOfWindowTrends = {
      days: 60,
      hrvBaselineMean: null,
      hrvBaselineStd: null,
      rhrBaselineMean: null,
      rhrBaselineStd: null,
      trainingLoad: emptyDay.trainingLoad,
      cardioFitness: emptyDay.cardioFitness,
      avgActiveCalories: null,
      bmrCalories: null,
      avgStress: null,
      stressHrvCorrelation: null,
      periodComparison: { targetDate: '2027-01-02', isTargetToday: true, days7d: 0, days30d: 0, rows: [], excludedMetrics: [] },
      workouts: [makeWorkout(1, '2026-10-01', 1_759_300_000)],
      points: [
        {
          date: '2027-01-02',
          recoveryScore: null,
          recoveryZone: 'pending' as const,
          strainPct: 0,
          strainIndex: 0,
          rawTrimp: 0,
          aerobicMin: 0,
          sleepScore: null,
          sleepDurationMin: 0,
          hrvMs: Number.NaN,
          restingHrBpm: null,
          spo2Avg: null,
          stressAvg: null,
          highStressMin: 0,
          steps: 0,
          activeCalories: 0,
        },
      ],
    } as unknown as TrendsResponse;
    expect(buildHealthSnapshot(emptyDay, outOfWindowTrends, 'en')).toBeNull();

    const activeDay: DailyOverview = {
      ...emptyDay,
      miConnected: true,
      steps: 8500,
      cardioFitness: { ...emptyDay.cardioFitness, vo2Max: 47.5, fitnessAge: 28, ageDelta: -6 },
    };
    const points = Array.from({ length: 45 }, (_, i) => ({
      date: new Date(Date.UTC(2026, 9, 18 + i)).toISOString().slice(0, 10),
      recoveryScore: 70,
      recoveryZone: 'green' as const,
      strainPct: 50,
      strainIndex: 10,
      rawTrimp: 80,
      aerobicMin: 30,
      sleepScore: 80,
      sleepDurationMin: 440,
      hrvMs: 62,
      restingHrBpm: 54,
      spo2Avg: 98,
      stressAvg: 30,
      highStressMin: 10,
      steps: 8000,
      activeCalories: 400,
    }));
    const validDate = points[points.length - 1].date;
    // 30 workouts descending (matching trends.workouts contract)
    const workouts = Array.from({ length: 30 }, (_, i) =>
      makeWorkout(30 - i, validDate, 1_790_000_000 - i * 3600),
    );
    const trends = {
      days: 45,
      hrvBaselineMean: 60,
      hrvBaselineStd: 5,
      rhrBaselineMean: 55,
      rhrBaselineStd: 2,
      trainingLoad: activeDay.trainingLoad,
      cardioFitness: activeDay.cardioFitness,
      avgActiveCalories: 410,
      bmrCalories: 1600,
      avgStress: 31,
      stressHrvCorrelation: null,
      periodComparison: { targetDate: validDate, isTargetToday: true, days7d: 7, days30d: 30, rows: [], excludedMetrics: [] },
      workouts,
      points,
    } as unknown as TrendsResponse;

    const snap = buildHealthSnapshot(activeDay, trends, 'zh-TW', { isToday: false })!;
    const json = JSON.stringify(snap);
    expect(snap.isToday).toBe(false);
    expect(json).not.toContain('SECRET_CITY_123');
    expect(json).not.toContain('actualAge');
    expect(json).not.toContain('fitnessAge');
    expect(json).toContain('"ageDeltaYears":-6');
    expect(json).not.toContain('miConnected');
    expect(json).not.toContain('heartRateSeries');
    expect(json).not.toContain('<script>');
    const snapTrends = snap.trends as {
      pointsDays: number;
      fullRangeDays: number;
      windowSummary: {
        days: number;
        recovery: Record<string, number> | null;
        strainPct: Record<string, number> | null;
        sleepScore: Record<string, number> | null;
        sleepMin: Record<string, number> | null;
        hrvMs: Record<string, number> | null;
        rhr: Record<string, number> | null;
        spo2: Record<string, number> | null;
        stressAvg: Record<string, number> | null;
        steps: Record<string, number> | null;
        activeCal: Record<string, number> | null;
        workouts: {
          totalCount: number;
          shownCount: number;
          totalDurationMin: number;
          totalDistanceKm: number | null;
          totalCalories: number | null;
          bySport: Array<{ sport: string; count: number; durationMin: number; distanceKm: number | null }>;
          otherSportsCount?: number;
        };
      };
      recentWorkouts: Array<{ sport: string }>;
    };
    expect(snapTrends.pointsDays).toBe(30);
    expect(snapTrends.fullRangeDays).toBe(45);
    expect(snapTrends.recentWorkouts).toHaveLength(24);
    expect(snapTrends.recentWorkouts[0].sport).toBe('run_30 script');
    expect(snapTrends.windowSummary.days).toBe(30);
    expect(snapTrends.windowSummary.sleepMin).toEqual({
      count: 30,
      avg: 440,
      min: 440,
      max: 440,
      recent7dAvg: 440,
    });
    expect(snapTrends.windowSummary.hrvMs).toEqual({
      count: 30,
      avg: 62,
      min: 62,
      max: 62,
      recent7dAvg: 62,
    });
    expect(snapTrends.windowSummary.spo2).toEqual({ count: 30, avg: 98, min: 98, max: 98 });
    expect(snapTrends.windowSummary.stressAvg).toEqual({ count: 30, avg: 30, min: 30, max: 30 });
    expect(snapTrends.windowSummary.steps).toEqual({ count: 30, avg: 8000, recent7dAvg: 8000 });
    expect(snapTrends.windowSummary.activeCal).toEqual({ count: 30, avg: 400, recent7dAvg: 400 });
    expect(snapTrends.windowSummary.workouts.totalCount).toBe(30);
    expect(snapTrends.windowSummary.workouts.shownCount).toBe(24);
    expect(snapTrends.windowSummary.workouts.totalDurationMin).toBe(900);
    expect(snapTrends.windowSummary.workouts.totalDistanceKm).toBe(150);
    expect(snapTrends.windowSummary.workouts.totalCalories).toBe(9600);
    expect(snapTrends.windowSummary.workouts.bySport).toHaveLength(8);
    expect(snapTrends.windowSummary.workouts.otherSportsCount).toBe(22);

    // Excludes zero/nap-only sleep (<180 min), no-HR strainPct (0 with rawTrimp 0), invalid/out-of-range vitals, and -0
    const sparsePoints = points.slice(-10).map((pt, i) => ({
      ...pt,
      sleepDurationMin: i === 0 ? 0 : i === 1 ? 45 : i === 2 ? 400 : 480,
      hrvMs: i === 0 ? 0 : i === 1 ? 4 : i === 2 ? 50 : 70,
      restingHrBpm: i === 0 ? -5 : i === 1 ? 200 : 54,
      spo2Avg: i === 0 ? 0 : 98,
      stressAvg: i === 0 ? 0 : 30,
      recoveryScore: i === 0 ? -1 : i === 1 ? Number.NaN : 70,
      strainPct: i === 0 ? 0 : i === 1 ? -0 : i === 2 ? -5 : 60,
      rawTrimp: i === 0 ? 0 : i === 1 ? 5 : i === 2 ? 50 : 50,
    }));
    const sparseSnap = buildHealthSnapshot(
      {
        ...activeDay,
        recovery: { ...activeDay.recovery, hrvDeltaPct: -0.04 },
      },
      { ...trends, points: sparsePoints, workouts: [] } as unknown as TrendsResponse,
      'zh-TW',
    )!;
    const sparseWs = (sparseSnap.trends as typeof snapTrends).windowSummary;
    expect(sparseWs.sleepMin).toEqual({ count: 8, avg: 470, min: 400, max: 480, recent7dAvg: 480 });
    expect(sparseWs.hrvMs).toEqual({ count: 8, avg: 67.5, min: 50, max: 70, recent7dAvg: 70 });
    expect(sparseWs.rhr?.count).toBe(8);
    expect(sparseWs.spo2?.count).toBe(9);
    expect(sparseWs.stressAvg?.count).toBe(9);
    expect(sparseWs.recovery?.count).toBe(8);
    expect(sparseWs.strainPct?.count).toBe(8); // i=1 (-0% with rawTrimp=5 -> +0) + i=3..9 (60%); i=0 and i=2 (-5%) excluded
    expect(Object.is(sparseWs.strainPct?.min, 0)).toBe(true);
    expect(
      Object.is((sparseSnap.day as { recovery: { hrvDeltaPct: number } }).recovery.hrvDeltaPct, 0),
    ).toBe(true);
    expect(sparseWs.workouts).toEqual({
      totalCount: 0,
      shownCount: 0,
      totalDurationMin: 0,
      totalDistanceKm: null,
      totalCalories: null,
      bySport: [],
    });

    // <= 7 points omits recent7dAvg; > 7 points with empty trailing 7 days omits recent7dAvg but preserves avg; all-null returns null
    const sevenSnap = buildHealthSnapshot(
      activeDay,
      { ...trends, points: points.slice(-7).map((p) => ({ ...p, hrvMs: null })), workouts: [] } as unknown as TrendsResponse,
      'en',
    )!;
    const sevenWs = (sevenSnap.trends as typeof snapTrends).windowSummary;
    expect(sevenWs.sleepMin).not.toHaveProperty('recent7dAvg');
    expect(sevenWs.hrvMs).toBeNull();

    const staleTrailPoints = points.slice(-10).map((p, i) => ({
      ...p,
      hrvMs: i < 2 ? 60 : null,
    }));
    const staleTrailSnap = buildHealthSnapshot(
      activeDay,
      { ...trends, points: staleTrailPoints, workouts: [] } as unknown as TrendsResponse,
      'en',
    )!;
    expect((staleTrailSnap.trends as typeof snapTrends).windowSummary.hrvMs).toEqual({
      count: 2,
      avg: 60,
      min: 60,
      max: 60,
    });

    // bySport grouping, deterministic ASCII tie-break, label fallback, and invalid/mixed workout fields
    const mixedWorkouts: WorkoutSummary[] = [
      { ...makeWorkout(1, validDate, 1_790_000_000), sportKey: 'walk', durationSec: 600, distanceM: null, calories: null },
      { ...makeWorkout(2, validDate, 1_790_000_100), sportKey: 'walk', durationSec: 1200, distanceM: 1500, calories: 100 },
      { ...makeWorkout(3, validDate, 1_790_000_200), sportKey: 'dance', durationSec: 1800, distanceM: -50, calories: Number.NaN },
      { ...makeWorkout(4, validDate, 1_790_000_300), sportKey: 'chair_yoga', durationSec: 1800, distanceM: Number.POSITIVE_INFINITY, calories: 80 },
      { ...makeWorkout(5, validDate, 1_790_000_400), sportKey: '!!!', category: 'cycling', durationSec: -10, distanceM: null, calories: null },
      { ...makeWorkout(6, validDate, 1_790_000_500), sportKey: '   ', category: '@@@', durationSec: Number.NaN, distanceM: null, calories: null },
    ];
    const mixedSnap = buildHealthSnapshot(
      activeDay,
      { ...trends, points: points.slice(-7), workouts: mixedWorkouts } as unknown as TrendsResponse,
      'en',
    )!;
    expect((mixedSnap.trends as typeof snapTrends).windowSummary.workouts).toEqual({
      totalCount: 6,
      shownCount: 6,
      totalDurationMin: 90,
      totalDistanceKm: 1.5,
      totalCalories: 180,
      bySport: [
        { sport: 'walk', count: 2, durationMin: 30, distanceKm: 1.5 },
        { sport: 'chair_yoga', count: 1, durationMin: 30, distanceKm: null },
        { sport: 'dance', count: 1, durationMin: 30, distanceKm: null },
        { sport: 'cycling', count: 1, durationMin: 0, distanceKm: null },
        { sport: 'other', count: 1, durationMin: 0, distanceKm: null },
      ],
    });

    // Worst-case snapshot JSON stays well below AI_MAX_SNAPSHOT_CHARS (32,000)
    const longDay: DailyOverview = {
      ...activeDay,
      hrvRange: { min: 42.3, max: 88.7 },
      stress: { ...activeDay.stress, sampleCount: 40, avg: 34.5, max: 78, highStressMin: 15, relaxedMin: 200, balanceScore: 82 },
      healthMonitor: { status: 'flagged', flaggedCount: 3, reasonCodes: ['hrv_low', 'rhr_high', 'spo2_low'], recommendRest: true },
      travelStatus: { active: true, circadianShiftHours: 8, direction: 'eastbound', daysSinceArrival: 2, remainingAdaptationDays: 4 },
    } as unknown as DailyOverview;
    const longWorkouts = Array.from({ length: 30 }, (_, i) => ({
      ...makeWorkout(i, validDate, 1_790_000_000 - i * 100),
      sportKey: `${String(i).padStart(2, '0')}_${'a'.repeat(80)}`,
      category: `cat_${'b'.repeat(80)}`,
      elevationGainM: 120,
      heatStressLevel: 'moderate',
      vo2MaxEstimate: 48.2,
    })) as unknown as WorkoutSummary[];
    const worstSnap = buildHealthSnapshot(
      longDay,
      {
        ...trends,
        hrvStatus: { status: 'balanced', rolling7dGeoMean: 62.1, baselineGeoMean: 60.4, deltaPct: 2.8 },
        stressHrvCorrelation: { pairedDays: 28, hrvDiffPct: -6.5 },
        workouts: longWorkouts,
      } as unknown as TrendsResponse,
      'zh-TW',
    )!;
    expect(JSON.stringify(worstSnap).length).toBeLessThan(32_000);
  });

  it('renders MarkdownText safely (https-only links, pipe-less tables, non-table | lines) in linear time', () => {
    const html = renderToStaticMarkup(
      createElement(MarkdownText, {
        text: [
          '### Summary',
          '| standalone pipe line',
          'Metric | Value',
          '--- | ---',
          '**HRV** | `64 ms`',
          'x \\| y | z',
          'Safe [link](https://cmwang.dev) and [auth](https://u:p@example.com) and bad [xss](javascript:alert(1)) and [http](http://example.com)',
          '<img src=x onerror=alert(1)>',
        ].join('\n'),
      }),
    );
    expect(html).toMatch(/<h4[^>]*>Summary<\/h4>/);
    expect(html).toContain('| standalone pipe line');
    expect(html).toContain('<th scope="col"');
    expect(html).toContain('x | y');
    expect(html).toContain('>z<');
    expect(html).toContain('href="https://cmwang.dev/"');
    expect(html).not.toContain('href="https://u:p@');
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('href="http://');
    expect(html.match(/<a\s/g) ?? []).toHaveLength(1);
    expect(html).not.toContain('<img ');

    const nestedLinkHtml = renderToStaticMarkup(
      createElement(MarkdownText, {
        text: '[a](https://bad [ok](https://example.com)',
      }),
    );
    expect(nestedLinkHtml).toContain('href="https://example.com/"');
    expect(nestedLinkHtml).toContain('>ok</a>');

    const cjkTail = Array.from({ length: 800 * 12 }, (_, k) =>
      String.fromCharCode(0x4e00 + (k % 10000)),
    ).join('');
    const urlSpy = vi.spyOn(globalThis, 'URL');
    const start = performance.now();
    try {
      renderToStaticMarkup(
        createElement(MarkdownText, {
          text: '['.repeat(10000) + '](' + 'a'.repeat(9998),
        }),
      );
      renderToStaticMarkup(
        createElement(MarkdownText, {
          text: '['.repeat(19990) + '](x)',
        }),
      );
      renderToStaticMarkup(
        createElement(MarkdownText, {
          text: '['.repeat(5000) + '](https://' + 'é'.repeat(10000) + ' b)',
        }),
      );
      renderToStaticMarkup(
        createElement(MarkdownText, {
          text: '[a](https://'.repeat(800) + cjkTail + ' b)',
        }),
      );
      expect(urlSpy.mock.calls.length).toBeLessThanOrEqual(4);
    } finally {
      urlSpy.mockRestore();
    }
    expect(performance.now() - start).toBeLessThan(500);
  });

  it('disables AI endpoints in demoApiRequest and renders AiSettingsCard collapsed by default', async () => {
    const state = await demoApiRequest<AiStateResponse>('/api/ai/state');
    expect(state).toMatchObject({ enabled: false, supported: false, profiles: [] });
    await expect(
      demoApiRequest('/api/ai/chat', { method: 'POST', body: '{}' }),
    ).rejects.toThrow(/unavailable/i);

    const html = renderToStaticMarkup(
      createElement(AiSettingsCard, {
        lang: 'zh-TW',
        api: new PulseApiClient(''),
        aiState: {
          enabled: false,
          activeProfileId: null,
          profiles: [],
          supported: true,
          localNetworkAllowed: false,
          localHttpSupported: false,
        },
        onAiStateChanged: () => {},
      }),
    );
    expect(html).toContain('AI 助手（選用）');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('ai-api-key-input');

    // Expanded card uses a single model field and omits the removed split-vision UI
    const expandedHtml = renderToStaticMarkup(
      createElement(AiSettingsCard, {
        lang: 'zh-TW',
        api: new PulseApiClient(''),
        defaultExpanded: true,
        aiState: {
          enabled: false,
          activeProfileId: null,
          profiles: [],
          supported: true,
          localNetworkAllowed: false,
          localHttpSupported: false,
        },
        onAiStateChanged: () => {},
      }),
    );
    expect(expandedHtml).toContain('aria-expanded="true"');
    expect(expandedHtml).toContain('ai-chat-model-input');
    expect(expandedHtml).toContain('ai-reasoning-effort-select');
    expect(expandedHtml).toContain('思考程度');
    for (const val of ['auto', 'none', 'low', 'medium', 'high']) {
      expect(expandedHtml).toContain(`value="${val}"`);
    }

    // Per-API AI state version tracking rejects stale out-of-order commits
    const verApi = new PulseApiClient('');
    const s1 = claimAiStateVersion(verApi);
    const s2 = claimAiStateVersion(verApi);
    expect(commitAiStateVersion(verApi, s2)).toBe(true);
    expect(commitAiStateVersion(verApi, s1)).toBe(false);
    const s3 = claimAiStateVersion(verApi);
    expect(commitAiStateVersion(verApi)).toBe(true); // unconditional commit (e.g. Settings PUT)
    expect(commitAiStateVersion(verApi, s3)).toBe(false);
    expect(expandedHtml).not.toContain('飲食照片辨識');
    expect(expandedHtml).not.toContain('視覺模型');

    // filterAiModels matches multi-token queries case-insensitively while preserving order
    expect(
      filterAiModels(['google/gemini-2.5-flash', 'z-ai/glm-5.3:free', 'openai/gpt-4o'], '  FREE  glm '),
    ).toEqual(['z-ai/glm-5.3:free']);
    expect(filterAiModels(['b', 'a'], '   ')).toEqual(['b', 'a']);

    // formatAiError bad_request sanitizes control/bidi chars, skips bare code/duplicate, truncates by code points
    const badReqMsg = formatAiError(
      new ApiAiError('bad_request', 'model \u0000does\u202E not\n support image input', 400),
      copy['zh-TW'],
    );
    expect(badReqMsg).toContain('model does not support image input');
    expect(badReqMsg).not.toContain('\u202E');
    expect(formatAiError(new ApiAiError('bad_request', 'bad_request', 400), copy['zh-TW'])).toBe(
      copy['zh-TW'].aiErrBadRequest,
    );
    expect(
      formatAiError(new ApiAiError('bad_request', copy['zh-TW'].aiErrBadRequest, 400), copy['zh-TW']),
    ).toBe(copy['zh-TW'].aiErrBadRequest);
    const longEmoji = '🔥'.repeat(200);
    const truncMsg = formatAiError(new ApiAiError('bad_request', longEmoji, 400), copy.en);
    expect(truncMsg).toContain('…');
    expect(() => encodeURIComponent(truncMsg)).not.toThrow();

    // shouldCommitSwipeDismiss threshold & flick velocity checks
    expect(shouldCommitSwipeDismiss(0, 1, 600)).toBe(false);
    expect(shouldCommitSwipeDismiss(30, 0.2, 600)).toBe(false);
    expect(shouldCommitSwipeDismiss(120, 0, 800)).toBe(true);
    expect(shouldCommitSwipeDismiss(50, 0.6, 800)).toBe(true);
    expect(shouldCommitSwipeDismiss(40, 1.0, 800)).toBe(false);

    // External API-key links fail closed on store & unrecognized distribution channels
    setDistributionConfigOverrideForTests({ channel: 'playstore' });
    expect(isExternalAccountLinksEnabled()).toBe(false);
    setDistributionConfigOverrideForTests({ channel: 'play-store' });
    expect(isExternalAccountLinksEnabled()).toBe(false);
    setDistributionConfigOverrideForTests({ channel: 'web' });
    expect(isExternalAccountLinksEnabled()).toBe(true);
    setDistributionConfigOverrideForTests(null);
  });

  it('handles chatController load-vs-send merge, cancel draft restore, clear race, and non-logout on upstream 401', async () => {
    const api = new PulseApiClient('');
    let resolveHistory!: (v: { messages: Array<{ id: string; role: 'user' | 'assistant'; content: string; profileId: null; model: null; createdAt: number }> }) => void;
    api.getAiChat = () => new Promise((r) => { resolveHistory = r; });
    api.sendAiChat = async (input) => ({
      ok: true,
      userMessage: { id: 'u2', role: 'user', content: input.question, profileId: null, model: null, createdAt: 3 },
      assistantMessage: { id: 'a2', role: 'assistant', content: 'A2', profileId: null, model: null, createdAt: 4 },
      finishReason: 'stop',
    });
    api.clearAiChat = async () => ({ ok: true, deleted: 4 });

    const loadP = loadAiChatHistory(api);
    await sendAiChatMessage(api, { question: 'Q2', lang: 'en', snapshot: {} });
    expect(getAiChatStoreSnapshot(api).historyLoaded).toBe(false);
    resolveHistory({
      messages: [
        { id: 'u1', role: 'user', content: 'Q1', profileId: null, model: null, createdAt: 1 },
        { id: 'a1', role: 'assistant', content: 'A1', profileId: null, model: null, createdAt: 2 },
      ],
    });
    await loadP;
    expect(getAiChatStoreSnapshot(api).messages.map((m) => m.id)).toEqual(['u1', 'a1', 'u2', 'a2']);

    // Cancel restores draft without calling onUnauthorized
    api.sendAiChat = (_input, signal) =>
      new Promise((_res, rej) => {
        signal?.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')));
      });
    const sendP = sendAiChatMessage(api, { question: 'Cancel me', lang: 'en', snapshot: {} });
    cancelAiChatMessage(api);
    await sendP;
    expect(getAiChatStoreSnapshot(api).draft).toBe('Cancel me');

    // Upstream ApiAiError('unauthorized') must NOT trigger onUnauthorized session logout
    let loggedOut = false;
    api.sendAiChat = async () => {
      throw new ApiAiError('unauthorized', 'Bad key', 401);
    };
    await sendAiChatMessage(
      api,
      { question: 'Retry', lang: 'en', snapshot: {} },
      () => { loggedOut = true; },
    );
    expect(loggedOut).toBe(false);
    expect(getAiChatStoreSnapshot(api).error).toBeInstanceOf(ApiAiError);

    await clearAiChatHistory(api);
    expect(getAiChatStoreSnapshot(api).messages).toHaveLength(0);

    // loadAiChatHistory clears a previous load error on retry start and success
    const retryApi = new PulseApiClient('');
    retryApi.getAiChat = async () => {
      throw new Error('temporary failure');
    };
    await loadAiChatHistory(retryApi);
    expect(getAiChatStoreSnapshot(retryApi).error).toBeInstanceOf(Error);
    expect(getAiChatStoreSnapshot(retryApi).historyLoaded).toBe(false);

    let resolveRetry!: (v: { messages: [] }) => void;
    retryApi.getAiChat = () => new Promise((r) => { resolveRetry = r; });
    const retryP = loadAiChatHistory(retryApi);
    expect(getAiChatStoreSnapshot(retryApi).loadingHistory).toBe(true);
    expect(getAiChatStoreSnapshot(retryApi).error).toBeNull();
    resolveRetry({ messages: [] });
    await retryP;
    expect(getAiChatStoreSnapshot(retryApi).historyLoaded).toBe(true);
    expect(getAiChatStoreSnapshot(retryApi).error).toBeNull();

    // Resolving loadAiChatHistory must NOT erase an error produced by a concurrent send failure
    const raceApi = new PulseApiClient('');
    let resolveRaceHistory!: (v: { messages: [] }) => void;
    raceApi.getAiChat = () => new Promise((r) => { resolveRaceHistory = r; });
    raceApi.sendAiChat = async () => {
      throw new ApiAiError('network', 'Upstream down');
    };
    const raceLoadP = loadAiChatHistory(raceApi);
    await sendAiChatMessage(raceApi, { question: 'Concurrent', lang: 'en', snapshot: {} });
    expect(getAiChatStoreSnapshot(raceApi).error).toBeInstanceOf(ApiAiError);
    resolveRaceHistory({ messages: [] });
    await raceLoadP;
    expect(getAiChatStoreSnapshot(raceApi).error).toBeInstanceOf(ApiAiError);
  });
});
