import { discoverRegion, refreshSession } from '../miclient/auth.js';
import { MiAuthExpiredError, MiDataClient } from '../miclient/client.js';
import { fetchHttpTransport, MiHttpTransport } from '../miclient/http.js';
import {
  parseCaloriesRecords,
  parseHeartRateSamples,
  parseRestingHeartRateSamples,
  parseSleepSessions,
  parseSpO2Samples,
  parseSportRecords,
  parseStepsRecords,
} from '../miclient/parsers.js';
import { MiCredentials } from '../miclient/types.js';
import { ParsedSyncBatch } from '../storage/types.js';

async function catchNonAuth<T>(promise: Promise<T>, fallback: T): Promise<T> {
  try {
    return await promise;
  } catch (err) {
    if (err instanceof MiAuthExpiredError) throw err;
    return fallback;
  }
}

export async function pullMiFitnessBatch(
  creds: MiCredentials,
  days: number,
  timeZone: string,
  transport: MiHttpTransport = fetchHttpTransport,
): Promise<ParsedSyncBatch> {
  const client = new MiDataClient(creds, transport);
  const nowSec = Math.floor(Date.now() / 1000);
  const startSec = nowSec - days * 24 * 3600;

  // Fetch metrics concurrently; rethrow MiAuthExpiredError so auto-refresh triggers
  const [
    hrMain,
    hrSingle,
    sleepMain,
    sleepWatch,
    restingByTime,
    restingLatest,
    spo2Raw,
    stepsRaw,
    caloriesRaw,
    sportRaw,
    deviceModel,
  ] = await Promise.all([
    catchNonAuth(client.fetchAllByTime('heart_rate', startSec, nowSec), []),
    catchNonAuth(client.fetchAllByTime('single_heart_rate', startSec, nowSec), []),
    catchNonAuth(client.fetchAllByTime('sleep', startSec, nowSec), []),
    catchNonAuth(client.fetchAllByTime('watch_night_sleep', startSec, nowSec), []),
    catchNonAuth(client.fetchAllByTime('resting_heart_rate', startSec, nowSec), []),
    catchNonAuth(client.fetchLatest(['resting_heart_rate'], Math.max(days + 5, 60)), []),
    catchNonAuth(client.fetchAllByTime('spo2', startSec, nowSec), []),
    catchNonAuth(client.fetchAllByTime('steps', startSec, nowSec), []),
    catchNonAuth(client.fetchAllByTime('calories', startSec, nowSec), []),
    catchNonAuth(client.fetchSportRecords(startSec, nowSec), []),
    catchNonAuth(client.fetchWearableModel(), null),
  ]);

  return {
    heartRate: parseHeartRateSamples([...hrMain, ...hrSingle]),
    restingHr: parseRestingHeartRateSamples([...restingByTime, ...restingLatest], timeZone),
    sleep: parseSleepSessions([...sleepMain, ...sleepWatch]),
    spo2: parseSpO2Samples(spo2Raw),
    steps: parseStepsRecords(stepsRaw),
    calories: parseCaloriesRecords(caloriesRaw),
    workouts: parseSportRecords(sportRaw),
    deviceModel,
  };
}

export interface PullWithAutoRefreshResult {
  batch: ParsedSyncBatch;
  credentials: MiCredentials;
  credentialsUpdated: boolean;
}

/**
 * Pulls Mi Fitness cloud metrics with automatic session refresh (`passToken`) and
 * regional shard auto-discovery when zero records are returned.
 */
export async function pullMiFitnessWithAutoRefresh(
  creds: MiCredentials,
  days: number,
  timeZone: string,
  transport: MiHttpTransport = fetchHttpTransport,
): Promise<PullWithAutoRefreshResult> {
  let activeCreds = creds;
  let credentialsUpdated = false;
  let batch: ParsedSyncBatch;

  try {
    batch = await pullMiFitnessBatch(activeCreds, days, timeZone, transport);
  } catch (err) {
    if (err instanceof MiAuthExpiredError && activeCreds.passToken) {
      const refreshed = await refreshSession(activeCreds, transport);
      const region = await discoverRegion(refreshed, transport);
      activeCreds = { ...refreshed, region };
      credentialsUpdated = true;
      batch = await pullMiFitnessBatch(activeCreds, days, timeZone, transport);
    } else {
      throw err;
    }
  }

  const total =
    batch.heartRate.length +
    batch.sleep.length +
    batch.restingHr.length +
    batch.spo2.length +
    batch.steps.length;

  if (total === 0) {
    const detected = await discoverRegion(activeCreds, transport);
    if (detected !== activeCreds.region) {
      activeCreds = { ...activeCreds, region: detected };
      credentialsUpdated = true;
      batch = await pullMiFitnessBatch(activeCreds, days, timeZone, transport);
    }
  }

  return { batch, credentials: activeCreds, credentialsUpdated };
}
