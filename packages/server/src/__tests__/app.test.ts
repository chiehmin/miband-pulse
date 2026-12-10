import crypto from 'node:crypto';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { BearerAuthManager } from '../auth/bearer.js';
import { AppConfig } from '../config.js';
import { PulseDatabase } from '../storage/db.js';
import { SyncScheduler } from '../sync/scheduler.js';

function createTestServer(password = 'super-secret-pass', staticToken = 'static-tok-123') {
  const key = crypto.randomBytes(32);
  const db = new PulseDatabase(':memory:', key);
  const config: AppConfig = {
    port: 3000,
    host: '127.0.0.1',
    dataDir: '/tmp',
    timeZone: 'Asia/Taipei',
    apiAuthPassword: password,
    apiAccessToken: staticToken,
    appSecret: '',
    corsOrigin: 'https://example.com',
    syncIntervalMinutes: 0,
  };
  const auth = new BearerAuthManager({
    password,
    staticAccessToken: staticToken,
    signingKey: key,
    db,
  });
  const scheduler = new SyncScheduler(db, config.timeZone, 0);
  const app = createApp({ config, db, auth, scheduler });
  return { app, db };
}

describe('Hono API, Bearer Auth & CORS', () => {
  it('enforces Bearer auth, issues session token on login, and sets CORS headers', async () => {
    const { app, db } = createTestServer();

    // CORS preflight for optional cross-origin API access
    const preflight = await app.request('/api/dashboard/today', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://example.com',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'Authorization',
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(
      'https://example.com',
    );

    // Unauthenticated call returns 401
    const unauth = await app.request('/api/dashboard/today');
    expect(unauth.status).toBe(401);

    // Wrong password returns 401
    const badLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'wrong' }),
    });
    expect(badLogin.status).toBe(401);

    // Valid password returns Bearer session token
    const goodLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'super-secret-pass' }),
    });
    expect(goodLogin.status).toBe(200);
    const { token } = (await goodLogin.json()) as { token: string };
    expect(token.startsWith('mp_')).toBe(true);

    // Authenticated dashboard call succeeds
    const dash = await app.request('/api/dashboard/today', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(dash.status).toBe(200);
    const body = (await dash.json()) as { date: string; miConnected: boolean };
    expect(body.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(body.miConnected).toBe(false);

    // Static access token works on HRV export endpoint (iOS Shortcuts)
    const exp = await app.request('/api/export/hrv?days=7', {
      headers: { Authorization: 'Bearer static-tok-123' },
    });
    expect(exp.status).toBe(200);
    const expJson = (await exp.json()) as { unit: string; samples: unknown[] };
    expect(expJson.unit).toBe('ms');

    // Public health endpoint reports package.json version dynamically
    const health = await app.request('/api/health');
    expect(health.status).toBe(200);
    const healthJson = (await health.json()) as { ok: boolean; version: string };
    const serverPkg = JSON.parse(
      fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as { version: string };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.version).toBe(serverPkg.version);

    db.close();
  });
});
