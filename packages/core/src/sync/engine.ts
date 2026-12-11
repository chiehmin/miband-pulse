import { discoverRegion, refreshSession } from '../miclient/auth.js';
import { MiAuthExpiredError, MiDataClient } from '../miclient/client.js';
import { fetchHttpTransport, MiHttpTransport } from '../miclient/http.js';
import {
  formatDateInTz,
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

const INCREMENTAL_OVERLAP_SEC = 6 * 3600;
const LOW_FREQ_MIN_WINDOW_SEC = 2 * 86_400;

export interface PullSyncOptions {
  /**
   * Unix timestamp (seconds) of the last successful sync. When provided, dense streams
   * (`heart_rate`, `spo2`) narrow to `sinceSec - 6h`, hourly rollups (`steps`, `calories`)
   * align cleanly to full-hour boundaries (covering at least today), and low-frequency
   * streams (`sleep`, `resting_heart_rate`, `workouts`) keep at least a 48h window.
   */
  sinceSec?: number;
}

function startOfLocalDaySec(nowSec: number, timeZone: string): number {
  const todayIso = formatDateInTz(nowSec, timeZone);
  let cursor = Math.floor(nowSec / 3600) * 3600;
  for (let i = 0; i < 28; i++) {
    const prev = cursor - 3600;
    if (formatDateInTz(prev, timeZone) !== todayIso) {
      return cursor;
    }
    cursor = prev;
  }
  return cursor - 24 * 3600;
}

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
  options: PullSyncOptions = {},
): Promise<ParsedSyncBatch> {
  const client = new MiDataClient(creds, transport);
  const nowSec = Math.floor(Date.now() / 1000);
  const fullStartSec = nowSec - days * 86_400;

  const isIncremental =
    typeof options.sinceSec === 'number' &&
    Number.isFinite(options.sinceSec) &&
    options.sinceSec > 0 &&
    options.sinceSec < nowSec;

  const hrStartSec = isIncremental
    ? Math.max(fullStartSec, Math.floor(options.sinceSec!) - INCREMENTAL_OVERLAP_SEC)
    : fullStartSec;

  const rawHourlyStartSec = isIncremental
    ? Math.max(
        fullStartSec,
        Math.min(startOfLocalDaySec(nowSec, timeZone), Math.floor(options.sinceSec!) - INCREMENTAL_OVERLAP_SEC),
      )
    : fullStartSec;
  // Align hourly rollups to a whole-hour boundary and query 1h earlier because Xiaomi's
  // `start_time` filter can clip the opening minutes of a day/hour; then discard buckets < aligned.
  const alignedHourlyStartSec = Math.floor(rawHourlyStartSec / 3600) * 3600;
  const hourlyQueryStartSec = alignedHourlyStartSec - 3600;

  const lowFreqStartSec = isIncremental
    ? Math.max(fullStartSec, Math.min(hrStartSec, nowSec - LOW_FREQ_MIN_WINDOW_SEC))
    : fullStartSec;

  // Fetch metrics concurrently; chunk dense multi-day streams for ~4x faster backfills.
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
    catchNonAuth(
      client.fetchAllByTimeChunked('heart_rate', hrStartSec, nowSec, {
        chunkSec: 86_400,
        concurrency: 4,
      }),
      [],
    ),
    catchNonAuth(client.fetchAllByTime('single_heart_rate', hrStartSec, nowSec), []),
    catchNonAuth(client.fetchAllByTime('sleep', lowFreqStartSec, nowSec), []),
    catchNonAuth(client.fetchAllByTime('watch_night_sleep', lowFreqStartSec, nowSec), []),
    catchNonAuth(client.fetchAllByTime('resting_heart_rate', lowFreqStartSec, nowSec), []),
    catchNonAuth(client.fetchLatest(['resting_heart_rate'], Math.max(days + 5, 60)), []),
    catchNonAuth(client.fetchAllByTime('spo2', hrStartSec, nowSec), []),
    catchNonAuth(
      client.fetchAllByTimeChunked('steps', hourlyQueryStartSec, nowSec, {
        chunkSec: 3 * 86_400,
        concurrency: 4,
      }),
      [],
    ),
    catchNonAuth(
      client.fetchAllByTimeChunked('calories', hourlyQueryStartSec, nowSec, {
        chunkSec: 3 * 86_400,
        concurrency: 4,
      }),
      [],
    ),
    catchNonAuth(client.fetchSportRecords(lowFreqStartSec, nowSec), []),
    catchNonAuth(client.fetchWearableModel(), null),
  ]);

  return {
    heartRate: parseHeartRateSamples([...hrMain, ...hrSingle]),
    restingHr: parseRestingHeartRateSamples([...restingByTime, ...restingLatest], timeZone),
    sleep: parseSleepSessions([...sleepMain, ...sleepWatch]),
    spo2: parseSpO2Samples(spo2Raw),
    steps: parseStepsRecords(stepsRaw).filter((r) => r.timestamp >= alignedHourlyStartSec),
    calories: parseCaloriesRecords(caloriesRaw).filter((r) => r.timestamp >= alignedHourlyStartSec),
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
  options: PullSyncOptions = {},
): Promise<PullWithAutoRefreshResult> {
  let activeCreds = creds;
  let credentialsUpdated = false;
  let batch: ParsedSyncBatch;

  try {
    batch = await pullMiFitnessBatch(activeCreds, days, timeZone, transport, options);
  } catch (err) {
    if (err instanceof MiAuthExpiredError && activeCreds.passToken) {
      const refreshed = await refreshSession(activeCreds, transport);
      const region = await discoverRegion(refreshed, transport);
      activeCreds = { ...refreshed, region };
      credentialsUpdated = true;
      batch = await pullMiFitnessBatch(activeCreds, days, timeZone, transport, options);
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

  // Only probe other regions on full (non-incremental) syncs returning zero records;
  // an incremental sync shortly after a prior sync can legitimately have 0 new records.
  if (total === 0 && !options.sinceSec) {
    const detected = await discoverRegion(activeCreds, transport);
    if (detected !== activeCreds.region) {
      activeCreds = { ...activeCreds, region: detected };
      credentialsUpdated = true;
      batch = await pullMiFitnessBatch(activeCreds, days, timeZone, transport, options);
    }
  }

  return { batch, credentials: activeCreds, credentialsUpdated };
}
