import type { Hono } from 'hono';
import {
  isMealDateRangeValid,
  isValidMealIsoDate,
  normalizeCreateMealInput,
  normalizeMealId,
  parseMealHistoryQuery,
} from '@miband-pulse/core';
import { matchesIfNoneMatch } from '../http/cache.js';
import type { AppEnv, RouteDeps } from '../http/types.js';
import { readJsonObject } from '../http/validation.js';
import { MealQuotaError } from '../storage/mealsRepo.js';

const WRITE_RATE_WINDOW_MS = 60_000;
const WRITE_RATE_MAX_PER_USER = 60;

export function registerMealRoutes(app: Hono<AppEnv>, deps: RouteDeps): void {
  const { db, config } = deps;
  const writeBuckets = new Map<string, number[]>();

  function checkWriteRateLimit(userId: string): { allowed: true } | { allowed: false; retryAfterSec: number } {
    const now = Date.now();
    const cutoff = now - WRITE_RATE_WINDOW_MS;
    const existing = writeBuckets.get(userId) ?? [];
    const fresh = existing.filter((ts) => ts > cutoff);
    if (fresh.length >= WRITE_RATE_MAX_PER_USER) {
      writeBuckets.set(userId, fresh);
      const retryAfterSec = Math.max(1, Math.ceil((fresh[0] + WRITE_RATE_WINDOW_MS - now) / 1000));
      return { allowed: false, retryAfterSec };
    }
    fresh.push(now);
    writeBuckets.set(userId, fresh);
    if (writeBuckets.size > 512) {
      for (const [k, list] of writeBuckets.entries()) {
        if (list.length === 0 || list[list.length - 1] <= cutoff) {
          writeBuckets.delete(k);
        }
      }
    }
    return { allowed: true };
  }

  // Lightweight date -> count map for calendar indicator dots
  app.get('/api/meals/dates', (c) => {
    const userId = c.get('userId');
    const from = (c.req.query('from') ?? '').trim();
    const to = (c.req.query('to') ?? '').trim();
    if (!isMealDateRangeValid(from, to)) {
      return c.json(
        { error: 'Invalid date range. Provide valid YYYY-MM-DD from and to parameters (max 400 days).' },
        400,
      );
    }
    return c.json(db.meals.getDatesInRange(userId, from, to));
  });

  // Storage summary (count + photo bytes) for Settings
  app.get('/api/meals/storage', (c) => {
    const userId = c.get('userId');
    return c.json(db.meals.getStorageInfo(userId));
  });

  // List either a single day (`?date=YYYY-MM-DD`) or paginated reverse-chronological history
  app.get('/api/meals', (c) => {
    const userId = c.get('userId');
    const dateParam = c.req.query('date');
    if (dateParam !== undefined) {
      const date = dateParam.trim();
      if (!isValidMealIsoDate(date)) {
        return c.json({ error: 'Invalid date format. Expected YYYY-MM-DD.' }, 400);
      }
      return c.json(db.meals.listByDate(userId, date));
    }
    const query = parseMealHistoryQuery({
      beforeTs: c.req.query('beforeTs'),
      beforeId: c.req.query('beforeId'),
      limit: c.req.query('limit'),
      mealType: c.req.query('mealType'),
      q: c.req.query('q'),
    });
    return c.json(db.meals.listHistory(userId, query));
  });

  // Create a meal log
  app.post('/api/meals', async (c) => {
    const userId = c.get('userId');
    const limit = checkWriteRateLimit(userId);
    if (!limit.allowed) {
      c.header('Retry-After', String(limit.retryAfterSec));
      return c.json({ error: 'Too many meal updates. Please wait a moment.' }, 429);
    }
    const parsed = await readJsonObject(c);
    if (!parsed.ok) {
      return c.json({ error: 'Invalid JSON request body.' }, 400);
    }
    // Re-verify caller exists after awaiting body in case an admin deleted the account mid-request.
    if (!db.users.getUserById(userId)) {
      return c.json({ error: 'Unauthorized. Account no longer exists.' }, 401);
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const normalized = normalizeCreateMealInput(parsed.data, {
      nowSec,
      timeZone: config.timeZone,
    });
    if (!normalized.ok) {
      return c.json({ error: normalized.error }, 400);
    }
    try {
      const meal = db.meals.create(userId, normalized.value, nowSec);
      return c.json({ ok: true, meal }, 201);
    } catch (err) {
      if (err instanceof MealQuotaError) {
        return c.json({ error: err.message }, 413);
      }
      throw err;
    }
  });

  // Explicitly clear all meal logs & photos for the current user
  app.delete('/api/meals', async (c) => {
    const userId = c.get('userId');
    const parsed = await readJsonObject(c);
    if (!parsed.ok || parsed.data.confirm !== true) {
      return c.json({ error: 'Confirmation required: pass {"confirm": true}.' }, 400);
    }
    if (!db.users.getUserById(userId)) {
      return c.json({ error: 'Unauthorized. Account no longer exists.' }, 401);
    }
    const deleted = db.meals.deleteAllForUser(userId);
    return c.json({ ok: true, deleted });
  });

  // Stream authenticated JPEG photo (full or thumb)
  app.get('/api/meals/:id/photo', (c) => {
    const userId = c.get('userId');
    const id = normalizeMealId(c.req.param('id') ?? '');
    if (!id) {
      return c.json({ error: 'Invalid meal ID.' }, 400);
    }
    const variant = c.req.query('variant') === 'thumb' ? 'thumb' : 'full';
    const found = db.meals.getPhotoBytes(userId, id, variant);
    if (!found) {
      return c.json({ error: 'Meal photo not found.' }, 404);
    }
    const etag = `W/"${found.contentHash}:${variant}"`;
    const requestedVersion = (c.req.query('v') ?? '').trim();
    const isImmutable = Boolean(
      variant === 'full' && requestedVersion && requestedVersion === found.contentHash,
    );
    const cacheControl = isImmutable
      ? 'private, max-age=31536000, immutable'
      : 'private, no-cache';

    c.header('ETag', etag);
    c.header('Cache-Control', cacheControl);
    c.header('Vary', 'Authorization');
    if (matchesIfNoneMatch(c.req.header('if-none-match'), etag)) {
      return c.body(null, 304);
    }
    c.header('Content-Type', 'image/jpeg');
    c.header('Content-Length', String(found.bytes.byteLength));
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Security-Policy', "default-src 'none'");
    return c.body(new Uint8Array(found.bytes), 200);
  });

  // Get single meal log
  app.get('/api/meals/:id', (c) => {
    const userId = c.get('userId');
    const id = normalizeMealId(c.req.param('id') ?? '');
    if (!id) {
      return c.json({ error: 'Invalid meal ID.' }, 400);
    }
    const meal = db.meals.getById(userId, id);
    if (!meal) {
      return c.json({ error: 'Meal log not found.' }, 404);
    }
    return c.json({ meal });
  });

  // Update a meal log
  app.put('/api/meals/:id', async (c) => {
    const userId = c.get('userId');
    const limit = checkWriteRateLimit(userId);
    if (!limit.allowed) {
      c.header('Retry-After', String(limit.retryAfterSec));
      return c.json({ error: 'Too many meal updates. Please wait a moment.' }, 429);
    }
    const id = normalizeMealId(c.req.param('id') ?? '');
    if (!id) {
      return c.json({ error: 'Invalid meal ID.' }, 400);
    }
    const parsed = await readJsonObject(c);
    if (!parsed.ok) {
      return c.json({ error: 'Invalid JSON request body.' }, 400);
    }
    if (!db.users.getUserById(userId)) {
      return c.json({ error: 'Unauthorized. Account no longer exists.' }, 401);
    }
    const result = db.meals.update(userId, id, parsed.data, {
      timeZone: config.timeZone,
    });
    if (!result.ok) {
      return c.json({ error: result.error }, result.status);
    }
    return c.json({ ok: true, meal: result.meal });
  });

  // Delete a single meal log & its photo files
  app.delete('/api/meals/:id', (c) => {
    const userId = c.get('userId');
    const id = normalizeMealId(c.req.param('id') ?? '');
    if (!id) {
      return c.json({ error: 'Invalid meal ID.' }, 400);
    }
    const deleted = db.meals.delete(userId, id);
    if (!deleted) {
      return c.json({ error: 'Meal log not found.' }, 404);
    }
    return c.json({ ok: true });
  });
}
