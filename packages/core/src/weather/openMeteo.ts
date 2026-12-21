import type { WorkoutRecord } from '../domain/types.js';
import {
  buildWeatherLocationKey,
  type CoarseWeatherLocation,
  isValidCoarseLocation,
  isWorkoutTimezoneCompatible,
  roundCoarseCoord,
} from './location.js';

export interface WorkoutWeatherUpdate {
  startTime: number;
  sportKey: string;
  weatherTempC: number;
  weatherHumidityPct: number | null;
  weatherDewPointC: number | null;
  weatherCityId: string;
}

export interface OpenMeteoHourlyPayload {
  hourly?: {
    time?: number[];
    temperature_2m?: Array<number | null>;
    relative_humidity_2m?: Array<number | null>;
    dew_point_2m?: Array<number | null>;
  };
}

export type WeatherHttpGetJson = (url: string, timeoutMs: number) => Promise<unknown>;

const DEFAULT_TIMEOUT_MS = 7000;
/** Archive API lags real-time by ~2–5 days; use forecast API for the most recent 6 days. */
const FORECAST_CUTOFF_DAYS = 6;
const MAX_MATCH_GAP_SEC = 5400; // 90 min

const OUTDOOR_WORKOUT_RE = /(outdoor|run|walk|hik|cycl|rid|trail|climb|ski|row|kayak)/i;
const INDOOR_WORKOUT_RE = /(indoor|treadmill|elliptical|pool|swim|strength|yoga|pilates|badminton|gym|free_training|rope|boxing)/i;

export function isOutdoorWorkoutForWeather(
  w: Pick<WorkoutRecord, 'sportKey' | 'category'>,
): boolean {
  const text = `${w.category} ${w.sportKey}`;
  if (INDOOR_WORKOUT_RE.test(text)) return false;
  return OUTDOOR_WORKOUT_RE.test(text);
}

function isoDateUtc(tsSec: number): string {
  return new Date(tsSec * 1000).toISOString().slice(0, 10);
}

async function defaultHttpGetJson(url: string, timeoutMs: number): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Open-Meteo HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

interface HourlySample {
  ts: number;
  tempC: number;
  humidityPct: number | null;
  dewPointC: number | null;
}

function parseHourlySamples(payload: OpenMeteoHourlyPayload): HourlySample[] {
  const h = payload?.hourly;
  if (!h || !Array.isArray(h.time) || !Array.isArray(h.temperature_2m)) return [];
  const out: HourlySample[] = [];
  const len = Math.min(h.time.length, h.temperature_2m.length);
  for (let i = 0; i < len; i++) {
    const ts = Number(h.time[i]);
    const temp = h.temperature_2m[i];
    if (!Number.isFinite(ts) || temp == null || !Number.isFinite(temp)) continue;
    const hum = h.relative_humidity_2m?.[i];
    const dew = h.dew_point_2m?.[i];
    out.push({
      ts,
      tempC: Math.round(temp * 10) / 10,
      humidityPct:
        hum != null && Number.isFinite(hum) ? Math.max(0, Math.min(100, Math.round(hum))) : null,
      dewPointC: dew != null && Number.isFinite(dew) ? Math.round(dew * 10) / 10 : null,
    });
  }
  return out;
}

function findNearestHourlySample(samples: HourlySample[], targetTs: number): HourlySample | null {
  if (samples.length === 0) return null;
  let lo = 0;
  let hi = samples.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (samples[mid].ts < targetTs) lo = mid + 1;
    else hi = mid;
  }
  let best = samples[lo];
  let bestDiff = Math.abs(best.ts - targetTs);
  if (lo > 0) {
    const prev = samples[lo - 1];
    const prevDiff = Math.abs(prev.ts - targetTs);
    if (prevDiff < bestDiff) {
      best = prev;
      bestDiff = prevDiff;
    }
  }
  return bestDiff <= MAX_MATCH_GAP_SEC ? best : null;
}

/**
 * Fetches hourly historical/recent weather from Open-Meteo (zero API key, zero PII,
 * coarse 0.1° / ~11 km coordinates only) for outdoor workouts lacking cached weather
 * for the active coarse location. Non-fatal: returns `[]` if disabled or offline.
 */
