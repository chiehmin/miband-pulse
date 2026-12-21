import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../App';
import { ActivityView } from '../components/ActivityView';
import { CardioFitnessTrendChart } from '../components/charts/CardioFitnessTrendChart';
import { AnalyticsPreferencesCard } from '../components/settings/AnalyticsPreferencesCard';
import { SleepStagesCard } from '../components/today/SleepStagesCard';
import { TodayView } from '../components/TodayView';
import { TrendsView } from '../components/TrendsView';
import { PulseApiClient } from '../lib/api';
import { demoApiRequest } from '../lib/demoData';
import { formatClockHmWithOffset } from '../lib/format';
import { copy, formatMinutes, SUPPORTED_LANGUAGES } from '../lib/i18n';
import type { DailyOverview, TrendsResponse, UserProfileSettings } from '../lib/types';

describe('App render smoke check', () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;

  beforeEach(() => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    });
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        location: { search: '' },
        matchMedia: () => ({
          matches: false,
          addEventListener: () => {},
          removeEventListener: () => {},
        }),
      },
    });
  });

  afterEach(() => {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWindow });
    }
    if (prevStorage === undefined) {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    } else {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevStorage });
    }
  });

  it('renders App root without React hook or runtime initialization errors', () => {
    const html = renderToString(createElement(App));
    expect(html).toContain('MiBand Pulse');

    // Enforce React Rules of Hooks in App(): no top-level hook calls after the `if (booting)` early return.
    const appSource = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    const earlyReturnIdx = appSource.indexOf('if (booting)');
    expect(earlyReturnIdx).toBeGreaterThan(0);
    const tail = appSource.slice(earlyReturnIdx);
    expect(tail).not.toMatch(/\buse(State|Effect|Ref|Memo|Callback)\s*\(/);
  });

  it('keeps zh-TW and en i18n keys in parity and formats minutes without 60m rollover', () => {
    const zhKeys = Object.keys(copy['zh-TW']).sort();
    const enKeys = Object.keys(copy.en).sort();
    expect(zhKeys).toEqual(enKeys);

    expect(formatMinutes(419.6)).toBe('7h 0m');
    expect(formatMinutes(59.6)).toBe('1h 0m');
    expect(formatMinutes(0)).toBe('0m');
    expect(formatMinutes(458)).toBe('7h 38m');
  });

  it('renders TodayView (sleep depth, health monitor alert, daytime stress) and TrendsView (stress trend + HRV correlation) across all 3 locales', async () => {
    const today = await demoApiRequest<DailyOverview>('/api/dashboard/today');
    const alertDay: DailyOverview = {
      ...today,
      recovery: {
        ...today.recovery,
        notes: [...today.recovery.notes, 'jet_lag_protected'],
      },
      travelStatus: {
        active: true,
        originOffsetMin: 480,
        currentOffsetMin: -480,
        circadianShiftHours: 8,
        direction: 'eastward',
        transitionDate: today.date,
        daysSinceArrival: 1,
        estimatedAdaptationDays: 7,
        remainingAdaptationDays: 6,
      },
      healthMonitor: {
        status: 'alert',
        flaggedCount: 2,
        signals: [
          { key: 'rhr', severity: 'alert', value: 60, baselineMean: 52, zScore: 2.5, delta: 8 },
          { key: 'hrv', severity: 'alert', value: 44, baselineMean: 64, zScore: -2.0, delta: -31 },
        ],
        reasonCodes: ['rhr_hrv_strain'],
        recommendRest: true,
      },
    };
    const trends = await demoApiRequest<TrendsResponse>('/api/dashboard/trends?days=30');

    for (const { code: lang } of SUPPORTED_LANGUAGES) {
      const t = copy[lang];
      const todayHtml = renderToString(
        createElement(TodayView, {
          lang,
          data: alertDay,
          loading: false,
          syncing: false,
          selectedDate: alertDay.date,
          todayDate: alertDay.date,
          isToday: true,
          onShiftDate: () => {},
          onSelectDate: () => {},
          onGoToday: () => {},
          onSyncNow: () => {},
          onGoSettings: () => {},
        }),
      );
      expect(todayHtml).toContain(t.travelTitle);
      expect(todayHtml).toContain('UTC+8 → UTC-8');
      expect(todayHtml).toContain(t.jetLagRecoveryNote);
      expect(todayHtml).toContain(t.healthMonitorTitle);
      expect(todayHtml).toContain(t.healthStatusAlert);
      expect(todayHtml).toContain(t.sleepLatencyLabel);
      expect(todayHtml).toContain(t.sleepRegularityLabel);
      expect(todayHtml).toContain(t.breathRateLabel);
      expect(todayHtml).toContain(t.daytimeStressTitle);
      expect(todayHtml).toContain(t.workoutDetailsExpand);

      const trendsHtml = renderToString(
        createElement(TrendsView, {
          lang,
          trends,
          days: 30,
          onChangeDays: () => {},
        }),
      );
      expect(trendsHtml).toContain(t.comparisonTitle);
      expect(trendsHtml).toContain(t.stressTrendTitle);
      expect(trendsHtml).toContain(t.stressHrvCalloutTitle);

      const activityHtml = renderToString(
        createElement(ActivityView, {
          lang,
          trends,
          days: 30,
          onChangeDays: () => {},
        }),
      );
      expect(activityHtml.replaceAll('&amp;', '&')).toContain(t.activityTitle);
      expect(activityHtml).toContain(t.trainingLoadTitle);
      expect(activityHtml).toContain(t.cardioFitnessTitle);
      expect(activityHtml).toContain(t.cardioFitnessHillyExcludedHint.replace('{n}', '1'));
      expect(activityHtml).toContain(t.workoutDetailsExpand);
      expect(activityHtml).toContain(t.workoutFilterAll);
    }
  });

  it('runs real Core analytics in Demo mode and recalculates BMR live on profile edits', async () => {
    const before = await demoApiRequest<DailyOverview>('/api/dashboard/today');
    await demoApiRequest('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ weightKg: 90 }),
    });
    const after = await demoApiRequest<DailyOverview>('/api/dashboard/today');
    expect(after.bmrCalories).toBeGreaterThan(before.bmrCalories ?? 0);
    // Restore default demo weight
    await demoApiRequest('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ weightKg: 72 }),
    });
  });

  it('resolves ?preview=alert and ?preview=travel deep-link presets only in Demo mode', async () => {
    const { parseDemoPreviewParam, getDemoPreviewDate } = await import('../lib/demoMode');
    expect(parseDemoPreviewParam('?preview=alert', false)).toBeNull();
    expect(parseDemoPreviewParam('?preview=alert', true)).toBe('alert');
    expect(parseDemoPreviewParam('?lang=zh-TW&preview=TRAVEL', true)).toBe('travel');
    expect(parseDemoPreviewParam('?preview=unknown', true)).toBeNull();

    const today = await demoApiRequest<DailyOverview>('/api/dashboard/today');
    const alertDate = getDemoPreviewDate(today.date, 'alert');
    const travelDate = getDemoPreviewDate(today.date, 'travel');
    expect(alertDate).toBeTruthy();
    expect(travelDate).toBeTruthy();

    const alertOverview = await demoApiRequest<DailyOverview>(`/api/dashboard/day/${alertDate}`);
    expect(alertOverview.healthMonitor?.status).toBe('alert');
    expect(alertOverview.healthMonitor?.recommendRest).toBe(true);
    expect(alertOverview.targetStrain?.maxPct).toBe(25);

    const travelOverview = await demoApiRequest<DailyOverview>(`/api/dashboard/day/${travelDate}`);
    expect(travelOverview.travelStatus?.active).toBe(true);
  });

  it('guards NaN chart values and zero weeklyAerobicGoalMin without emitting NaN or Infinity in SVG/HTML', async () => {
    const trends = await demoApiRequest<TrendsResponse>('/api/dashboard/trends?days=7');
    const poisonedTrends: TrendsResponse = {
      ...trends,
      hrvBaselineMean: Number.NaN,
      hrvBaselineStd: Number.NaN,
      rhrBaselineMean: Number.NaN,
      avgActiveCalories: Number.NaN,
      trainingLoad: trends.trainingLoad
        ? { ...trends.trainingLoad, weeklyAerobicGoalMin: 0 }
        : trends.trainingLoad,
      workouts: trends.workouts.map((w, idx) =>
        idx === 0
          ? {
              ...w,
              zonesSec: undefined as unknown as typeof w.zonesSec,
            }
          : w,
      ),
      points: trends.points.map((p, idx) =>
        idx === 0
          ? {
              ...p,
              hrvMs: Number.NaN,
              restingHrBpm: Number.NaN,
              recoveryScore: Number.NaN,
              strainPct: Number.NaN,
              activeCalories: Number.NaN,
            }
          : p,
      ),
    };
    const trendsHtml = renderToString(
      createElement(TrendsView, {
        lang: 'en',
        trends: poisonedTrends,
        days: 7,
        onChangeDays: () => {},
      }),
    );
    const activityHtml = renderToString(
      createElement(ActivityView, {
        lang: 'en',
        trends: poisonedTrends,
        days: 7,
        onChangeDays: () => {},
      }),
    );
    expect(trendsHtml).not.toMatch(/\bNaN\b|\bInfinity\b/);
    expect(activityHtml).not.toMatch(/\bNaN\b|\bInfinity\b/);
  });

  it('toggles stressSource between autonomic and device in Settings and updates Today/Trends source badges (#51)', async () => {
    const settingsBefore = await demoApiRequest<{ profile: UserProfileSettings }>('/api/settings');
    expect(settingsBefore.profile.stressSource).toBe('autonomic');

    const settingsHtml = renderToString(
      createElement(AnalyticsPreferencesCard, {
        lang: 'zh-TW',
        api: new PulseApiClient(),
        initialLoading: false,
        profile: settingsBefore.profile,
        onProfileSaved: () => {},
        onDataChanged: () => {},
      }),
    );
    expect(settingsHtml).toContain('profile-stress-source');
    expect(settingsHtml).toContain(copy['zh-TW'].stressSourceAutonomic);
    expect(settingsHtml).toContain(copy['zh-TW'].stressSourceDevice);

    const autoToday = await demoApiRequest<DailyOverview>('/api/dashboard/today');
    const autoTrends = await demoApiRequest<TrendsResponse>('/api/dashboard/trends?days=14');
    expect(autoToday.stress.source).toBe('autonomic');
    expect(autoTrends.stressSource).toBe('autonomic');
    const autoTodayHtml = renderToString(
      createElement(TodayView, {
        lang: 'en',
        data: autoToday,
        loading: false,
        syncing: false,
        selectedDate: autoToday.date,
        todayDate: autoToday.date,
        isToday: true,
        onShiftDate: () => {},
        onSelectDate: () => {},
        onGoToday: () => {},
        onSyncNow: () => {},
        onGoSettings: () => {},
      }),
    );
    expect(autoTodayHtml).toContain(copy.en.stressSourceBadgeAutonomic);

    try {
      await demoApiRequest('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({ stressSource: 'device' }),
      });
      const devToday = await demoApiRequest<DailyOverview>('/api/dashboard/today');
      const devTrends = await demoApiRequest<TrendsResponse>('/api/dashboard/trends?days=14');
      expect(devToday.stress.source).toBe('device');
      expect(devTrends.stressSource).toBe('device');

      const devTrendsHtml = renderToString(
        createElement(TrendsView, {
          lang: 'en',
          trends: devTrends,
          days: 14,
          onChangeDays: () => {},
        }),
      );
      expect(devTrendsHtml).toContain(copy.en.stressSourceBadgeDevice);
    } finally {
      await demoApiRequest('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({ stressSource: 'autonomic' }),
      });
    }
  });

  it('renders bedtime/wake-up times, Nap Strip, and dedicated Nap-Only state on SleepStagesCard (#53)', async () => {
    const dayMidnightUtc8 = Math.floor(Date.parse('2026-12-14T00:00:00+08:00') / 1000);
    // Offset-aware wall-clock formatting stays accurate regardless of host TZ (UTC+8, UTC-5, UTC+5:30)
    expect(formatClockHmWithOffset(dayMidnightUtc8 + 52 * 60, 480)).toBe('00:52');
    expect(formatClockHmWithOffset(dayMidnightUtc8 + 7 * 3600 + 38 * 60, 480)).toBe('07:38');
    expect(formatClockHmWithOffset(Math.floor(Date.parse('2026-12-14T00:00:00Z') / 1000), -300)).toBe('19:00');
    expect(formatClockHmWithOffset(Math.floor(Date.parse('2026-12-14T00:00:00Z') / 1000), 330)).toBe('05:30');

    // 1. Live Demo today showcases overnight window + 30m afternoon nap
    const demoToday = await demoApiRequest<DailyOverview>('/api/dashboard/today');
    expect(demoToday.sleep.hasOvernight).toBe(true);
    expect(demoToday.sleep.bedtimeTs).toBeTruthy();
    expect(demoToday.sleep.wakeTimeTs).toBeTruthy();
    expect(demoToday.sleep.naps?.length).toBe(1);
    expect(demoToday.sleep.napMin).toBe(30);

    const demoCardHtml = renderToString(
      createElement(SleepStagesCard, {
        lang: 'zh-TW',
        sleep: demoToday.sleep,
        sleepWindow: demoToday.sleepWindow,
        onGoSettings: () => {},
      }),
    );
    expect(demoCardHtml).toContain(copy['zh-TW'].sleepPrimaryLabel);
    expect(demoCardHtml).toContain(copy['zh-TW'].sleepNapLabel);
    expect(demoCardHtml).toContain('13:25–13:55');
    expect(demoCardHtml).toContain('30m');

    // 2. Nap-only day renders dedicated Daytime Nap Only card without empty stage bars
    const napOnlyHtml = renderToString(
      createElement(SleepStagesCard, {
        lang: 'zh-TW',
        sleep: {
          score: null,
          hasOvernight: false,
          durationMin: 35,
          primaryDurationMin: 0,
          napMin: 35,
          napCreditMin: 12,
          naps: [
            {
              startTime: dayMidnightUtc8 + 13 * 3600 + 20 * 60,
              endTime: dayMidnightUtc8 + 13 * 3600 + 55 * 60,
              durationMin: 35,
              tzOffsetMin: 480,
            },
          ],
          bedtimeTs: null,
          wakeTimeTs: null,
          tzOffsetMin: 480,
          baseSleepNeedMin: 450,
          sleepNeedMin: 450,
          efficiency: 100,
          deepMin: 0,
          lightMin: 35,
          remMin: 0,
          awakeMin: 0,
          restorativePct: 0,
          debtMin: 438,
        },
        onGoSettings: () => {},
      }),
    );
    expect(napOnlyHtml).toContain(copy['zh-TW'].sleepNapOnlyBadge);
    expect(napOnlyHtml).toContain('13:20');
    expect(napOnlyHtml).toContain('13:55');
    expect(napOnlyHtml).toContain('35m');
    expect(napOnlyHtml).not.toContain(copy['zh-TW'].deepRemLabel);
  });

  it('renders VO2 max & running aerobic efficiency trend chart inside ActivityView and falls back cleanly for < 2 runs (#11)', async () => {
    const trends60 = await demoApiRequest<TrendsResponse>('/api/dashboard/trends?days=60');
    const series = trends60.cardioFitnessSeries ?? [];
    expect(series.length).toBeGreaterThanOrEqual(15);
    // Demo progression: VO2 max & aerobic efficiency trend upward over 60D
    expect(series[series.length - 1].smoothedVo2).toBeGreaterThan(series[0].smoothedVo2);
    expect(series[series.length - 1].aerobicEfficiency).toBeGreaterThan(series[0].aerobicEfficiency);

    for (const lang of ['en', 'zh-TW', 'zh-CN'] as const) {
      const html = renderToString(
        createElement(ActivityView, {
          lang,
          trends: trends60,
          days: 60,
          onChangeDays: () => {},
        }),
      );
      expect(html).toContain(copy[lang].cardioTrendTitle);
      expect(html).toContain(copy[lang].cardioTrendTabVo2);
      expect(html).toContain(copy[lang].cardioTrendTabEfficiency);
      expect(html).not.toContain('NaN');
      expect(html).not.toContain('Infinity');
    }

    // Efficiency mode renders valid SVG without NaN/Infinity
    const effHtml = renderToString(
      createElement(CardioFitnessTrendChart, {
        lang: 'en',
        points: series,
        normMid: trends60.cardioFitness.normRange.normMid,
        defaultMetric: 'efficiency',
      }),
    );
    expect(effHtml).toContain('m/beat');
    expect(effHtml).toContain('<svg');
    expect(effHtml).not.toContain('NaN');

    // Graceful fallback when fewer than 2 qualifying sessions exist in range
    const sparseHtml = renderToString(
      createElement(ActivityView, {
        lang: 'en',
        trends: { ...trends60, cardioFitnessSeries: series.slice(0, 1) },
        days: 7,
        onChangeDays: () => {},
      }),
    );
    expect(sparseHtml).toContain(copy.en.cardioFitnessTitle);
    expect(sparseHtml).not.toContain(copy.en.cardioTrendTitle);
  });

  it('renders a compact uncalibrated Cardio Fitness notice below workouts and supports opt-in weather city picker (#59)', async () => {
    const trends30 = await demoApiRequest<TrendsResponse>('/api/dashboard/trends?days=30');
    // Demo Alex has opt-in weatherCityId='taipei' -> outdoor runs carry ambient temperature
    expect(trends30.workouts.some((w) => w.weatherTempC != null)).toBe(true);
    const calibratedHtml = renderToString(
      createElement(ActivityView, {
        lang: 'zh-TW',
        trends: trends30,
        days: 30,
        onChangeDays: () => {},
      }),
    );
    expect(calibratedHtml).toContain('°C');

    // Uncalibrated user (non-runner) sees compact single-row notice tucked below Workout Log
    const uncalibratedHtml = renderToString(
      createElement(ActivityView, {
        lang: 'zh-TW',
        trends: {
          ...trends30,
          cardioFitness: {
            ...trends30.cardioFitness,
            vo2Max: null,
            fitnessAge: null,
            rating: null,
            ageDelta: null,
            method: 'insufficient',
            calibratedRunsCount: 0,
          },
          cardioFitnessSeries: [],
        },
        days: 30,
        onChangeDays: () => {},
      }),
    );
    expect(uncalibratedHtml).toContain(copy['zh-TW'].cardioFitnessCompactHint);
    expect(uncalibratedHtml).not.toContain(copy['zh-TW'].cardioFitnessUncalibratedTitle);
    expect(uncalibratedHtml).not.toContain(copy['zh-TW'].cardioTrendTitle);
    // Compact notice appears AFTER Workout Log
    expect(uncalibratedHtml.indexOf(copy['zh-TW'].workoutsTitle)).toBeLessThan(
      uncalibratedHtml.indexOf(copy['zh-TW'].cardioFitnessCompactHint),
    );

    // AnalyticsPreferencesCard renders clean opt-in switch (off vs coarse location enabled)
    const api = new PulseApiClient('');
    const settingsOffHtml = renderToString(
      createElement(AnalyticsPreferencesCard, {
        lang: 'en',
        api,
        initialLoading: false,
        profile: {
          age: 32,
          sex: 'male',
          customMaxHr: null,
          heightCm: 175,
          weightKg: 72,
          baseSleepNeedMin: 450,
          stepGoal: 8000,
          syncIntervalMinutes: 60,
          language: 'en',
          stressSource: 'autonomic',
          weatherHeatAdjust: false,
          weatherLat: null,
          weatherLon: null,
          weatherTzOffsetMin: null,
        },
        onProfileSaved: () => {},
        onDataChanged: () => {},
      }),
    );
    expect(settingsOffHtml).toContain(copy.en.weatherHeatAdjustTitle.replace('&', '&amp;'));
    expect(settingsOffHtml).toContain(copy.en.weatherLocationOff);
    expect(settingsOffHtml).toContain('aria-checked="false"');

    const settingsOnHtml = renderToString(
      createElement(AnalyticsPreferencesCard, {
        lang: 'en',
        api,
        initialLoading: false,
        profile: {
          age: 32,
          sex: 'male',
          customMaxHr: null,
          heightCm: 175,
          weightKg: 72,
          baseSleepNeedMin: 450,
          stepGoal: 8000,
          syncIntervalMinutes: 60,
          language: 'en',
          stressSource: 'autonomic',
          weatherHeatAdjust: true,
          weatherLat: 25.0,
          weatherLon: 121.6,
          weatherTzOffsetMin: 480,
        },
        onProfileSaved: () => {},
        onDataChanged: () => {},
      }),
    );
    expect(settingsOnHtml).toContain('profile-weather-heat-adjust');
    expect(settingsOnHtml).toContain('role="switch"');
    expect(settingsOnHtml).toContain('aria-checked="true"');
    expect(settingsOnHtml).toContain('25.0°');
    expect(settingsOnHtml).toContain('121.6°');
  });
});
