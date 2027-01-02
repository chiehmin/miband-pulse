import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { MEAL_MAX_PHOTO_BYTES, MEAL_MAX_THUMB_BYTES, SCHEMA_VERSION } from '@miband-pulse/core';
import { createApp } from '../app.js';
import { BearerAuthManager } from '../auth/bearer.js';
import { hashPassword } from '../auth/password.js';
import type { AppConfig } from '../config.js';
import { DEFAULT_USER_ID, PulseDatabase } from '../storage/db.js';
import { MealsRepository } from '../storage/mealsRepo.js';
import { SyncScheduler } from '../sync/scheduler.js';

function makeJpegDataUrl(seed: number, extraBytes = 24): string {
  const bytes = new Uint8Array(4 + extraBytes);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  bytes[3] = 0xe0;
  for (let i = 4; i < bytes.length; i++) bytes[i] = (seed + i) & 0xff;
  return `data:image/jpeg;base64,${Buffer.from(bytes).toString('base64')}`;
}

const tempDirs: string[] = [];
const openDbs: PulseDatabase[] = [];

function createTestEnv(opts: { onDisk?: boolean } = {}) {
  const dir = opts.onDisk ? fs.mkdtempSync(path.join(os.tmpdir(), 'mp-meals-test-')) : '/tmp';
  if (opts.onDisk) tempDirs.push(dir);
  const dbPath = opts.onDisk ? path.join(dir, 'miband-pulse.db') : ':memory:';
  const key = crypto.randomBytes(32);
  const db = new PulseDatabase(dbPath, key);
  openDbs.push(db);
  const config: AppConfig = {
    port: 0,
    host: '127.0.0.1',
    dataDir: dir,
    timeZone: 'Asia/Taipei',
    apiAuthPassword: '',
    apiAccessToken: '',
    appSecret: '',
    corsOrigin: '',
    syncIntervalMinutes: 0,
  };
  const auth = new BearerAuthManager({ password: '', staticAccessToken: '', signingKey: key, db });
  const scheduler = new SyncScheduler(db, config.timeZone, 0);
  const app = createApp({ config, db, auth, scheduler });
  return { app, db, auth, dir, key };
}