export async function fetchOutdoorWorkoutWeather(input: {
  location: CoarseWeatherLocation | null | undefined;
  workouts: readonly WorkoutRecord[];
  nowSec?: number;
  timeoutMs?: number;
  httpGetJson?: WeatherHttpGetJson;
}): Promise<WorkoutWeatherUpdate[]> {
  const loc = input.location;
  if (!loc || !isValidCoarseLocation(loc.lat, loc.lon)) return [];

  const lat = roundCoarseCoord(loc.lat);
  const lon = roundCoarseCoord(loc.lon);
  const locationKey = buildWeatherLocationKey(lat, lon);

  const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
  const maxAgeSec = 120 * 86400;
  const candidates = input.workouts.filter((w) => {
    if (!isOutdoorWorkoutForWeather(w)) return false;
    if (!Number.isFinite(w.startTime) || w.startTime <= 0) return false;
    if (w.startTime > nowSec || nowSec - w.startTime > maxAgeSec) return false;
    if (w.weatherCityId === locationKey && w.weatherTempC != null && Number.isFinite(w.weatherTempC)) {
      return false;
    }
    return isWorkoutTimezoneCompatible(w.tzOffsetMin, loc.tzOffsetMin);
  });

  if (candidates.length === 0) return [];

  const getJson = input.httpGetJson ?? defaultHttpGetJson;
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const forecastCutoffTs = nowSec - FORECAST_CUTOFF_DAYS * 86400;

  const archiveCandidates = candidates.filter((w) => w.startTime < forecastCutoffTs);
  const recentCandidates = candidates.filter((w) => w.startTime >= forecastCutoffTs);

  const byTs = new Map<number, HourlySample>();
  const requests: Promise<void>[] = [];

  if (archiveCandidates.length > 0) {
    let minTs = archiveCandidates[0].startTime;
    let maxTs = archiveCandidates[0].startTime;
    for (const w of archiveCandidates) {
      if (w.startTime < minTs) minTs = w.startTime;
      if (w.startTime > maxTs) maxTs = w.startTime;
    }
    const startDate = isoDateUtc(minTs - 86400);
    const endDate = isoDateUtc(Math.min(nowSec - 2 * 86400, maxTs + 86400));
    const url =
      `https://archive-api.open-meteo.com/v1/archive` +
      `?latitude=${lat}&longitude=${lon}` +
      `&start_date=${startDate}&end_date=${endDate}` +
      `&hourly=temperature_2m,relative_humidity_2m,dew_point_2m` +
      `&timezone=GMT&timeformat=unixtime`;
    requests.push(
      getJson(url, timeoutMs)
        .then((json) => {
          for (const s of parseHourlySamples(json as OpenMeteoHourlyPayload)) {
            byTs.set(s.ts, s);
          }
        })
        .catch(() => {
          // Best-effort: never break sync or settings on weather API outage
        }),
    );
  }

  if (recentCandidates.length > 0) {
    const url =
      `https://api.open-meteo.com/v1/forecast` +
      `?latitude=${lat}&longitude=${lon}` +
      `&past_days=${FORECAST_CUTOFF_DAYS + 1}&forecast_days=1` +
      `&hourly=temperature_2m,relative_humidity_2m,dew_point_2m` +
      `&timezone=GMT&timeformat=unixtime`;
    requests.push(
      getJson(url, timeoutMs)
        .then((json) => {
          for (const s of parseHourlySamples(json as OpenMeteoHourlyPayload)) {
            byTs.set(s.ts, s);
          }
        })
        .catch(() => {
          // Best-effort
        }),
    );
  }

  await Promise.all(requests);
  if (byTs.size === 0) return [];

  const sortedSamples = [...byTs.values()].sort((a, b) => a.ts - b.ts);
  const updates: WorkoutWeatherUpdate[] = [];
  for (const w of candidates) {
    const midTs =
      Number.isFinite(w.endTime) && w.endTime > w.startTime
        ? Math.round((w.startTime + w.endTime) / 2)
        : w.startTime;
    const match = findNearestHourlySample(sortedSamples, midTs);
    if (!match) continue;
    updates.push({
      startTime: w.startTime,
      sportKey: w.sportKey,
      weatherTempC: match.tempC,
      weatherHumidityPct: match.humidityPct,
      weatherDewPointC: match.dewPointC,
      weatherCityId: locationKey,
    });
  }
  return updates;
}
