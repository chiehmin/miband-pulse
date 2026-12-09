import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { serveStatic } from '@hono/node-server/serve-static';
import { AppConfig } from './config.js';
import { BearerAuthManager, extractBearerFromHeader } from './auth/bearer.js';
import {
  buildBrowserLoginUrl,
  completeFromCallbackUrl,
  discoverRegion,
  loginWithPassword,
  sendEmailOtp,
  verifyEmailOtp,
} from './miclient/auth.js';
import { formatDateInTz } from './miclient/parsers.js';
import { miHealthHost } from './miclient/types.js';
import { PulseDatabase } from './storage/db.js';
import { SyncScheduler } from './sync/scheduler.js';
import { buildDailyOverview, buildTrends } from './analytics/dashboard.js';

export interface CreateAppContext {
  config: AppConfig;
  db: PulseDatabase;
  auth: BearerAuthManager;
  scheduler: SyncScheduler;
  staticWebDir?: string;
}

export function createApp(ctx: CreateAppContext): Hono {
  const { config, db, auth, scheduler, staticWebDir } = ctx;
  const app = new Hono();

  // CORS configuration for decoupled PWA frontends (e.g. GitHub Pages -> user backend)
  const allowedOrigins = config.corsOrigin
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  app.use(
    '/api/*',
    cors({
      origin: (origin) => {
        if (allowedOrigins.includes('*')) return origin || '*';
        if (origin && allowedOrigins.includes(origin)) return origin;
        return '';
      },
      allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization'],
      maxAge: 86400,
    }),
  );

  // Public health check & server auth probe
  app.get('/api/health', (c) => {
    return c.json({
      ok: true,
      service: 'miband-pulse',
      version: '0.1.0',
      authRequired: auth.isAuthRequired(),
      hasPasswordAuth: auth.hasPasswordAuth(),
      timeZone: config.timeZone,
    });
  });

  app.get('/api/auth/ping', (c) => {
    const token = extractBearerFromHeader(c.req.header('Authorization'));
    const authenticated = auth.verifyBearerToken(token);
    return c.json({
      ok: true,
      service: 'miband-pulse',
      authRequired: auth.isAuthRequired(),
      hasPasswordAuth: auth.hasPasswordAuth(),
      authenticated,
    });
  });

  app.post('/api/auth/login', async (c) => {
    if (!auth.isAuthRequired()) {
      return c.json({ ok: true, authRequired: false, token: '' });
    }

    const clientKey =
      c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
      c.req.header('x-real-ip') ||
      'local';
    const limit = auth.checkRateLimit(clientKey);
    if (!limit.allowed) {
      return c.json(
        { error: `Too many failed attempts. Retry in ${limit.retryAfterSec}s.` },
        429,
      );
    }

    const body = (await c.req.json().catch(() => ({}))) as { password?: string; token?: string };

    // Support direct static access token verification as well
    if (body.token && auth.verifyBearerToken(body.token)) {
      auth.clearAttempts(clientKey);
      return c.json({ ok: true, token: body.token.trim(), expiresAt: null });
    }

    if (body.password && auth.verifyPassword(body.password)) {
      auth.clearAttempts(clientKey);
      const issued = auth.issueSessionToken();
      return c.json({ ok: true, token: issued.token, expiresAt: issued.expiresAt });
    }

    auth.recordFailedAttempt(clientKey);
    return c.json({ error: 'Invalid password or access token.' }, 401);
  });

  // Protect all remaining /api/* endpoints with Bearer authentication
  app.use('/api/*', async (c, next) => {
    const p = c.req.path;
    if (p === '/api/health' || p === '/api/auth/ping' || p === '/api/auth/login') {
      return next();
    }
    const token = extractBearerFromHeader(c.req.header('Authorization'));
    if (!auth.verifyBearerToken(token)) {
      return c.json({ error: 'Unauthorized. Provide a valid Bearer token.' }, 401);
    }
    return next();
  });

  // --- Mi Account Management ---

  app.get('/api/mi/status', (c) => {
    const creds = db.loadMiCredentials();
    const syncStatus = db.getSyncStatus();
    const { url: browserLoginUrl } = buildBrowserLoginUrl(db.getStableDeviceId() ?? undefined);
    return c.json({
      connected: creds !== null,
      userId: creds?.userId ?? null,
      region: creds?.region ?? null,
      healthHost: creds ? miHealthHost(creds.region) : null,
      browserLoginUrl,
      syncing: scheduler.isSyncing(),
      syncStatus,
    });
  });

  app.post('/api/mi/login/callback', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { callbackUrl?: string };
    if (!body.callbackUrl?.trim()) {
      return c.json({ error: 'callbackUrl is required.' }, 400);
    }
    try {
      const creds = await completeFromCallbackUrl(body.callbackUrl);
      const region = await discoverRegion(creds);
      const saved = { ...creds, region };
      db.saveMiCredentials(saved);
      // Kick off an initial 60-day backfill in the background
      void scheduler.syncNow(60).catch((err) => {
        console.error('[MiBand Pulse] Initial sync failed:', (err as Error).message);
      });
      return c.json({
        ok: true,
        userId: saved.userId,
        region: saved.region,
        healthHost: miHealthHost(saved.region),
      });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.post('/api/mi/login/password', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      email?: string;
      password?: string;
      challengeId?: string;
      captchaCode?: string;
    };

    if (!body.challengeId && (!body.email?.trim() || !body.password)) {
      return c.json({ error: 'Email/phone and password are required.' }, 400);
    }

    try {
      const outcome = await loginWithPassword(
        body.email ?? '',
        body.password ?? '',
        db.getStableDeviceId() ?? undefined,
        body.challengeId && body.captchaCode
          ? { challengeId: body.challengeId, code: body.captchaCode }
          : undefined,
      );

      if (outcome.status === 'challenge') {
        return c.json({ ok: false, challenge: outcome.challenge }, 202);
      }

      const region = await discoverRegion(outcome.credentials);
      const saved = { ...outcome.credentials, region };
      db.saveMiCredentials(saved);
      void scheduler.syncNow(60).catch((err) => {
        console.error('[MiBand Pulse] Initial sync failed:', (err as Error).message);
      });
      return c.json({
        ok: true,
        userId: saved.userId,
        region: saved.region,
        healthHost: miHealthHost(saved.region),
      });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.post('/api/mi/login/otp', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      challengeId?: string;
      code?: string;
    };
    if (!body.challengeId?.trim() || !body.code?.trim()) {
      return c.json({ error: 'challengeId and code are required.' }, 400);
    }
    try {
      const creds = await verifyEmailOtp(body.challengeId.trim(), body.code.trim());
      const region = await discoverRegion(creds);
      const saved = { ...creds, region };
      db.saveMiCredentials(saved);
      void scheduler.syncNow(60).catch((err) => {
        console.error('[MiBand Pulse] Initial sync failed:', (err as Error).message);
      });
      return c.json({
        ok: true,
        userId: saved.userId,
        region: saved.region,
        healthHost: miHealthHost(saved.region),
      });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.post('/api/mi/login/otp/resend', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { challengeId?: string };
    if (!body.challengeId?.trim()) {
      return c.json({ error: 'challengeId is required.' }, 400);
    }
    try {
      const result = await sendEmailOtp(body.challengeId.trim());
      return c.json({ ok: true, maskedTarget: result.maskedTarget });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.post('/api/mi/logout', (c) => {
    db.clearMiCredentials();
    return c.json({ ok: true });
  });

  // --- Sync ---

  app.post('/api/sync/now', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { days?: number };
    const days = typeof body.days === 'number' ? body.days : 7;
    try {
      const result = await scheduler.syncNow(days);
      return c.json({ ok: true, result, syncStatus: db.getSyncStatus() });
    } catch (err) {
      return c.json({ error: (err as Error).message, syncStatus: db.getSyncStatus() }, 400);
    }
  });

  // --- Dashboard & Analytics ---

  app.get('/api/dashboard/today', (c) => {
    const today = formatDateInTz(Math.floor(Date.now() / 1000), config.timeZone);
    const overview = buildDailyOverview(db, today, config.timeZone);
    return c.json({
      ...overview,
      miConnected: db.loadMiCredentials() !== null,
      syncStatus: db.getSyncStatus(),
      syncing: scheduler.isSyncing(),
    });
  });

  app.get('/api/dashboard/day/:date', (c) => {
    const date = c.req.param('date');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return c.json({ error: 'Invalid date format. Expected YYYY-MM-DD.' }, 400);
    }
    const overview = buildDailyOverview(db, date, config.timeZone);
    return c.json(overview);
  });

  app.get('/api/dashboard/trends', (c) => {
    const days = Number(c.req.query('days') ?? 30) || 30;
    const today = formatDateInTz(Math.floor(Date.now() / 1000), config.timeZone);
    return c.json(buildTrends(db, days, today));
  });

  // --- Optional iOS Shortcuts HRV Export Endpoint ---

  app.get('/api/export/hrv', (c) => {
    const days = Math.min(90, Math.max(1, Number(c.req.query('days') ?? 7) || 7));
    const endDate = formatDateInTz(Math.floor(Date.now() / 1000), config.timeZone);
    const startSec = Math.floor(Date.now() / 1000) - days * 86400;
    const startDate = formatDateInTz(startSec, config.timeZone);
    const sessions = db.getSleepSessionsByDateRange(startDate, endDate);
    const samples = sessions
      .filter((s) => s.avgHrvMs != null)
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

  // --- Settings ---

  app.get('/api/settings', (c) => {
    return c.json({
      profile: db.getUserProfile(),
      timeZone: config.timeZone,
      authRequired: auth.isAuthRequired(),
    });
  });

  app.put('/api/settings', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const updated = db.saveUserProfile(body);
    scheduler.updateInterval(updated.syncIntervalMinutes);
    return c.json({ ok: true, profile: updated });
  });

  // --- Optional Same-Origin Static PWA Hosting (All-in-One mode) ---
  if (staticWebDir && fs.existsSync(staticWebDir)) {
    const relRoot = path.relative(process.cwd(), staticWebDir) || '.';
    app.use('/*', serveStatic({ root: relRoot }));
    app.get('*', (c) => {
      const indexHtml = path.join(staticWebDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        return c.html(fs.readFileSync(indexHtml, 'utf8'));
      }
      return c.text('Not Found', 404);
    });
  }

  return app;
}
