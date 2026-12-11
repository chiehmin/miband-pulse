import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { serveStatic } from '@hono/node-server/serve-static';
import { AppConfig } from './config.js';
import { BearerAuthManager, extractBearerFromHeader } from './auth/bearer.js';
import { hashPassword } from './auth/password.js';
import {
  ALL_MI_REGIONS,
  buildDailyOverview,
  buildTrends,
  discoverRegion,
  formatDateInTz,
  loginWithPassword,
  miHealthHost,
  resolveWearableModelName,
  sendEmailOtp,
  verifyEmailOtp,
} from '@miband-pulse/core';
import {
  DEFAULT_USER_ID,
  PulseDatabase,
  StoredUserRow,
  UserRecord,
  UserRole,
} from './storage/db.js';
import { SyncScheduler } from './sync/scheduler.js';

function resolveServiceVersion(): string {
  const fromEnv = process.env.APP_VERSION?.trim();
  if (fromEnv) return fromEnv.replace(/^v/i, '');
  try {
    const pkgPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
    if (pkg.version) return pkg.version;
  } catch {
    // Fallback below if package.json cannot be read
  }
  return '0.1.2';
}

const SERVICE_VERSION = resolveServiceVersion();

export interface CreateAppContext {
  config: AppConfig;
  db: PulseDatabase;
  auth: BearerAuthManager;
  scheduler: SyncScheduler;
  staticWebDir?: string;
}

type AppEnv = {
  Variables: {
    userId: string;
    userRole: UserRole;
  };
};

function toPublicUser(user: StoredUserRow): UserRecord {
  const { passwordHash: _omit, ...pub } = user;
  return pub;
}

