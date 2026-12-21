import type { Hono } from 'hono';
import {
  buildDailyOverview,
  buildTrends,
  dedupeStoredSleepRows,
  formatDateInTz,
  getLocalHourInTz,
  shiftIsoDate,
} from '@miband-pulse/core';
import type { AppEnv, RouteDeps } from '../http/types.js';
import { isValidIsoCalendarDate, readJsonObject } from '../http/validation.js';

export function registerDashboardAndSettingsRoutes(app: Hono<AppEnv>, deps: RouteDeps): void {
  const { config, db, auth, scheduler, cache, bootNonce } = deps;

  app.get('/api/dashboard/today', (c) => {
    const userId = c.get('userId');
    const nowSec = Math.floor(Date.now() / 1000);
    const today = formatDateInTz(nowSec, config.timeZone);
    const hourBucket = getLocalHourInTz(nowSec, config.timeZone);
    const ver = db.getDataVersion(userId);
    const syncing = scheduler.isSyncing(userId);
    const cacheKey = `today:${userId}:${today}:${hourBucket}:v${ver}:s${syncing ? 1 : 0}`;
    const etag = `W/"${bootNonce}:${cacheKey}"`;
    return cache.sendCachedJson(
      c,
      cacheKey,
      etag,
      userId,
      ver,
      () => {
        const overview = buildDailyOverview(db, today, config.timeZone, userId);
        return {
          ...overview,
          miConnected: db.hasMiCredentials(userId),
          syncStatus: db.getSyncStatus(userId),
          syncing,
        };
      },
      'today',
    );
  });

  app.get('/api/dashboard/day/:date', (c) => {
    const userId = c.get('userId');
    const date = c.req.param('date');
    if (!isValidIsoCalendarDate(date)) {
      return c.json({ error: 'Invalid date format. Expected valid YYYY-MM-DD.' }, 400);
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const today = formatDateInTz(nowSec, config.timeZone);
    const hourBucket = date === today ? getLocalHourInTz(nowSec, config.timeZone) : 0;
    const ver = db.getDataVersion(userId);
    const syncing = scheduler.isSyncing(userId);
    const cacheKey = `day:${userId}:${date}:${today}:${hourBucket}:v${ver}:s${syncing ? 1 : 0}`;
    const etag = `W/"${bootNonce}:${cacheKey}"`;
    return cache.sendCachedJson(
      c,
      cacheKey,
      etag,
      userId,
      ver,
      () => {
        const overview = buildDailyOverview(db, date, config.timeZone, userId);
        return {
          ...overview,
          miConnected: db.hasMiCredentials(userId),
          syncStatus: db.getSyncStatus(userId),
          syncing,
        };
      },
      `day:${date}`,
    );
  });

  app.get('/api/dashboard/trends', (c) => {
    const userId = c.get('userId');
    const rawDays = Number(c.req.query('days') ?? 30);
    const days = Math.min(
      90,
      Math.max(7, Number.isFinite(rawDays) && rawDays > 0 ? Math.round(rawDays) : 30),
    );
    const nowSec = Math.floor(Date.now() / 1000);
    const today = formatDateInTz(nowSec, config.timeZone);
    const hourBucket = getLocalHourInTz(nowSec, config.timeZone);
    const ver = db.getDataVersion(userId);
    const cacheKey = `trends:${userId}:${days}:${today}:${hourBucket}:v${ver}`;
    const etag = `W/"${bootNonce}:${cacheKey}"`;
    return cache.sendCachedJson(
      c,
      cacheKey,
      etag,
      userId,
      ver,
      () => buildTrends(db, days, today, userId, config.timeZone),
      `trends:${days}`,
    );
  });

  // --- Optional iOS Shortcuts HRV Export Endpoint (scoped per user) ---

  app.get('/api/export/hrv', (c) => {
    const userId = c.get('userId');
    const rawDays = Number(c.req.query('days') ?? 7);
    const days = Math.min(90, Math.max(1, Math.round(Number.isFinite(rawDays) && rawDays > 0 ? rawDays : 7)));
    const nowSec = Math.floor(Date.now() / 1000);
    const endDate = formatDateInTz(nowSec, config.timeZone);
    const startDate = shiftIsoDate(endDate, -days);
    // Pad query window by ±1 calendar day so midnight-straddling overlapping rows merge cleanly
    // AND eastward-traveling users' completed morning sleep (date = endDate + 1) is not dropped.
    const sessions = dedupeStoredSleepRows(
      db.getSleepSessionsByDateRange(shiftIsoDate(startDate, -1), shiftIsoDate(endDate, 1), userId),
    );
    const samples = sessions
      .filter(
        (s) =>
          s.date >= startDate &&
          s.endTime <= nowSec + 3600 &&
          s.avgHrvMs != null &&
          Number.isFinite(s.avgHrvMs) &&
          s.avgHrvMs >= 5 &&
          s.avgHrvMs <= 300,
      )
      .map((s) => ({
        date: s.date,
        timestamp: s.hrvAnalysisTimeSec ?? s.endTime,
        isoTime: new Date((s.hrvAnalysisTimeSec ?? s.endTime) * 1000).toISOString(),
        hrvMs: s.avgHrvMs,
        minHrvMs: s.minHrvMs,
        maxHrvMs: s.maxHrvMs,
      }));
    return c.json({ unit: 'ms', count: samples.length, samples });
  });

  // --- Settings (scoped per user) ---

  app.get('/api/settings', (c) => {
    const userId = c.get('userId');
    return c.json({
      profile: db.getUserProfile(userId, config.syncIntervalMinutes),
      timeZone: config.timeZone,
      authRequired: auth.isAuthRequired(),
    });
  });

  app.put('/api/settings', async (c) => {
    const userId = c.get('userId');
    const parsedBody = await readJsonObject(c);
    if (!parsedBody.ok) {
      return c.json({ error: 'Invalid settings payload.' }, 400);
    }
    const prevProfile = db.getUserProfile(userId, config.syncIntervalMinutes);
    const updated = db.saveUserProfile(parsedBody.data, userId, config.syncIntervalMinutes);
    scheduler.updateInterval(updated.syncIntervalMinutes);
    const locChanged =
      updated.weatherHeatAdjust &&
      updated.weatherLat != null &&
      updated.weatherLon != null &&
      (!prevProfile.weatherHeatAdjust ||
        updated.weatherLat !== prevProfile.weatherLat ||
        updated.weatherLon !== prevProfile.weatherLon);
    if (locChanged) {
      await scheduler.enrichWorkoutWeather(userId).catch(() => undefined);
    }
    return c.json({ ok: true, profile: updated });
  });
}
