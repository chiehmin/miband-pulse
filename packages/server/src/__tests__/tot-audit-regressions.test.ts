import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { BearerAuthManager } from '../auth/bearer.js';
import { hashPasswordAsync } from '../auth/password.js';
import type { AppConfig } from '../config.js';
import { ResponseCache } from '../http/cache.js';
import { PulseDatabase } from '../storage/db.js';
import { SyncScheduler } from '../sync/scheduler.js';

function createConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    port: 0,
    host: '127.0.0.1',
    dataDir: ':memory:',
    timeZone: 'Asia/Taipei',
    apiAuthPassword: '',
    apiAccessToken: '',
    appSecret: 'tot-regression-secret',
    corsOrigin: '',
    trustProxy: false,
    syncIntervalMinutes: 0,
    ...overrides,
  };
}

describe('ToT audit regressions — Server rate limit TOCTOU, cache TZ, session & Mi login races', () => {
  const openDbs: PulseDatabase[] = [];
  const openSchedulers: SyncScheduler[] = [];

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    while (openSchedulers.length > 0) {
      const s = openSchedulers.pop();
      s?.stop();
      s?.invalidateAllSyncs();
    }
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  function setup(overrides: Partial<AppConfig> = {}) {
    const key = crypto.createHash('sha256').update('tot-regression-key').digest();
    const db = new PulseDatabase(':memory:', key);
    openDbs.push(db);
    const config = createConfig(overrides);
    const auth = new BearerAuthManager({
      password: config.apiAuthPassword,
      staticAccessToken: config.apiAccessToken,
      signingKey: key,
      db,
    });
    const scheduler = new SyncScheduler(db, config.timeZone, config.syncIntervalMinutes);
    openSchedulers.push(scheduler);
    const app = createApp({ config, db, auth, scheduler });
    return { config, db, auth, scheduler, app };
  }

  it('P0-3: blocks concurrent brute-force login burst atomically (25 parallel requests -> 10x401, 15x429)', async () => {
    const { db, app } = setup();
    const hash = await hashPasswordAsync('real-strong-password');
    db.updateUser('default', { passwordHash: hash });

    const responses = await Promise.all(
      Array.from({ length: 25 }, () =>
        app.request('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'admin', password: 'wrong-password' }),
        }),
      ),
    );
    const statuses = responses.map((r) => r.status);
    expect(statuses.filter((s) => s === 401)).toHaveLength(10);
    expect(statuses.filter((s) => s === 429)).toHaveLength(15);
  });

  it('P0-3: blocks concurrent wrong current-password burst on PUT /api/account', async () => {
    const { db, auth, app } = setup();
    const hash = await hashPasswordAsync('correct-pass');
    db.updateUser('default', { passwordHash: hash });
    const admin = db.getUserById('default')!;
    const { token } = auth.issueSessionToken(admin);

    const responses = await Promise.all(
      Array.from({ length: 15 }, () =>
        app.request('/api/account', {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ currentPassword: 'wrong', newPassword: 'new-password-123' }),
        }),
      ),
    );
    const statuses = responses.map((r) => r.status);
    expect(statuses.filter((s) => s === 403)).toHaveLength(10);
    expect(statuses.filter((s) => s === 429)).toHaveLength(5);
  });

  it('P2: returns actual expiresAt when authenticating POST /api/auth/login with an existing mp_* session token', async () => {
    const { db, auth, app } = setup({ apiAuthPassword: 'secret-password' });
    const admin = db.getUserById('default')!;
    const issued = auth.issueSessionToken(admin);

    const res = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: issued.token }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { expiresAt: number | null };
    expect(body.expiresAt).toBe(issued.expiresAt);
  });

  it('P1-5: switches /api/dashboard/today ETag on local hour boundary in half-hour timezone (Asia/Kolkata)', async () => {
    vi.useFakeTimers();
    // 19:59 IST = 14:29 UTC
    vi.setSystemTime(new Date('2026-12-14T14:29:00Z'));
    const { app } = setup({ timeZone: 'Asia/Kolkata' });

    const res1959 = await app.request('/api/dashboard/today');
    expect(res1959.status).toBe(200);
    const etag1959 = res1959.headers.get('etag');

    // 20:01 IST = 14:31 UTC (still UTC hour 14, but local hour rolled from 19 -> 20)
    vi.setSystemTime(new Date('2026-12-14T14:31:00Z'));
    const res2001 = await app.request('/api/dashboard/today');
    expect(res2001.status).toBe(200);
    const etag2001 = res2001.headers.get('etag');

    expect(etag1959).toBeTruthy();
    expect(etag2001).toBeTruthy();
    expect(etag2001).not.toBe(etag1959);
  });

  it('P1-7 & P2: SyncScheduler.start() no-ops during shutdown, DELETE /api/users/:id updates scheduler, and ResponseCache evicts stale slotKey', async () => {
    const { db, scheduler, app } = setup({ syncIntervalMinutes: 0 });
    const member = db.createUser({ username: 'bob', displayName: 'Bob', role: 'member' });
    db.saveUserProfile({ syncIntervalMinutes: 30 }, member.id, 0);
    scheduler.updateInterval();
    const updateSpy = vi.spyOn(scheduler, 'updateInterval');

    const delRes = await app.request(`/api/users/${member.id}`, { method: 'DELETE' });
    expect(delRes.status).toBe(200);
    expect(updateSpy).toHaveBeenCalledTimes(1);

    // Calling start() after invalidateAllSyncs() must NOT recreate a timer
    scheduler.stop();
    scheduler.invalidateAllSyncs();
    const intervalSpy = vi.spyOn(globalThis, 'setInterval');
    scheduler.start();
    expect(intervalSpy).not.toHaveBeenCalled();

    // ResponseCache evicts older hourBucket entries sharing the same slotKey for the same user
    const cache = new ResponseCache(64);
    cache.getOrCompute('today:u1:2026-12-14:19:v1:s0', 'W/"1"', 'u1', 1, () => ({ h: 19 }), 'today');
    cache.getOrCompute('today:u1:2026-12-14:20:v1:s0', 'W/"2"', 'u1', 1, () => ({ h: 20 }), 'today');
    expect(cache.size).toBe(1);
  });

  it('P1-6: completeMiLogin returns 409 when user logs out mid-discoverRegion and 404 when deleted mid-discoverRegion', async () => {
    const ssecurity = Buffer.from('server-toctou-ssecurity-key-01').toString('base64');

    const runScenario = async (interleave: 'logout' | 'delete') => {
      const { db, scheduler, app } = setup();
      const member = db.createUser({ username: `alice_${interleave}`, displayName: 'Alice', role: 'member' });

      let releaseDiscover!: () => void;
      const discoverGate = new Promise<void>((r) => {
        releaseDiscover = r;
      });
      let markDiscoverStarted!: () => void;
      const discoverStarted = new Promise<void>((r) => {
        markDiscoverStarted = r;
      });

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('/pass/serviceLogin?')) {
          return new Response(
            '&&&START&&&{"_sign":"sig","qs":"?sid=miothealth","callback":"https://sts-hlth.io.mi.com/healthapp/sts"}',
            { status: 200 },
          );
        }
        if (url.includes('/pass/serviceLoginAuth2')) {
          return new Response(
            '&&&START&&&' +
              JSON.stringify({
                code: 0,
                userId: '555666',
                ssecurity,
                nonce: 12345,
                location: 'https://sts-hlth.io.mi.com/healthapp/sts',
              }),
            {
              status: 200,
              headers: { 'set-cookie': 'passToken=pt_1; Domain=.xiaomi.com; Path=/' },
            },
          );
        }
        if (url.startsWith('https://sts-hlth.io.mi.com/healthapp/sts')) {
          return new Response('', {
            status: 302,
            headers: {
              location: 'https://sg.hlth.io.mi.com/healthapp/sts',
              'set-cookie': 'miothealth_serviceToken=svc_1; Domain=.io.mi.com; Path=/',
            },
          });
        }
        if (url.startsWith('https://sg.hlth.io.mi.com/healthapp/sts')) {
          return new Response('', { status: 200 });
        }
        // Region discovery probe — pause all concurrent probes behind the shared gate
        markDiscoverStarted();
        await discoverGate;
        return new Response('{}', { status: 200 });
      });

      try {
        const switchRes = await app.request('/api/auth/switch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userId: member.id }),
        });
        const { token: aliceToken } = (await switchRes.json()) as { token: string };

        const loginPromise = app.request('/api/mi/login/password', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${aliceToken}`,
          },
          body: JSON.stringify({ email: 'alice@example.com', password: 'pw' }),
        });

        await discoverStarted;
        if (interleave === 'logout') {
          scheduler.invalidateUserSync(member.id);
        } else {
          db.deleteUser(member.id);
        }
        releaseDiscover();

        const res = await loginPromise;
        return { res, creds: db.loadMiCredentials(member.id) };
      } finally {
        fetchSpy.mockRestore();
      }
    };

    const logoutCase = await runScenario('logout');
    expect(logoutCase.res.status).toBe(409);
    expect(logoutCase.creds).toBeNull();

    const deleteCase = await runScenario('delete');
    expect(deleteCase.res.status).toBe(404);
    expect(deleteCase.creds).toBeNull();
  });

  it('Conv-P1: member session replay or password login cannot clear IP-wide bearerAttempts rate limit', async () => {
    const { db, auth, app } = setup({ apiAccessToken: 'super-secret-admin-static-token' });
    const memberHash = await hashPasswordAsync('member-pass-123');
    const member = db.createUser({
      username: 'member1',
      displayName: 'Member',
      role: 'member',
      passwordHash: memberHash,
    });
    const memberSession = auth.issueSessionToken(db.getUserById(member.id)!);

    // Exhaust 29 failed bearer attempts from this IP
    for (let i = 0; i < 29; i++) {
      const r = await app.request('/api/auth/ping', {
        headers: { Authorization: `Bearer wrong-token-${i}` },
      });
      expect(r.status).toBe(200);
    }

    // Member replays their own session token AND signs in with password via /api/auth/login
    const replayRes = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: memberSession.token }),
    });
    expect(replayRes.status).toBe(200);

    const pwRes = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'member1', password: 'member-pass-123' }),
    });
    expect(pwRes.status).toBe(200);

    // 30th invalid bearer attempt hits limit, and 31st MUST return 429 (not reset!)
    await app.request('/api/auth/ping', {
      headers: { Authorization: 'Bearer wrong-token-30' },
    });
    const blocked = await app.request('/api/auth/ping', {
      headers: { Authorization: 'Bearer wrong-token-31' },
    });
    expect(blocked.status).toBe(429);
  });

  it('Conv-P1: GET /api/export/hrv deduplicates overlapping sleep rows and filters out-of-range HRV', async () => {
    const { db, app } = setup();
    const nowSec = Math.floor(Date.now() / 1000);
    const start1 = nowSec - 8 * 3600;
    const end1 = nowSec - 1 * 3600;
    const start2 = start1 + 60; // overlapping row from watch_night_sleep with shifted start_ts
    const startBad = nowSec - 32 * 3600;

    db.upsertSleepSessions(
      [
        {
          startTime: start1,
          endTime: end1,
          inBedStart: start1,
          inBedEnd: end1,
          durationMin: 420,
          deepMin: 100,
          lightMin: 220,
          remMin: 90,
          awakeMin: 10,
          efficiency: 97,
          stages: [],
          avgHrvMs: 64,
          minHrvMs: 48,
          maxHrvMs: 82,
          hrvAnalysisTimeSec: end1 - 1800,
          avgHr: 52,
          tzIn15Min: 32,
        },
        {
          startTime: start2,
          endTime: end1,
          inBedStart: start2,
          inBedEnd: end1,
          durationMin: 419,
          deepMin: 100,
          lightMin: 219,
          remMin: 90,
          awakeMin: 10,
          efficiency: 97,
          stages: [],
          avgHrvMs: 64,
          minHrvMs: 48,
          maxHrvMs: 82,
          hrvAnalysisTimeSec: end1 - 1800,
          avgHr: 52,
          tzIn15Min: 32,
        },
        {
          startTime: startBad,
          endTime: startBad + 7 * 3600,
          inBedStart: startBad,
          inBedEnd: startBad + 7 * 3600,
          durationMin: 420,
          deepMin: 100,
          lightMin: 220,
          remMin: 90,
          awakeMin: 10,
          efficiency: 97,
          stages: [],
          avgHrvMs: 999, // implausible outlier
          minHrvMs: null,
          maxHrvMs: null,
          hrvAnalysisTimeSec: null,
          avgHr: 52,
          tzIn15Min: 32,
        },
      ],
      'Asia/Taipei',
      'default',
    );

    const res = await app.request('/api/export/hrv?days=7');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { count: number; samples: Array<{ hrvMs: number }> };
    expect(body.count).toBe(1);
    expect(body.samples).toHaveLength(1);
    expect(body.samples[0].hrvMs).toBe(64);
  });

  it('Conv-P1: PUT /api/mi/region does not re-persist cleared stable deviceId after Xiaomi account switch', async () => {
    const { db, app } = setup();
    db.saveMiCredentials({
      userId: '200002',
      ssecurity: 'c3NlY3VyaXR5',
      serviceToken: 'tok_b',
      passToken: 'pt_b',
      deviceId: 'dev_account_a',
      region: 'sg',
    });
    db.clearStableDeviceId('default');
    expect(db.getStableDeviceId('default')).toBeNull();

    const res = await app.request('/api/mi/region', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ region: 'de' }),
    });
    expect(res.status).toBe(200);
    expect(db.getStableDeviceId('default')).toBeNull();
    expect(db.loadMiCredentials('default')?.region).toBe('de');
  });

  it('Conv-P2: freshly signed-in member with valid mp_* session token is not locked out during IP bearer rate-limit lockout', async () => {
    const { db, app } = setup({ apiAccessToken: 'super-secret-admin-static-token' });
    const memberHash = await hashPasswordAsync('member-pass-123');
    db.createUser({
      username: 'member2',
      displayName: 'Member Two',
      role: 'member',
      passwordHash: memberHash,
    });

    // Lock out IP bearer attempts (30 bad tokens)
    for (let i = 0; i < 30; i++) {
      await app.request('/api/auth/ping', {
        headers: { Authorization: `Bearer stale-token-${i}` },
      });
    }
    // Invalid / static-guess tokens are strictly blocked with 429
    const blocked = await app.request('/api/dashboard/today', {
      headers: { Authorization: 'Bearer wrong-guess' },
    });
    expect(blocked.status).toBe(429);

    // Legitimate member signs in via /api/auth/login and receives a valid signed mp_* session token
    const loginRes = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'member2', password: 'member-pass-123' }),
    });
    expect(loginRes.status).toBe(200);
    const { token } = (await loginRes.json()) as { token: string };

    // Valid mp_* session token succeeds immediately on ping & dashboard WITHOUT clearing the IP lockout
    const pingRes = await app.request('/api/auth/ping', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(pingRes.status).toBe(200);
    const dashRes = await app.request('/api/dashboard/today', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(dashRes.status).toBe(200);

    // Invalid bearer guesses from the same IP remain blocked with 429
    const stillBlocked = await app.request('/api/auth/ping', {
      headers: { Authorization: 'Bearer another-wrong-guess' },
    });
    expect(stillBlocked.status).toBe(429);
  });

  it('Conv-P2: blocks deterministic self-demotion + first-password Admin lockout in Open Mode', async () => {
    const { db, app } = setup();
    const admin2 = db.createUser({
      username: 'admin2',
      displayName: 'Second Admin',
      role: 'admin',
    });
    const switchRes = await app.request('/api/auth/switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: admin2.id }),
    });
    const { token: admin2Token } = (await switchRes.json()) as { token: string };

    // Attempting to set the first password while demoting self to member must be rejected
    const res = await app.request(`/api/users/${admin2.id}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${admin2Token}`,
      },
      body: JSON.stringify({ role: 'member', password: 'secret-password' }),
    });
    expect(res.status).toBe(400);
    expect(db.getUserById(admin2.id)?.role).toBe('admin');
    expect(db.getUserById(admin2.id)?.passwordHash).toBeNull();
  });

  it('Conv-P2: GET /api/export/hrv includes completed morning sleep when traveling east of server TZ', async () => {
    vi.useFakeTimers();
    // Server TZ is America/Los_Angeles (UTC-8): 2026-12-14T23:00:00Z = 2026-12-14 15:00 PST,
    // while in Tokyo (+540) it is 2026-12-15 08:00 JST (user already woke up at 07:00 JST = 22:00Z).
    vi.setSystemTime(new Date('2026-12-14T23:00:00Z'));
    const { db, app } = setup({ timeZone: 'America/Los_Angeles' });

    const wakeTs = Math.floor(Date.parse('2026-12-14T22:00:00Z') / 1000);
    const bedTs = wakeTs - 7 * 3600;
    db.upsertSleepSessions(
      [
        {
          startTime: bedTs,
          endTime: wakeTs,
          inBedStart: bedTs,
          inBedEnd: wakeTs,
          durationMin: 420,
          deepMin: 100,
          lightMin: 220,
          remMin: 90,
          awakeMin: 10,
          efficiency: 97,
          stages: [],
          avgHrvMs: 68,
          minHrvMs: 52,
          maxHrvMs: 84,
          hrvAnalysisTimeSec: wakeTs - 1800,
          avgHr: 51,
          tzIn15Min: 36,
          tzOffsetMin: 540, // +540m (Tokyo JST -> stored date = 2026-12-15)
        },
      ],
      'America/Los_Angeles',
      'default',
    );

    const res = await app.request('/api/export/hrv?days=7');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { count: number; samples: Array<{ date: string; hrvMs: number }> };
    expect(body.count).toBe(1);
    expect(body.samples[0].date).toBe('2026-12-15');
    expect(body.samples[0].hrvMs).toBe(68);
  });

  it('Conv-P3: Open-Mode resolveToken reflects live DB role of default and rejects concurrent demotion + first-password Admin lockout', async () => {
    const { db, auth, app } = setup();
    db.createUser({
      username: 'admin2',
      displayName: 'Second Admin',
      role: 'admin',
    });

    // Fire password setup on default (awaits scrypt) concurrently with demoting default to member
    const [pwRes, demoteRes] = await Promise.all([
      app.request('/api/users/default', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'first-password-123' }),
      }),
      app.request('/api/users/default', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'member' }),
      }),
    ]);

    expect(demoteRes.status).toBe(200);
    // Live Open-Mode role of default must now be 'member', NOT hardcoded 'admin'
    expect(auth.resolveToken(null)?.role).toBe('member');
    // The concurrent password setup MUST fail (403 after demotion or 400 first-password admin guard)
    expect([400, 403]).toContain(pwRes.status);
    expect(db.getUserById('default')?.passwordHash).toBeNull();
    expect(auth.isAuthRequired()).toBe(false);
  });
});