export function createApp(ctx: CreateAppContext): Hono<AppEnv> {
  const { config, db, auth, scheduler, staticWebDir } = ctx;
  const app = new Hono<AppEnv>();
  const challengeOwners = new Map<string, string>();

  // Optional CORS headers for cross-origin API access (same-origin PWA requires none)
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
    const userCount = db.countUsers();
    return c.json({
      ok: true,
      service: 'miband-pulse',
      version: SERVICE_VERSION,
      authRequired: auth.isAuthRequired(),
      hasPasswordAuth: auth.hasPasswordAuth(),
      multiUser: userCount > 1,
      userCount,
      timeZone: config.timeZone,
    });
  });

  app.get('/api/auth/ping', (c) => {
    const token = extractBearerFromHeader(c.req.header('Authorization'));
    const resolved = auth.resolveToken(token);
    const activeUser = resolved ? db.getUserById(resolved.userId) : null;
    const userCount = db.countUsers();
    return c.json({
      ok: true,
      service: 'miband-pulse',
      authRequired: auth.isAuthRequired(),
      hasPasswordAuth: auth.hasPasswordAuth(),
      authenticated: resolved !== null,
      multiUser: userCount > 1,
      userCount,
      user: activeUser ? toPublicUser(activeUser) : null,
    });
  });

  app.post('/api/auth/login', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      username?: string;
      password?: string;
      token?: string;
    };

    if (!auth.isAuthRequired()) {
      const requested = body.username?.trim()
        ? db.getUserByUsername(body.username.trim())
        : db.getUserById(DEFAULT_USER_ID);
      if (!requested) {
        return c.json({ error: 'User not found.' }, 404);
      }
      const issued = auth.issueSessionToken(requested);
      return c.json({
        ok: true,
        authRequired: false,
        token: issued.token,
        expiresAt: issued.expiresAt,
        user: toPublicUser(requested),
      });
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

    // Support direct static/personal access token verification
    if (body.token) {
      const resolved = auth.resolveToken(body.token);
      if (resolved) {
        auth.clearAttempts(clientKey);
        const userRow = db.getUserById(resolved.userId);
        return c.json({
          ok: true,
          token: body.token.trim(),
          expiresAt: null,
          user: userRow ? toPublicUser(userRow) : null,
        });
      }
    }

    if (body.password) {
      const authenticated = auth.authenticateUser(body.username, body.password);
      if (authenticated) {
        auth.clearAttempts(clientKey);
        const issued = auth.issueSessionToken(authenticated);
        return c.json({
          ok: true,
          token: issued.token,
          expiresAt: issued.expiresAt,
          user: toPublicUser(authenticated),
        });
      }
    }

    auth.recordFailedAttempt(clientKey);
    return c.json({ error: 'Invalid username, password, or access token.' }, 401);
  });

  // Protect all remaining /api/* endpoints with Bearer authentication
  app.use('/api/*', async (c, next) => {
    const p = c.req.path;
    if (p === '/api/health' || p === '/api/auth/ping' || p === '/api/auth/login') {
      return next();
    }
    const token = extractBearerFromHeader(c.req.header('Authorization'));
    const resolved = auth.resolveToken(token);
    if (!resolved) {
      return c.json({ error: 'Unauthorized. Provide a valid Bearer token.' }, 401);
    }
    c.set('userId', resolved.userId);
    c.set('userRole', resolved.role);
    return next();
  });

  // --- Open-Mode User Switching ---

  app.post('/api/auth/switch', async (c) => {
    if (auth.isAuthRequired()) {
      return c.json(
        { error: 'Direct switching is disabled when authentication is enabled. Sign out first.' },
        403,
      );
    }
    const body = (await c.req.json().catch(() => ({}))) as { userId?: string };
    const targetId = body.userId?.trim();
    if (!targetId) {
      return c.json({ error: 'userId is required.' }, 400);
    }
    const target = db.getUserById(targetId);
    if (!target) {
      return c.json({ error: 'User not found.' }, 404);
    }
    const issued = auth.issueSessionToken(target);
    return c.json({
      ok: true,
      token: issued.token,
      expiresAt: issued.expiresAt,
      user: toPublicUser(target),
    });
  });

  // --- Anonymous usage analytics: instance-wide heartbeat claims ---

  app.post('/api/telemetry/claim', (c) => {
    const day = formatDateInTz(Math.floor(Date.now() / 1000), config.timeZone);
    const instance = db.getInstanceInfo();
    const claims = db.getPendingTelemetryPeriods({ day, month: day.slice(0, 7) });
    return c.json({
      ok: true,
      instanceId: instance.id,
      instanceCreatedAt: instance.createdAt,
      claims,
    });
  });

  app.post('/api/telemetry/ack', async (c) => {
    const day = formatDateInTz(Math.floor(Date.now() / 1000), config.timeZone);
    const body = (await c.req.json().catch(() => ({}))) as {
      install?: boolean;
      daily?: boolean;
      monthly?: boolean;
    };
    db.ackTelemetryPeriods(
      { day, month: day.slice(0, 7) },
      {
        install: Boolean(body.install),
        daily: Boolean(body.daily),
        monthly: Boolean(body.monthly),
      },
    );
    return c.json({ ok: true });
  });

  // --- Account Self-Service ---

  app.get('/api/account', (c) => {
    const userId = c.get('userId');
    const user = db.getUserById(userId);
    if (!user) {
      return c.json({ error: 'User not found.' }, 404);
    }
    return c.json({
      user: toPublicUser(user),
      personalApiToken: db.getOrCreatePersonalApiToken(userId),
      authRequired: auth.isAuthRequired(),
    });
  });

  app.put('/api/account', async (c) => {
    const userId = c.get('userId');
    const user = db.getUserById(userId);
    if (!user) {
      return c.json({ error: 'User not found.' }, 404);
    }

    const body = (await c.req.json().catch(() => ({}))) as {
      displayName?: string;
      username?: string;
      currentPassword?: string;
      newPassword?: string;
    };

    let nextPasswordHash: string | undefined;
    if (body.newPassword !== undefined && body.newPassword !== '') {
      if (typeof body.newPassword !== 'string' || body.newPassword.length < 4) {
        return c.json({ error: 'Password must be at least 4 characters.' }, 400);
      }
      const needsCurrentCheck =
        auth.isAuthRequired() &&
        (Boolean(user.passwordHash) || (user.id === DEFAULT_USER_ID && auth.hasEnvPassword()));
      if (
        needsCurrentCheck &&
        !auth.verifyCurrentPasswordForUser(user, body.currentPassword ?? '')
      ) {
        return c.json({ error: 'Current password is incorrect.' }, 403);
      }
      nextPasswordHash = hashPassword(body.newPassword);
    }

    try {
      db.updateUser(userId, {
        ...(body.displayName !== undefined ? { displayName: body.displayName } : {}),
        ...(body.username !== undefined ? { username: body.username } : {}),
        ...(nextPasswordHash !== undefined ? { passwordHash: nextPasswordHash } : {}),
      });
      const updated = db.getUserById(userId)!;
      const issued = nextPasswordHash !== undefined ? auth.issueSessionToken(updated) : null;
      return c.json({
        ok: true,
        user: toPublicUser(updated),
        ...(issued ? { token: issued.token, expiresAt: issued.expiresAt } : {}),
      });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.post('/api/account/token/rotate', (c) => {
    const userId = c.get('userId');
    const personalApiToken = db.rotatePersonalApiToken(userId);
    return c.json({ ok: true, personalApiToken });
  });

  // --- Family Member Management (Admin CRUD, Read allowed in Open Mode) ---

  app.get('/api/users', (c) => {
    const role = c.get('userRole');
    if (role !== 'admin' && auth.isAuthRequired()) {
      return c.json({ error: 'Admin permission required.' }, 403);
    }
    const users = db.listUsers().map((u) => {
      const creds = db.loadMiCredentials(u.id);
      const syncStatus = db.getSyncStatus(u.id);
      return {
        ...u,
        miConnected: creds !== null,
        lastSyncAt: syncStatus.lastSyncAt,
      };
    });
    return c.json({ users });
  });

  app.post('/api/users', async (c) => {
    if (c.get('userRole') !== 'admin') {
      return c.json({ error: 'Admin permission required.' }, 403);
    }
    const body = (await c.req.json().catch(() => ({}))) as {
      username?: string;
      displayName?: string;
      password?: string;
      role?: UserRole;
    };

    const rawPassword = body.password ?? '';
    if (auth.isAuthRequired() && rawPassword.length < 4) {
      return c.json({ error: 'Password must be at least 4 characters.' }, 400);
    }
    if (rawPassword && rawPassword.length < 4) {
      return c.json({ error: 'Password must be at least 4 characters.' }, 400);
    }
    if (rawPassword && !auth.isAuthRequired()) {
      const adminRow = db.getUserById(c.get('userId'));
      if (!adminRow?.passwordHash && !auth.hasEnvPassword()) {
        return c.json(
          {
            error:
              'Set a password on your own Admin account first (or configure API_AUTH_PASSWORD) before setting passwords on family members.',
          },
          400,
        );
      }
    }

    try {
      const created = db.createUser({
        username: body.username ?? '',
        displayName: body.displayName ?? '',
        passwordHash: rawPassword ? hashPassword(rawPassword) : null,
        role: body.role === 'admin' ? 'admin' : 'member',
      });
      return c.json({ ok: true, user: created }, 201);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.put('/api/users/:id', async (c) => {
    if (c.get('userRole') !== 'admin') {
      return c.json({ error: 'Admin permission required.' }, 403);
    }
    const userId = c.get('userId');
    const targetId = c.req.param('id');
    const body = (await c.req.json().catch(() => ({}))) as {
      username?: string;
      displayName?: string;
      password?: string;
      role?: UserRole;
    };

    let passwordHash: string | undefined;
    if (body.password !== undefined && body.password !== '') {
      if (typeof body.password !== 'string' || body.password.length < 4) {
        return c.json({ error: 'Password must be at least 4 characters.' }, 400);
      }
      if (!auth.isAuthRequired() && targetId !== userId) {
        const adminRow = db.getUserById(userId);
        if (!adminRow?.passwordHash && !auth.hasEnvPassword()) {
          return c.json(
            {
              error:
                'Set a password on your own Admin account first (or configure API_AUTH_PASSWORD) before setting passwords on family members.',
            },
            400,
          );
        }
      }
      passwordHash = hashPassword(body.password);
    }

    try {
      const updated = db.updateUser(targetId, {
        ...(body.username !== undefined ? { username: body.username } : {}),
        ...(body.displayName !== undefined ? { displayName: body.displayName } : {}),
        ...(body.role !== undefined ? { role: body.role } : {}),
        ...(passwordHash !== undefined ? { passwordHash } : {}),
      });
      const updatedRow = targetId === userId && passwordHash !== undefined ? db.getUserById(targetId) : null;
      const issued = updatedRow ? auth.issueSessionToken(updatedRow) : null;
      return c.json({
        ok: true,
        user: updated,
        ...(issued ? { token: issued.token, expiresAt: issued.expiresAt } : {}),
      });
    } catch (err) {
      const message = (err as Error).message;
      return c.json({ error: message }, message === 'User not found.' ? 404 : 400);
    }
  });

  app.delete('/api/users/:id', (c) => {
    if (c.get('userRole') !== 'admin') {
      return c.json({ error: 'Admin permission required.' }, 403);
    }
    const userId = c.get('userId');
    const targetId = c.req.param('id');
    if (targetId === userId) {
      return c.json({ error: 'Cannot delete the currently signed-in account.' }, 400);
    }
    try {
      const deleted = db.deleteUser(targetId);
      if (!deleted) {
        return c.json({ error: 'User not found.' }, 404);
      }
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  // --- Mi Account Management (scoped per user) ---

  app.get('/api/mi/status', (c) => {
    const userId = c.get('userId');
    const creds = db.loadMiCredentials(userId);
    const syncStatus = db.getSyncStatus(userId);
    return c.json({
      connected: creds !== null,
      userId: creds?.userId ?? null,
      region: creds?.region ?? null,
      healthHost: creds ? miHealthHost(creds.region) : null,
      deviceModelName: resolveWearableModelName(syncStatus.deviceModel),
      syncing: scheduler.isSyncing(userId),
      syncStatus,
    });
  });

  app.put('/api/mi/region', (c) => {
    const userId = c.get('userId');
    return c.req
      .json()
      .catch(() => ({}))
      .then((raw) => {
        const body = raw as { region?: string };
        const creds = db.loadMiCredentials(userId);
        if (!creds) {
          return c.json({ error: 'Mi Fitness account is not connected.' }, 400);
        }
        const region = (body.region ?? '').trim().toLowerCase();
        if (!(ALL_MI_REGIONS as readonly string[]).includes(region)) {
          return c.json(
            { error: `Invalid region. Expected one of: ${ALL_MI_REGIONS.join(', ')}` },
            400,
          );
        }
        const updated = { ...creds, region };
        db.saveMiCredentials(updated, userId);
        return c.json({
          ok: true,
          region: updated.region,
          healthHost: miHealthHost(updated.region),
        });
      });
  });

  app.post('/api/mi/login/password', async (c) => {
    const userId = c.get('userId');
    const body = (await c.req.json().catch(() => ({}))) as {
      email?: string;
      password?: string;
      challengeId?: string;
      captchaCode?: string;
    };

    if (!body.challengeId && (!body.email?.trim() || !body.password)) {
      return c.json({ error: 'Email/phone and password are required.' }, 400);
    }

    if (body.challengeId) {
      const owner = challengeOwners.get(body.challengeId.trim());
      if (owner && owner !== userId) {
        return c.json({ error: 'Challenge does not belong to the active user.' }, 403);
      }
    }

    try {
      const outcome = await loginWithPassword(
        body.email ?? '',
        body.password ?? '',
        db.getStableDeviceId(userId) ?? undefined,
        body.challengeId && body.captchaCode
          ? { challengeId: body.challengeId, code: body.captchaCode }
          : undefined,
      );

      if (body.challengeId) {
        challengeOwners.delete(body.challengeId.trim());
      }

      if (outcome.status === 'challenge') {
        challengeOwners.set(outcome.challenge.challengeId, userId);
        return c.json({ ok: false, challenge: outcome.challenge }, 202);
      }

      const region = await discoverRegion(outcome.credentials);
      const saved = { ...outcome.credentials, region };
      db.saveMiCredentials(saved, userId);
      void scheduler.syncNow(60, userId).catch((err) => {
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
    const userId = c.get('userId');
    const body = (await c.req.json().catch(() => ({}))) as {
      challengeId?: string;
      code?: string;
    };
    if (!body.challengeId?.trim() || !body.code?.trim()) {
      return c.json({ error: 'challengeId and code are required.' }, 400);
    }
    const challengeId = body.challengeId.trim();
    const owner = challengeOwners.get(challengeId);
    if (owner && owner !== userId) {
      return c.json({ error: 'Challenge does not belong to the active user.' }, 403);
    }
    try {
      const creds = await verifyEmailOtp(challengeId, body.code.trim());
      challengeOwners.delete(challengeId);
      const region = await discoverRegion(creds);
      const saved = { ...creds, region };
      db.saveMiCredentials(saved, userId);
      void scheduler.syncNow(60, userId).catch((err) => {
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
    const userId = c.get('userId');
    const body = (await c.req.json().catch(() => ({}))) as { challengeId?: string };
    if (!body.challengeId?.trim()) {
      return c.json({ error: 'challengeId is required.' }, 400);
    }
    const challengeId = body.challengeId.trim();
    const owner = challengeOwners.get(challengeId);
    if (owner && owner !== userId) {
      return c.json({ error: 'Challenge does not belong to the active user.' }, 403);
    }
    try {
      const result = await sendEmailOtp(challengeId);
      return c.json({ ok: true, maskedTarget: result.maskedTarget });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.post('/api/mi/logout', (c) => {
    const userId = c.get('userId');
    db.clearMiCredentials(userId);
    return c.json({ ok: true });
  });

  // --- Sync (scoped per user) ---

  app.post('/api/sync/now', async (c) => {
    const userId = c.get('userId');
    const body = (await c.req.json().catch(() => ({}))) as { days?: number; incremental?: boolean };
    const days = typeof body.days === 'number' ? body.days : 7;
    const incremental = typeof body.incremental === 'boolean' ? body.incremental : days <= 7;
    try {
      const result = await scheduler.syncNow(days, userId, { incremental });
      return c.json({ ok: true, result, syncStatus: db.getSyncStatus(userId) });
    } catch (err) {
      return c.json(
        { error: (err as Error).message, syncStatus: db.getSyncStatus(userId) },
        400,
      );
    }
  });

  // --- Dashboard & Analytics (scoped per user) ---

  app.get('/api/dashboard/today', (c) => {
    const userId = c.get('userId');
    const today = formatDateInTz(Math.floor(Date.now() / 1000), config.timeZone);
    const overview = buildDailyOverview(db, today, config.timeZone, userId);
    return c.json({
      ...overview,
      miConnected: db.loadMiCredentials(userId) !== null,
      syncStatus: db.getSyncStatus(userId),
      syncing: scheduler.isSyncing(userId),
    });
  });

  app.get('/api/dashboard/day/:date', (c) => {
    const userId = c.get('userId');
    const date = c.req.param('date');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return c.json({ error: 'Invalid date format. Expected YYYY-MM-DD.' }, 400);
    }
    const overview = buildDailyOverview(db, date, config.timeZone, userId);
    return c.json(overview);
  });

  app.get('/api/dashboard/trends', (c) => {
    const userId = c.get('userId');
    const days = Number(c.req.query('days') ?? 30) || 30;
    const today = formatDateInTz(Math.floor(Date.now() / 1000), config.timeZone);
    return c.json(buildTrends(db, days, today, userId, config.timeZone));
  });

  // --- Optional iOS Shortcuts HRV Export Endpoint (scoped per user) ---

  app.get('/api/export/hrv', (c) => {
    const userId = c.get('userId');
    const days = Math.min(90, Math.max(1, Number(c.req.query('days') ?? 7) || 7));
    const endDate = formatDateInTz(Math.floor(Date.now() / 1000), config.timeZone);
    const startSec = Math.floor(Date.now() / 1000) - days * 86400;
    const startDate = formatDateInTz(startSec, config.timeZone);
    const sessions = db.getSleepSessionsByDateRange(startDate, endDate, userId);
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

  // --- Settings (scoped per user) ---

  app.get('/api/settings', (c) => {
    const userId = c.get('userId');
    return c.json({
      profile: db.getUserProfile(userId),
      timeZone: config.timeZone,
      authRequired: auth.isAuthRequired(),
    });
  });

  app.put('/api/settings', async (c) => {
    const userId = c.get('userId');
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const updated = db.saveUserProfile(body, userId);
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
