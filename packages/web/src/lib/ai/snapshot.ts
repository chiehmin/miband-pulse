import type { Lang } from '../i18n';
import type { DailyOverview, TrendsResponse } from '../types';
import type { AiChatMessage, AiChatTurn } from './types';

type Workout = DailyOverview['workouts'][number];

function localDateTime(epochSeconds: number): string {
  const date = new Date(epochSeconds * 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function mapWorkout(workout: Workout) {
  return {
    date: workout.date,
    startLocal: localDateTime(workout.startTime),
    sport: workout.sportKey,
    category: workout.category,
    durationMin: roundTo(workout.durationSec / 60, 1),
    distanceKm: workout.distanceM != null ? roundTo(workout.distanceM / 1000, 2) : null,
    calories: workout.calories,
    avgHr: workout.avgHr,
    maxHr: workout.maxHr,
    avgPaceSecPerKm: workout.avgPaceSecPerKm,
    aerobicEffect: workout.aerobicEffect ?? null,
    anaerobicEffect: workout.anaerobicEffect ?? null,
    recoveryTimeHours: workout.recoveryTimeHours ?? null,
    spo2Avg: workout.spo2Avg,
    vo2MaxEstimate: workout.vo2MaxEstimate,
    elevationGainM: workout.elevationGainM ?? null,
    weatherTempC: workout.weatherTempC ?? null,
  };
}

function mapTrainingLoad(load: DailyOverview['trainingLoad']) {
  return {
    acuteTrimp7d: load.acuteTrimp7d,
    chronicTrimp28d: load.chronicTrimp28d,
    acwr: load.acwr,
    status: load.status,
    activeSpanDays: load.activeSpanDays,
    wornDays: load.wornDays,
    calibrating: load.calibrating,
    weeklyTrimpTotal: load.weeklyTrimpTotal,
    weeklyAerobicMin: load.weeklyAerobicMin,
    weeklyAerobicGoalMin: load.weeklyAerobicGoalMin,
  };
}

function mapCardioFitness(fitness: DailyOverview['cardioFitness']) {
  return {
    vo2Max: fitness.vo2Max,
    rating: fitness.rating,
    fitnessAge: fitness.fitnessAge,
    actualAge: fitness.actualAge,
    method: fitness.method,
    calibratedRunsCount: fitness.calibratedRunsCount,
    maxHrUsed: fitness.maxHrUsed,
    restingHrUsed: fitness.restingHrUsed,
  };
}

function mapDaily(day: DailyOverview) {
  const { recovery, sleep, stress, strain, targetStrain, healthMonitor, travelStatus } = day;
  const regularity = sleep.regularity;
  const hrDip = sleep.hrDip;
  return {
    date: day.date,
    recovery: {
      score: recovery.score,
      zone: recovery.zone,
      calibrating: recovery.calibrating,
      hrvComponent: recovery.hrvComponent,
      rhrComponent: recovery.rhrComponent,
      sleepComponent: recovery.sleepComponent,
      hrvBaseline: recovery.hrvBaseline,
      rhrBaseline: recovery.rhrBaseline,
      hrvDeltaPct: recovery.hrvDeltaPct,
      rhrDeltaBpm: recovery.rhrDeltaBpm,
      spo2Penalty: recovery.spo2Penalty,
      notes: recovery.notes,
    },
    sleep: {
      score: sleep.score,
      hasOvernight: sleep.hasOvernight,
      durationMin: sleep.durationMin,
      primaryDurationMin: sleep.primaryDurationMin ?? null,
      napMin: sleep.napMin ?? null,
      baseSleepNeedMin: sleep.baseSleepNeedMin,
      sleepNeedMin: sleep.sleepNeedMin,
      efficiency: sleep.efficiency,
      deepMin: sleep.deepMin,
      lightMin: sleep.lightMin,
      remMin: sleep.remMin,
      awakeMin: sleep.awakeMin,
      restorativePct: sleep.restorativePct,
      debtMin: sleep.debtMin,
      sleepLatencyMin: sleep.sleepLatencyMin ?? null,
      awakeningsCount: sleep.awakeningsCount ?? null,
      breathRate: sleep.breathRate ?? null,
      breathQuality: sleep.breathQuality ?? null,
      breathStatus: sleep.breathStatus ?? null,
      regularity: regularity
        ? {
            score: regularity.score,
            bedtimeStdMin: regularity.bedtimeStdMin,
            wakeTimeStdMin: regularity.wakeTimeStdMin,
            avgBedtimeMin: regularity.avgBedtimeMin,
            avgWakeTimeMin: regularity.avgWakeTimeMin,
            socialJetlagMin: regularity.socialJetlagMin,
            sampleDays: regularity.sampleDays,
            status: regularity.status,
          }
        : null,
      hrDip: hrDip
        ? {
            nadirBpm: hrDip.nadirBpm,
            nadirPct: hrDip.nadirPct,
            status: hrDip.status,
          }
        : null,
    },
    vitals: {
      hrvMs: day.hrvMs,
      restingHrBpm: day.restingHrBpm,
      spo2Avg: day.spo2Avg,
      steps: day.steps,
      stepGoal: day.stepGoal,
      activeCalories: day.activeCalories,
      bmrCalories: day.bmrCalories,
      totalCalories: day.totalCalories,
      caloriesSource: day.caloriesSource,
    },
    stress: {
      avg: stress.avg,
      max: stress.max,
      latest: stress.latest,
      level: stress.level,
      highStressMin: stress.highStressMin,
      relaxedMin: stress.relaxedMin,
      balanceScore: stress.balanceScore,
      balanceStatus: stress.balanceStatus,
      source: stress.source ?? null,
    },
    strain: {
      strainPct: strain.strainPct,
      strainIndex: strain.strainIndex,
      rawTrimp: strain.rawTrimp,
      avgBpm: strain.avgBpm,
      peakBpm: strain.peakBpm,
      zonesMin: strain.zones,
    },
    targetStrain: {
      minPct: targetStrain.minPct,
      maxPct: targetStrain.maxPct,
      currentPct: targetStrain.currentPct,
      progressStatus: targetStrain.progressStatus,
      adviceCode: targetStrain.adviceCode,
    },
    trainingLoad: mapTrainingLoad(day.trainingLoad),
    cardioFitness: mapCardioFitness(day.cardioFitness),
    healthMonitor: {
      status: healthMonitor.status,
      flaggedCount: healthMonitor.flaggedCount,
      recommendRest: healthMonitor.recommendRest,
      reasonCodes: healthMonitor.reasonCodes,
      signals: healthMonitor.signals.map((signal) => ({
        key: signal.key,
        severity: signal.severity,
        value: signal.value,
        baselineMean: signal.baselineMean,
        zScore: signal.zScore,
        delta: signal.delta,
      })),
    },
    travel: travelStatus.active
      ? {
          circadianShiftHours: travelStatus.circadianShiftHours,
          direction: travelStatus.direction,
          daysSinceArrival: travelStatus.daysSinceArrival,
          remainingAdaptationDays: travelStatus.remainingAdaptationDays,
        }
      : null,
    workouts: day.workouts.map(mapWorkout),
  };
}

function mapTrends(trends: TrendsResponse) {
  const comparison = trends.periodComparison;
  const recentPoints = trends.points.slice(-30);
  const firstPointDate = recentPoints[0]?.date ?? null;
  const recentWorkouts = trends.workouts
    .filter((workout) => !firstPointDate || workout.date >= firstPointDate)
    .slice(-24);
  return {
    days: trends.days,
    hrvBaselineMean: trends.hrvBaselineMean,
    hrvBaselineStd: trends.hrvBaselineStd,
    rhrBaselineMean: trends.rhrBaselineMean,
    rhrBaselineStd: trends.rhrBaselineStd,
    avgActiveCalories: trends.avgActiveCalories,
    bmrCalories: trends.bmrCalories,
    avgStress: trends.avgStress,
    stressSource: trends.stressSource ?? null,
    stressHrvCorrelation: trends.stressHrvCorrelation,
    trainingLoad: mapTrainingLoad(trends.trainingLoad),
    cardioFitness: mapCardioFitness(trends.cardioFitness),
    periodComparison: {
      targetDate: comparison.targetDate,
      isTargetToday: comparison.isTargetToday,
      days7d: comparison.days7d,
      days30d: comparison.days30d,
      excludedMetrics: comparison.excludedMetrics,
      rows: comparison.rows.map((row) => ({
        metric: row.key,
        today: row.todayValue,
        avg7d: row.w7.avg,
        delta7d: row.w7.delta,
        sentiment7d: row.w7.sentiment,
        avg30d: row.w30.avg,
        delta30d: row.w30.delta,
        sentiment30d: row.w30.sentiment,
      })),
    },
    points: recentPoints.map((point) => ({
      date: point.date,
      recoveryScore: point.recoveryScore,
      recoveryZone: point.recoveryZone,
      strainPct: point.strainPct,
      rawTrimp: point.rawTrimp,
      sleepScore: point.sleepScore,
      sleepDurationMin: point.sleepDurationMin,
      hrvMs: point.hrvMs,
      restingHrBpm: point.restingHrBpm,
      spo2Avg: point.spo2Avg,
      stressAvg: point.stressAvg,
      highStressMin: point.highStressMin,
      steps: point.steps,
      activeCalories: point.activeCalories,
    })),
    workouts: recentWorkouts.map(mapWorkout),
  };
}

export interface AiHealthSnapshot {
  generatedAt: string;
  reportDate: string | null;
  language: Lang;
  today: ReturnType<typeof mapDaily> | null;
  trends: ReturnType<typeof mapTrends> | null;
}

export function buildHealthSnapshot(
  day: DailyOverview | null,
  trends: TrendsResponse | null,
  lang: Lang,
  now: Date = new Date(),
): AiHealthSnapshot | null {
  if (!day && !trends) return null;
  return {
    generatedAt: now.toISOString(),
    reportDate: day?.date ?? trends?.periodComparison.targetDate ?? null,
    language: lang,
    today: day ? mapDaily(day) : null,
    trends: trends ? mapTrends(trends) : null,
  };
}

const LANGUAGE_NAMES: Record<Lang, string> = {
  en: 'English',
  'zh-CN': 'Simplified Chinese (简体中文)',
  'zh-TW': 'Traditional Chinese (繁體中文)',
};

export function buildAiSystemPrompt(lang: Lang, snapshot: AiHealthSnapshot): string {
  return `You are MiBand Pulse's AI health analyst, a careful health and training data analyst inside the MiBand Pulse app.

How to answer:
- Base every observation on the JSON health snapshot below. Never invent numbers or dates. If a metric is null, missing, or marked calibrating/pending, say that the data is not available yet.
- Reply in ${LANGUAGE_NAMES[lang]}. Use Markdown with short sections and bullet points. Start with a 2–3 sentence summary, then explain the key drivers, then give 2–4 practical suggestions.
- Distinguish measurements from interpretation. Do not diagnose diseases or prescribe medication. When discussing worrying symptoms or red flags, say this is not medical advice and recommend a clinician.
- For training advice, consider recovery, recent training load (ACWR), sleep debt and the target strain range.
- Be concise: aim for 250–450 words unless the user asks for more detail.

Metric definitions used by the app:
- recovery: 0–100; >=67 green, 34–66 yellow, <34 red. It compares overnight HRV, resting HR and sleep with personal 60-day baselines. calibrating/pending means not enough data.
- hrvMs: overnight RMSSD in milliseconds. restingHrBpm: resting heart rate. spo2Avg: blood oxygen %.
- sleep: score, durationMin, deepMin/lightMin/remMin/awakeMin, sleepNeedMin, debtMin (positive = sleep debt), efficiency, regularity (schedule consistency).
- strainPct: 0–100 daily cardiovascular strain. targetStrain.minPct/maxPct is today's suggested range.
- trainingLoad.acwr: acute (7-day) / chronic (28-day) TRIMP ratio. status is calibrating, undertraining, maintaining, productive or overreaching.
- stress: daytime stress average on a 0–100 scale. highStressMin is minutes at moderate/high stress.
- healthMonitor: normal / watch / alert / calibrating with signal flags. recommendRest means the app suggests easing off.
- points: daily trend rows (dates are local YYYY-MM-DD). workouts: band-recorded sessions with durationMin, distanceKm and avgHr.
- Durations are in minutes, distances in km, calories in kcal, pace in seconds per km.

Health data snapshot (JSON):
${JSON.stringify(snapshot)}`;
}

export interface BuildAiMessagesOptions {
  lang: Lang;
  snapshot: AiHealthSnapshot;
  history: readonly AiChatTurn[];
  question: string;
}

function recentCompletedDialogue(history: readonly AiChatTurn[]): AiChatMessage[] {
  const completed: AiChatMessage[][] = [];
  let pendingUser: AiChatMessage | null = null;
  for (const turn of history) {
    if (turn.role === 'user') {
      pendingUser = turn.content.trim()
        ? { role: 'user', content: turn.content.slice(0, 4000) }
        : null;
      continue;
    }
    if (turn.role !== 'assistant' || !pendingUser) continue;
    if (!turn.content.trim()) continue;
    completed.push([
      pendingUser,
      { role: 'assistant', content: turn.content.slice(0, 4000) },
    ]);
    pendingUser = null;
  }
  // Keep complete question/answer pairs so the model never starts on an
  // orphaned assistant reply after a windowed slice.
  return completed.slice(-3).flat();
}

export function buildAiChatMessages(options: BuildAiMessagesOptions): AiChatMessage[] {
  const prior = recentCompletedDialogue(options.history);
  return [
    { role: 'system', content: buildAiSystemPrompt(options.lang, options.snapshot) },
    ...prior,
    { role: 'user', content: options.question.trim() },
  ];
}
