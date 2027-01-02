import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MarkdownText } from '../components/ai/MarkdownText';
import { AiSettingsCard } from '../components/settings/AiSettingsCard';
import {
  cancelAiChatMessage,
  clearAiChatHistory,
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
      date: `2026-11-${String((i % 30) + 1).padStart(2, '0')}`,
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
      recentWorkouts: Array<{ sport: string }>;
    };
    expect(snapTrends.pointsDays).toBe(30);
    expect(snapTrends.fullRangeDays).toBe(45);
    expect(snapTrends.recentWorkouts).toHaveLength(24);
    expect(snapTrends.recentWorkouts[0].sport).toBe('run_30 script');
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