afterEach(() => {
  while (openDbs.length > 0) {
    try {
      openDbs.pop()?.close();
    } catch {
      // ignore
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('server meal photo log routes & storage', () => {
  it('supports full CRUD, pagination, search/filter, calendar dates, ETag photo streaming, and delete-all guard', async () => {
    const { app, db } = createTestEnv();
    const t1 = Math.floor(Date.now() / 1000) - 7200;
    const t2 = t1 + 1800;
    const t3 = t1 + 3600;

    // Create 3 meals
    const r1 = await app.request('/api/meals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eatenTs: t1,
        tzOffsetMin: 480,
        mealType: 'breakfast',
        title: '100%_matcha oats',
        notes: 'honey & chia',
        calories: 400,
        proteinG: 18,
        photoDataUrl: makeJpegDataUrl(1),
        thumbDataUrl: makeJpegDataUrl(2, 12),
        photoWidth: 640,
        photoHeight: 480,
      }),
    });
    expect(r1.status).toBe(201);
    const created1 = (await r1.json()) as { ok: boolean; meal: { id: string; date: string; hasPhoto: boolean; photoSha256: string; thumbDataUrl: string } };
    expect(created1.ok).toBe(true);
    expect(created1.meal.hasPhoto).toBe(true);
    expect(created1.meal.thumbDataUrl).toMatch(/^data:image\/jpeg;base64,/);

    await app.request('/api/meals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eatenTs: t2,
        tzOffsetMin: 480,
        mealType: 'lunch',
        title: 'Chicken bento',
        calories: 650,
      }),
    });
    await app.request('/api/meals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eatenTs: t3,
        tzOffsetMin: 480,
        mealType: 'dinner',
        title: '1000x matcha latte',
        notes: 'oat milk',
        calories: 210,
      }),
    });

    // Day query
    const dayRes = await app.request(`/api/meals?date=${created1.meal.date}`);
    expect(dayRes.status).toBe(200);
    const dayJson = (await dayRes.json()) as { meals: unknown[]; summary: { mealCount: number; calories: number } };
    expect(dayJson.meals.length).toBe(3);
    expect(dayJson.summary.calories).toBe(1260);

    // Calendar dates map
    const datesRes = await app.request(`/api/meals/dates?from=${created1.meal.date}&to=${created1.meal.date}`);
    expect(datesRes.status).toBe(200);
    expect((await datesRes.json()) as { counts: Record<string, number> }).toMatchObject({
      counts: { [created1.meal.date]: 3 },
    });

    // History cursor pagination (limit=2)
    const p1 = (await (await app.request('/api/meals?limit=2')).json()) as {
      meals: Array<{ id: string; title: string }>;
      hasMore: boolean;
      nextCursor: { eatenTs: number; id: string };
    };
    expect(p1.meals.map((m) => m.title)).toEqual(['1000x matcha latte', 'Chicken bento']);
    expect(p1.hasMore).toBe(true);

    const p2 = (await (
      await app.request(`/api/meals?limit=2&beforeTs=${p1.nextCursor.eatenTs}&beforeId=${p1.nextCursor.id}`)
    ).json()) as { meals: Array<{ title: string }>; hasMore: boolean };
    expect(p2.meals.map((m) => m.title)).toEqual(['100%_matcha oats']);
    expect(p2.hasMore).toBe(false);

    // LIKE wildcard escaping (`100%_` must NOT match `1000x`)
    const searchRes = (await (
      await app.request(`/api/meals?q=${encodeURIComponent('100%_')}`)
    ).json()) as { meals: Array<{ title: string }> };
    expect(searchRes.meals.map((m) => m.title)).toEqual(['100%_matcha oats']);

    // MealType filter
    const lunchRes = (await (await app.request('/api/meals?mealType=lunch')).json()) as {
      meals: Array<{ title: string }>;
    };
    expect(lunchRes.meals.map((m) => m.title)).toEqual(['Chicken bento']);

    // Authenticated JPEG streaming + ETag 304 + security headers
    const photoRes = await app.request(
      `/api/meals/${created1.meal.id}/photo?variant=full&v=${created1.meal.photoSha256}`,
    );
    expect(photoRes.status).toBe(200);
    expect(photoRes.headers.get('content-type')).toBe('image/jpeg');
    expect(photoRes.headers.get('content-security-policy')).toBe("default-src 'none'");
    expect(photoRes.headers.get('cache-control')).toContain('immutable');
    const etag = photoRes.headers.get('etag')!;
    const photo304 = await app.request(`/api/meals/${created1.meal.id}/photo?variant=full`, {
      headers: { 'If-None-Match': etag },
    });
    expect(photo304.status).toBe(304);

    // clearHealthMetrics & pruneOldMetrics must NOT delete meal logs
    db.clearHealthMetrics(DEFAULT_USER_ID);
    db.pruneOldMetrics('2099-01-01', DEFAULT_USER_ID);
    const storage = (await (await app.request('/api/meals/storage')).json()) as { count: number; photoCount: number };
    expect(storage.count).toBe(3);
    expect(storage.photoCount).toBe(1);

    // Delete-all requires explicit confirm: true
    const badClear = await app.request('/api/meals', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: false }),
    });
    expect(badClear.status).toBe(400);

    const okClear = await app.request('/api/meals', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: true }),
    });
    expect(okClear.status).toBe(200);
    expect(((await okClear.json()) as { deleted: number }).deleted).toBe(3);
  });

  it('isolates meals per user, blocks mpk_* tokens, and cleans up on-disk files on replace/delete/user removal', async () => {
    const { app, db, auth, dir } = createTestEnv({ onDisk: true });
    const adminHash = hashPassword('admin-password-123');
    const aliceHash = hashPassword('alice-password-123');
    const admin = db.users.updateUser(DEFAULT_USER_ID, { passwordHash: adminHash })!;
    const member = db.users.createUser({
      username: 'alice',
      displayName: 'Alice',
      passwordHash: aliceHash,
      role: 'member',
    });
    const adminToken = auth.issueSessionToken({ ...admin, passwordHash: adminHash }).token;
    const aliceToken = auth.issueSessionToken({ ...member, passwordHash: aliceHash }).token;
    const personalToken = db.users.getOrCreatePersonalApiToken(member.id);

    // Read-only personal API token cannot access /api/meals
    const mpkRes = await app.request('/api/meals', {
      headers: { Authorization: `Bearer ${personalToken}` },
    });
    expect(mpkRes.status).toBe(403);

    // Alice creates a meal with photo
    const createRes = await app.request('/api/meals', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${aliceToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: 'Alice salad',
        photoDataUrl: makeJpegDataUrl(10, 40),
        thumbDataUrl: makeJpegDataUrl(11, 16),
      }),
    });
    expect(createRes.status).toBe(201);
    const { meal } = (await createRes.json()) as { meal: { id: string } };
    const aliceDir = path.join(dir, 'meals', member.id);
    const initialFiles = fs.readdirSync(aliceDir).sort();
    expect(initialFiles.length).toBe(2);

    // Admin cannot view Alice's meal or photo
    const crossGet = await app.request(`/api/meals/${meal.id}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(crossGet.status).toBe(404);
    const crossPhoto = await app.request(`/api/meals/${meal.id}/photo`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(crossPhoto.status).toBe(404);

    // Replacing photo removes previous files
    const putRes = await app.request(`/api/meals/${meal.id}`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${aliceToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        photoDataUrl: makeJpegDataUrl(99, 44),
        thumbDataUrl: makeJpegDataUrl(100, 18),
      }),
    });
    expect(putRes.status).toBe(200);
    const replacedFiles = fs.readdirSync(aliceDir).sort();
    expect(replacedFiles.length).toBe(2);
    expect(replacedFiles).not.toEqual(initialFiles);

    // Invalid ID / path traversal rejected
    const badId = await app.request('/api/meals/..%2Fadmin/photo', {
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect(badId.status).toBe(400);

    // Deleting Alice removes her meal rows AND media directory
    expect(db.users.deleteUser(member.id)).toBe(true);
    expect(fs.existsSync(aliceDir)).toBe(false);
  });

  it('upgrades a legacy v7 database to v8 with meal_logs intact', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-meals-mig-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'legacy.db');
    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      CREATE TABLE kv_store (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
      INSERT INTO kv_store (key, value, updated_at) VALUES ('schema_version', '7', 1);
      CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL, password_hash TEXT, role TEXT NOT NULL DEFAULT 'member', created_at INTEGER NOT NULL);
      INSERT INTO users VALUES ('default', 'admin', 'Admin', NULL, 'admin', 1);
      CREATE TABLE heart_rate_samples (user_id TEXT NOT NULL DEFAULT 'default', ts INTEGER NOT NULL, date TEXT NOT NULL, bpm INTEGER NOT NULL, source TEXT NOT NULL DEFAULT 'heart_rate', PRIMARY KEY (user_id, ts));
      INSERT INTO heart_rate_samples VALUES ('default', 1000, '2026-01-01', 62, 'heart_rate');
    `);
    raw.close();

    const upgraded = new PulseDatabase(dbPath, crypto.randomBytes(32));
    openDbs.push(upgraded);
    expect(upgraded.kv.getKv('schema_version')).toBe(String(SCHEMA_VERSION));
    const tables = upgraded.db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='meal_logs'")
      .all();
    expect(tables.length).toBe(1);

    // Also verifies legacy v9 ai_profiles table without reasoning_effort migrates cleanly to v10
    const v9Path = path.join(dir, 'v9.db');
    const rawV9 = new DatabaseSync(v9Path);
    rawV9.exec(`
      CREATE TABLE kv_store (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
      INSERT INTO kv_store (key, value, updated_at) VALUES ('schema_version', '9', 1);
      CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL, password_hash TEXT, role TEXT NOT NULL DEFAULT 'member', created_at INTEGER NOT NULL);
      INSERT INTO users VALUES ('default', 'admin', 'Admin', NULL, 'admin', 1);
      CREATE TABLE ai_profiles (
        user_id TEXT NOT NULL DEFAULT 'default', id TEXT NOT NULL, name TEXT NOT NULL,
        preset_id TEXT NOT NULL, dialect TEXT NOT NULL, base_url TEXT NOT NULL, origin TEXT NOT NULL,
        model TEXT NOT NULL, vision_model TEXT, vision_profile_id TEXT,
        allow_local_network INTEGER NOT NULL DEFAULT 0, api_key_enc TEXT, key_origin TEXT,
        consented_at INTEGER, consented_origin TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, id)
      );
      INSERT INTO ai_profiles (user_id, id, name, preset_id, dialect, base_url, origin, model, created_at, updated_at)
      VALUES ('default', 'or', 'OpenRouter', 'openrouter', 'openai-chat', 'https://openrouter.ai/api/v1', 'https://openrouter.ai', 'deepseek/deepseek-v4.1-flash-1214', 1, 1);
    `);
    rawV9.close();
    const upgradedV9 = new PulseDatabase(v9Path, crypto.randomBytes(32));
    openDbs.push(upgradedV9);
    expect(upgradedV9.kv.getKv('schema_version')).toBe(String(SCHEMA_VERSION));
    expect(upgradedV9.ai.getProfile('default', 'or')?.reasoningEffort).toBe('auto');
  });

  it('accepts max-contract photo + thumb within 2 MiB bodyLimit, handles RFC 9110 ETag/304 & thumb updates, and matches non-ASCII search', async () => {
    const { app } = createTestEnv();
    const maxPhoto = makeJpegDataUrl(1, MEAL_MAX_PHOTO_BYTES - 4);
    const maxThumb = makeJpegDataUrl(2, MEAL_MAX_THUMB_BYTES - 4);
    const res = await app.request('/api/meals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Éclair Café',
        notes: '🍜'.repeat(200),
        photoDataUrl: maxPhoto,
        thumbDataUrl: maxThumb,
      }),
    });
    expect(res.status).toBe(201);
    const { meal } = (await res.json()) as { meal: { id: string; photoSha256: string } };

    // Exact-case non-ASCII search matches via ASCII-only folding
    const search = (await (
      await app.request(`/api/meals?q=${encodeURIComponent('Éclair')}`)
    ).json()) as { meals: Array<{ id: string }> };
    expect(search.meals.map((m) => m.id)).toEqual([meal.id]);

    // Thumb ETag & 304 must NEVER be immutable, even when `?v=` matches the thumb's own SHA-256
    const maxThumbSha = crypto
      .createHash('sha256')
      .update(Buffer.from(maxThumb.split(',')[1], 'base64'))
      .digest('hex');
    const t1 = await app.request(
      `/api/meals/${meal.id}/photo?variant=thumb&v=${encodeURIComponent(maxThumbSha)}`,
    );
    expect(t1.status).toBe(200);
    expect(t1.headers.get('cache-control')).toBe('private, no-cache');

    // Photo-only meal (auto-thumb or full fallback where thumb bytes equal full photo) also stays non-immutable
    const photoOnlyRes = await app.request('/api/meals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Thumb fallback', photoDataUrl: makeJpegDataUrl(5, 20) }),
    });
    expect(photoOnlyRes.status).toBe(201);
    const { meal: photoOnly } = (await photoOnlyRes.json()) as {
      meal: { id: string; photoSha256: string };
    };
    const fallbackThumb = await app.request(
      `/api/meals/${photoOnly.id}/photo?variant=thumb&v=${encodeURIComponent(photoOnly.photoSha256)}`,
    );
    expect(fallbackThumb.status).toBe(200);
    expect(fallbackThumb.headers.get('cache-control')).toBe('private, no-cache');
    const etag1 = t1.headers.get('etag')!;
    expect(etag1).toBeTruthy();
    const t304 = await app.request(`/api/meals/${meal.id}/photo?variant=thumb`, {
      headers: { 'If-None-Match': `"other", ${etag1.replace(/^W\//, '')}` },
    });
    expect(t304.status).toBe(304);
    expect(t304.headers.get('etag')).toBe(etag1);
    expect(t304.headers.get('cache-control')).toBe('private, no-cache');

    // Updating only the thumb while keeping identical full photo changes the thumb ETag
    const newThumb = makeJpegDataUrl(99, 64);
    const upd = await app.request(`/api/meals/${meal.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ photoDataUrl: maxPhoto, thumbDataUrl: newThumb }),
    });
    expect(upd.status).toBe(200);
    const t2 = await app.request(`/api/meals/${meal.id}/photo?variant=thumb`, {
      headers: { 'If-None-Match': etag1 },
    });
    expect(t2.status).toBe(200);
    expect(t2.headers.get('etag')).not.toBe(etag1);
  });

  it('preserves committed file on same-photo rollback, blocks symlinks, caps inline thumb budget, and enforces quota', async () => {
    const { app, db, dir } = createTestEnv({ onDisk: true });
    const samePhoto = makeJpegDataUrl(7, 40);
    const created = (await (
      await app.request('/api/meals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'First', photoDataUrl: samePhoto }),
      })
    ).json()) as { meal: { id: string } };
    const userDir = path.join(dir, 'meals', DEFAULT_USER_ID);
    const beforeFiles = fs.readdirSync(userDir).sort();

    // Force UPDATE trigger failure while re-uploading the exact same photo bytes
    db.db.exec(`
      CREATE TRIGGER fail_meal_update BEFORE UPDATE ON meal_logs
      BEGIN SELECT RAISE(ABORT, 'disk full'); END;
    `);
    expect(() =>
      db.meals.update(DEFAULT_USER_ID, created.meal.id, { photoDataUrl: samePhoto }, { timeZone: 'UTC' }),
    ).toThrow(/disk full/);
    db.db.exec('DROP TRIGGER fail_meal_update;');

    // Committed files remain intact and no failed nonce file leaked
    expect(fs.readdirSync(userDir).sort()).toEqual(beforeFiles);
    expect(db.meals.getPhotoBytes(DEFAULT_USER_ID, created.meal.id, 'full')).not.toBeNull();

    // Symlink pointing outside meals dir is rejected on read
    const secretFile = path.join(dir, 'secret.txt');
    fs.writeFileSync(secretFile, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x41, 0x42]));
    const symName = `${created.meal.id}_symlink.jpg`;
    fs.symlinkSync(secretFile, path.join(userDir, symName));
    db.db
      .prepare('UPDATE meal_logs SET photo_rel_path = ?, thumb_rel_path = NULL WHERE id = ?')
      .run(symName, created.meal.id);
    const symRes = await app.request(`/api/meals/${created.meal.id}/photo`);
    expect(symRes.status).toBe(404);

    // Inline thumb budget & per-user quota
    const smallRepo = new MealsRepository(db.db, path.join(dir, 'meals'), {
      maxMealsPerUser: 2,
      inlineThumbBudgetBytes: 30,
    });
    const smallPhoto = makeJpegDataUrl(3, 20); // 24 bytes
    smallRepo.create(DEFAULT_USER_ID, {
      eatenTs: Math.floor(Date.now() / 1000) - 10,
      date: '2026-01-02',
      tzOffsetMin: 0,
      mealType: 'snack',
      title: 'Budget 1',
      notes: '',
      calories: 50,
      proteinG: null,
      carbsG: null,
      fatG: null,
      photo: {
        photo: { base64: smallPhoto.split(',')[1], bytes: Buffer.from(smallPhoto.split(',')[1], 'base64') },
        thumb: null,
        width: 10,
        height: 10,
      },
      aiMetaJson: null,
    });
    // Third meal exceeds maxMealsPerUser = 2
    expect(() =>
      smallRepo.create(DEFAULT_USER_ID, {
        eatenTs: Math.floor(Date.now() / 1000) - 5,
        date: '2026-01-02',
        tzOffsetMin: 0,
        mealType: 'snack',
        title: 'Over quota',
        notes: '',
        calories: 10,
        proteinG: null,
        carbsG: null,
        fatG: null,
        photo: null,
        aiMetaJson: null,
      }),
    ).toThrow(/limit reached/i);

    const history = smallRepo.listHistory(DEFAULT_USER_ID, { limit: 10 });
    expect(history.meals.filter((m) => m.thumbDataUrl !== null).length).toBeLessThanOrEqual(1);

    // Dangling symlink is rejected on read and still unlinked (ENOENT) when the meal is deleted
    fs.unlinkSync(secretFile);
    expect(fs.lstatSync(path.join(userDir, symName)).isSymbolicLink()).toBe(true);
    const danglingRes = await app.request(`/api/meals/${created.meal.id}/photo`);
    expect(danglingRes.status).toBe(404);
    expect(db.meals.delete(DEFAULT_USER_ID, created.meal.id)).toBe(true);
    let statCode: string | undefined;
    try {
      fs.lstatSync(path.join(userDir, symName));
    } catch (err) {
      statCode = (err as NodeJS.ErrnoException).code;
    }
    expect(statCode).toBe('ENOENT');
  });

  it('rate-limits meal writes at 60 per minute per user with HTTP 429', async () => {
    const { app } = createTestEnv();
    for (let i = 0; i < 60; i++) {
      const res = await app.request('/api/meals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: `Meal ${i}` }),
      });
      expect(res.status).toBe(201);
    }
    const limited = await app.request('/api/meals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Meal 61' }),
    });
    expect(limited.status).toBe(429);
  });
});
