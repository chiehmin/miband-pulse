import {
  escapeSqlLike,
  foldAsciiLower,
  generateMealId,
  mapMealRow,
  MEAL_DAY_MAX_LIMIT,
  MEAL_MAX_THUMB_BYTES,
  type MealDatesResponse,
  type MealLogRecord,
  type MealsDayResponse,
  type MealsHistoryQuery,
  type MealsHistoryResponse,
  type MealStorageInfo,
  type NormalizedCreateMeal,
  type NormalizedMealPhoto,
  normalizeUpdateMealInput,
  type RawMealSqlRow,
  type StoredMealRow,
  summarizeDailyMeals,
} from '@miband-pulse/core';
import { createDefaultMealFileStore, type MealMediaFileStore } from './mealMedia';
import type { MobileHealthStore, SqliteExecutor } from './sqliteStore';

export interface MobileMealStore {
  getById(id: string): Promise<MealLogRecord | null>;
  getPhotoBase64?(id: string): Promise<string | null>;
  listByDate(date: string): Promise<MealsDayResponse>;
  listHistory(query: MealsHistoryQuery): Promise<MealsHistoryResponse>;
  getDatesInRange(from: string, to: string): Promise<MealDatesResponse>;
  getStorageInfo(): Promise<MealStorageInfo>;
  create(input: NormalizedCreateMeal, nowSec?: number): Promise<MealLogRecord>;
  update(
    id: string,
    raw: Record<string, unknown>,
    opts: { nowSec?: number; timeZone: string },
  ): Promise<{ ok: true; meal: MealLogRecord } | { ok: false; status: 400 | 404; error: string }>;
  delete(id: string): Promise<boolean>;
  deleteAll(): Promise<number>;
}

function createMutationQueue(): <T>(fn: () => Promise<T>) => Promise<T> {
  let chain: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn);
    chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
}

function randomNonceHex(): string {
  const bytes = new Uint8Array(4);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof globalThis.crypto?.subtle?.digest === 'function') {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < bytes.length; i++) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= bytes[i] + i;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}${bytes.length
    .toString(16)
    .padStart(8, '0')}`;
}

interface WrittenPhotoFiles {
  photoRelPath: string;
  thumbRelPath: string | null;
  photoSha256: string;
  photoWidth: number | null;
  photoHeight: number | null;
  createdRelPaths: string[];
}

async function persistPhotoFiles(
  fileStore: MealMediaFileStore,
  mealId: string,
  photo: NormalizedMealPhoto,
): Promise<WrittenPhotoFiles> {
  const hash = await sha256Hex(photo.photo.bytes);
  const rev = hash.slice(0, 12);
  // Random nonce ensures same-photo updates never overwrite or roll back live committed files.
  const nonce = randomNonceHex();
  const photoRelPath = `${mealId}_${rev}_${nonce}.jpg`;
  const thumbSource =
    photo.thumb ??
    (photo.photo.bytes.byteLength <= MEAL_MAX_THUMB_BYTES ? photo.photo : null);
  const thumbRelPath = thumbSource ? `${mealId}_${rev}_${nonce}_thumb.jpg` : null;
  const createdRelPaths: string[] = [];

  try {
    await fileStore.writeJpeg(photoRelPath, photo.photo.base64, photo.photo.bytes.byteLength);
    createdRelPaths.push(photoRelPath);
    if (thumbRelPath && thumbSource) {
      await fileStore.writeJpeg(thumbRelPath, thumbSource.base64, thumbSource.bytes.byteLength);
      createdRelPaths.push(thumbRelPath);
    }
  } catch (err) {
    await Promise.all(createdRelPaths.map((rel) => fileStore.deleteFile(rel)));
    throw err;
  }

  return {
    photoRelPath,
    thumbRelPath,
    photoSha256: hash,
    photoWidth: photo.width,
    photoHeight: photo.height,
    createdRelPaths,
  };
}

async function toPublicRecord(
  fileStore: MealMediaFileStore,
  row: StoredMealRow,
): Promise<MealLogRecord> {
  const hasPhoto = Boolean(row.photoRelPath);
  let photoUrl: string | null = null;
  let thumbUrl: string | null = null;
  if (row.photoRelPath) {
    photoUrl = await fileStore.resolveDisplayUrl(row.photoRelPath);
    thumbUrl = row.thumbRelPath
      ? await fileStore.resolveDisplayUrl(row.thumbRelPath)
      : photoUrl;
  }
  return {
    id: row.id,
    date: row.date,
    eatenTs: row.eatenTs,
    tzOffsetMin: row.tzOffsetMin,
    mealType: row.mealType,
    title: row.title,
    notes: row.notes,
    calories: row.calories,
    proteinG: row.proteinG,
    carbsG: row.carbsG,
    fatG: row.fatG,
    hasPhoto,
    photoSha256: row.photoSha256,
    photoWidth: row.photoWidth,
    photoHeight: row.photoHeight,
    thumbUrl,
    photoUrl,
    aiMetaJson: row.aiMetaJson,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * On-device SQLite meal log store sharing the single `miband_pulse` SQLite connection
 * managed by `CapacitorSqliteHealthStore`, while storing JPEGs as private files.
 * Uses only parameterized `query()` / `run()` calls to honor Android SQLCipher rules
 * and serializes all mutations to prevent file/row races.
 */
export class SqliteMobileMealStore implements MobileMealStore {
  private readonly enqueueMutation = createMutationQueue();

  constructor(
    private readonly sql: SqliteExecutor,
    private readonly fileStore: MealMediaFileStore = createDefaultMealFileStore(),
  ) {}

  private async getRowById(id: string): Promise<StoredMealRow | null> {
    const rows = await this.sql.query<RawMealSqlRow>(
      'SELECT * FROM meal_logs WHERE id = ? LIMIT 1',
      [id],
    );
    return rows[0] ? mapMealRow(rows[0]) : null;
  }

  async getById(id: string): Promise<MealLogRecord | null> {
    const row = await this.getRowById(id);
    return row ? toPublicRecord(this.fileStore, row) : null;
  }

  async getPhotoBase64(id: string): Promise<string | null> {
    const row = await this.getRowById(id);
    if (!row?.photoRelPath || !this.fileStore.readBase64) return null;
    return this.fileStore.readBase64(row.photoRelPath);
  }

  async listByDate(date: string): Promise<MealsDayResponse> {
    const raws = await this.sql.query<RawMealSqlRow>(
      'SELECT * FROM meal_logs WHERE date = ? ORDER BY eaten_ts ASC, id ASC LIMIT ?',
      [date, MEAL_DAY_MAX_LIMIT],
    );
    const meals = await Promise.all(
      raws.map((r) => toPublicRecord(this.fileStore, mapMealRow(r))),
    );
    return {
      date,
      meals,
      summary: summarizeDailyMeals(meals),
    };
  }

  async listHistory(query: MealsHistoryQuery): Promise<MealsHistoryResponse> {
    const where: string[] = [];
    const params: unknown[] = [];

    if (query.mealType) {
      where.push('meal_type = ?');
      params.push(query.mealType);
    }
    if (query.q) {
      const pattern = `%${escapeSqlLike(foldAsciiLower(query.q))}%`;
      where.push("(LOWER(title) LIKE ? ESCAPE '\\' OR LOWER(notes) LIKE ? ESCAPE '\\')");
      params.push(pattern, pattern);
    }
    if (query.beforeTs !== undefined && query.beforeId) {
      where.push('(eaten_ts < ? OR (eaten_ts = ? AND id < ?))');
      params.push(query.beforeTs, query.beforeTs, query.beforeId);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    params.push(query.limit + 1);

    const raws = await this.sql.query<RawMealSqlRow>(
      `SELECT * FROM meal_logs ${whereSql} ORDER BY eaten_ts DESC, id DESC LIMIT ?`,
      params,
    );
    const hasMore = raws.length > query.limit;
    const slice = hasMore ? raws.slice(0, query.limit) : raws;
    const meals = await Promise.all(
      slice.map((r) => toPublicRecord(this.fileStore, mapMealRow(r))),
    );
    const last = slice[slice.length - 1];
    return {
      meals,
      hasMore,
      nextCursor:
        hasMore && last ? { eatenTs: Number(last.eaten_ts), id: String(last.id) } : null,
    };
  }

  async getDatesInRange(from: string, to: string): Promise<MealDatesResponse> {
    const raws = await this.sql.query<{ date: string; cnt: number }>(
      `SELECT date, COUNT(*) as cnt
       FROM meal_logs
       WHERE date >= ? AND date <= ?
       GROUP BY date
       ORDER BY date ASC`,
      [from, to],
    );
    const counts: Record<string, number> = {};
    for (const r of raws) {
      counts[String(r.date)] = Number(r.cnt);
    }
    return { from, to, counts };
  }

  async getStorageInfo(): Promise<MealStorageInfo> {
    const raws = await this.sql.query<{
      photo_rel_path: string | null;
      thumb_rel_path: string | null;
    }>('SELECT photo_rel_path, thumb_rel_path FROM meal_logs', []);
    const relPaths: string[] = [];
    let photoCount = 0;
    for (const r of raws) {
      if (r.photo_rel_path) {
        photoCount += 1;
        relPaths.push(r.photo_rel_path);
      }
      if (r.thumb_rel_path) {
        relPaths.push(r.thumb_rel_path);
      }
    }
    const photoBytes = await this.fileStore.getTotalBytes(relPaths);
    return { count: raws.length, photoCount, photoBytes };
  }

  create(
    input: NormalizedCreateMeal,
    nowSec = Math.floor(Date.now() / 1000),
  ): Promise<MealLogRecord> {
    return this.enqueueMutation(async () => {
      const id = generateMealId();
      const written = input.photo ? await persistPhotoFiles(this.fileStore, id, input.photo) : null;

      try {
        await this.sql.run(
          `INSERT INTO meal_logs (
            id, date, eaten_ts, tz_offset_min, meal_type,
            title, notes, calories, protein_g, carbs_g, fat_g,
            photo_rel_path, thumb_rel_path, photo_sha256, photo_width, photo_height,
            ai_meta_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            input.date,
            input.eatenTs,
            input.tzOffsetMin,
            input.mealType,
            input.title,
            input.notes,
            input.calories,
            input.proteinG,
            input.carbsG,
            input.fatG,
            written?.photoRelPath ?? null,
            written?.thumbRelPath ?? null,
            written?.photoSha256 ?? null,
            written?.photoWidth ?? null,
            written?.photoHeight ?? null,
            input.aiMetaJson,
            nowSec,
            nowSec,
          ],
        );
      } catch (err) {
        if (written) {
          await Promise.all(written.createdRelPaths.map((rel) => this.fileStore.deleteFile(rel)));
        }
        throw err;
      }

      const row: StoredMealRow = {
        id,
        date: input.date,
        eatenTs: input.eatenTs,
        tzOffsetMin: input.tzOffsetMin,
        mealType: input.mealType,
        title: input.title,
        notes: input.notes,
        calories: input.calories,
        proteinG: input.proteinG,
        carbsG: input.carbsG,
        fatG: input.fatG,
        photoRelPath: written?.photoRelPath ?? null,
        thumbRelPath: written?.thumbRelPath ?? null,
        photoSha256: written?.photoSha256 ?? null,
        photoWidth: written?.photoWidth ?? null,
        photoHeight: written?.photoHeight ?? null,
        aiMetaJson: input.aiMetaJson,
        createdAt: nowSec,
        updatedAt: nowSec,
      };
      return toPublicRecord(this.fileStore, row);
    });
  }

  update(
    id: string,
    raw: Record<string, unknown>,
    opts: { nowSec?: number; timeZone: string },
  ): Promise<{ ok: true; meal: MealLogRecord } | { ok: false; status: 400 | 404; error: string }> {
    return this.enqueueMutation(async () => {
      const existing = await this.getRowById(id);
      if (!existing) {
        return { ok: false, status: 404, error: 'Meal log not found.' };
      }
      const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
      const normalized = normalizeUpdateMealInput(raw, existing, {
        nowSec,
        timeZone: opts.timeZone,
      });
      if (!normalized.ok) {
        return { ok: false, status: 400, error: normalized.error };
      }
      const next = normalized.value;
      const written = next.photo ? await persistPhotoFiles(this.fileStore, id, next.photo) : null;
      const rollbackWritten = async () => {
        if (!written) return;
        await Promise.all(
          written.createdRelPaths
            .filter((rel) => rel !== existing.photoRelPath && rel !== existing.thumbRelPath)
            .map((rel) => this.fileStore.deleteFile(rel)),
        );
      };

      const nextPhotoRel = next.removePhoto
        ? null
        : (written?.photoRelPath ?? existing.photoRelPath);
      const nextThumbRel = next.removePhoto
        ? null
        : (written?.thumbRelPath ?? (written ? null : existing.thumbRelPath));
      const nextSha = next.removePhoto ? null : (written?.photoSha256 ?? existing.photoSha256);
      const nextWidth = next.removePhoto ? null : (written?.photoWidth ?? existing.photoWidth);
      const nextHeight = next.removePhoto ? null : (written?.photoHeight ?? existing.photoHeight);

      let changes = 0;
      try {
        const res = await this.sql.run(
          `UPDATE meal_logs
           SET date = ?, eaten_ts = ?, tz_offset_min = ?, meal_type = ?,
               title = ?, notes = ?, calories = ?, protein_g = ?, carbs_g = ?, fat_g = ?,
               photo_rel_path = ?, thumb_rel_path = ?, photo_sha256 = ?,
               photo_width = ?, photo_height = ?, ai_meta_json = ?, updated_at = ?
           WHERE id = ?`,
          [
            next.date,
            next.eatenTs,
            next.tzOffsetMin,
            next.mealType,
            next.title,
            next.notes,
            next.calories,
            next.proteinG,
            next.carbsG,
            next.fatG,
            nextPhotoRel,
            nextThumbRel,
            nextSha,
            nextWidth,
            nextHeight,
            next.aiMetaJson,
            nowSec,
            id,
          ],
        );
        changes = res.changes;
      } catch (err) {
        await rollbackWritten();
        throw err;
      }

      if (changes === 0) {
        await rollbackWritten();
        return { ok: false, status: 404, error: 'Meal log not found.' };
      }

      if (existing.photoRelPath && existing.photoRelPath !== nextPhotoRel) {
        await this.fileStore.deleteFile(existing.photoRelPath);
      }
      if (existing.thumbRelPath && existing.thumbRelPath !== nextThumbRel) {
        await this.fileStore.deleteFile(existing.thumbRelPath);
      }

      const updated = await this.getRowById(id);
      if (!updated) {
        return { ok: false, status: 404, error: 'Meal log not found.' };
      }
      return { ok: true, meal: await toPublicRecord(this.fileStore, updated) };
    });
  }

  delete(id: string): Promise<boolean> {
    return this.enqueueMutation(async () => {
      const existing = await this.getRowById(id);
      if (!existing) return false;
      const res = await this.sql.run('DELETE FROM meal_logs WHERE id = ?', [id]);
      const deleted = res.changes > 0;
      if (deleted) {
        if (existing.photoRelPath) await this.fileStore.deleteFile(existing.photoRelPath);
        if (existing.thumbRelPath) await this.fileStore.deleteFile(existing.thumbRelPath);
      }
      return deleted;
    });
  }

  deleteAll(): Promise<number> {
    return this.enqueueMutation(async () => {
      const res = await this.sql.run('DELETE FROM meal_logs', []);
      await this.fileStore.deleteAll();
      return res.changes;
    });
  }
}

export class InMemoryMobileMealStore implements MobileMealStore {
  private readonly rows = new Map<string, StoredMealRow>();
  private readonly enqueueMutation = createMutationQueue();

  constructor(private readonly fileStore: MealMediaFileStore = createDefaultMealFileStore()) {}

  async getById(id: string): Promise<MealLogRecord | null> {
    const row = this.rows.get(id);
    return row ? toPublicRecord(this.fileStore, row) : null;
  }

  async getPhotoBase64(id: string): Promise<string | null> {
    const row = this.rows.get(id);
    if (!row?.photoRelPath || !this.fileStore.readBase64) return null;
    return this.fileStore.readBase64(row.photoRelPath);
  }

  async listByDate(date: string): Promise<MealsDayResponse> {
    const matching = [...this.rows.values()]
      .filter((r) => r.date === date)
      .sort((a, b) => a.eatenTs - b.eatenTs || a.id.localeCompare(b.id))
      .slice(0, MEAL_DAY_MAX_LIMIT);
    const meals = await Promise.all(matching.map((r) => toPublicRecord(this.fileStore, r)));
    return { date, meals, summary: summarizeDailyMeals(meals) };
  }

  async listHistory(query: MealsHistoryQuery): Promise<MealsHistoryResponse> {
    const needle = query.q ? query.q.toLowerCase() : '';
    const filtered = [...this.rows.values()]
      .filter((r) => {
        if (query.mealType && r.mealType !== query.mealType) return false;
        if (
          needle &&
          !r.title.toLowerCase().includes(needle) &&
          !r.notes.toLowerCase().includes(needle)
        ) {
          return false;
        }
        if (query.beforeTs !== undefined && query.beforeId) {
          if (r.eatenTs > query.beforeTs) return false;
          if (r.eatenTs === query.beforeTs && r.id >= query.beforeId) return false;
        }
        return true;
      })
      .sort((a, b) => b.eatenTs - a.eatenTs || b.id.localeCompare(a.id));

    const hasMore = filtered.length > query.limit;
    const slice = hasMore ? filtered.slice(0, query.limit) : filtered;
    const meals = await Promise.all(slice.map((r) => toPublicRecord(this.fileStore, r)));
    const last = slice[slice.length - 1];
    return {
      meals,
      hasMore,
      nextCursor: hasMore && last ? { eatenTs: last.eatenTs, id: last.id } : null,
    };
  }

  async getDatesInRange(from: string, to: string): Promise<MealDatesResponse> {
    const counts: Record<string, number> = {};
    for (const r of this.rows.values()) {
      if (r.date >= from && r.date <= to) {
        counts[r.date] = (counts[r.date] ?? 0) + 1;
      }
    }
    return { from, to, counts };
  }

  async getStorageInfo(): Promise<MealStorageInfo> {
    const relPaths: string[] = [];
    let photoCount = 0;
    for (const r of this.rows.values()) {
      if (r.photoRelPath) {
        photoCount += 1;
        relPaths.push(r.photoRelPath);
      }
      if (r.thumbRelPath) relPaths.push(r.thumbRelPath);
    }
    return {
      count: this.rows.size,
      photoCount,
      photoBytes: await this.fileStore.getTotalBytes(relPaths),
    };
  }

  create(
    input: NormalizedCreateMeal,
    nowSec = Math.floor(Date.now() / 1000),
  ): Promise<MealLogRecord> {
    return this.enqueueMutation(async () => {
      const id = generateMealId();
      const written = input.photo ? await persistPhotoFiles(this.fileStore, id, input.photo) : null;
      const row: StoredMealRow = {
        id,
        date: input.date,
        eatenTs: input.eatenTs,
        tzOffsetMin: input.tzOffsetMin,
        mealType: input.mealType,
        title: input.title,
        notes: input.notes,
        calories: input.calories,
        proteinG: input.proteinG,
        carbsG: input.carbsG,
        fatG: input.fatG,
        photoRelPath: written?.photoRelPath ?? null,
        thumbRelPath: written?.thumbRelPath ?? null,
        photoSha256: written?.photoSha256 ?? null,
        photoWidth: written?.photoWidth ?? null,
        photoHeight: written?.photoHeight ?? null,
        aiMetaJson: input.aiMetaJson,
        createdAt: nowSec,
        updatedAt: nowSec,
      };
      this.rows.set(id, row);
      return toPublicRecord(this.fileStore, row);
    });
  }

  update(
    id: string,
    raw: Record<string, unknown>,
    opts: { nowSec?: number; timeZone: string },
  ): Promise<{ ok: true; meal: MealLogRecord } | { ok: false; status: 400 | 404; error: string }> {
    return this.enqueueMutation(async () => {
      const existing = this.rows.get(id);
      if (!existing) return { ok: false, status: 404, error: 'Meal log not found.' };
      const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
      const normalized = normalizeUpdateMealInput(raw, existing, {
        nowSec,
        timeZone: opts.timeZone,
      });
      if (!normalized.ok) return { ok: false, status: 400, error: normalized.error };
      const next = normalized.value;
      const written = next.photo ? await persistPhotoFiles(this.fileStore, id, next.photo) : null;
      const nextPhotoRel = next.removePhoto
        ? null
        : (written?.photoRelPath ?? existing.photoRelPath);
      const nextThumbRel = next.removePhoto
        ? null
        : (written?.thumbRelPath ?? (written ? null : existing.thumbRelPath));

      const updated: StoredMealRow = {
        ...existing,
        date: next.date,
        eatenTs: next.eatenTs,
        tzOffsetMin: next.tzOffsetMin,
        mealType: next.mealType,
        title: next.title,
        notes: next.notes,
        calories: next.calories,
        proteinG: next.proteinG,
        carbsG: next.carbsG,
        fatG: next.fatG,
        photoRelPath: nextPhotoRel,
        thumbRelPath: nextThumbRel,
        photoSha256: next.removePhoto ? null : (written?.photoSha256 ?? existing.photoSha256),
        photoWidth: next.removePhoto ? null : (written?.photoWidth ?? existing.photoWidth),
        photoHeight: next.removePhoto ? null : (written?.photoHeight ?? existing.photoHeight),
        aiMetaJson: next.aiMetaJson,
        updatedAt: nowSec,
      };
      this.rows.set(id, updated);
      if (existing.photoRelPath && existing.photoRelPath !== nextPhotoRel) {
        await this.fileStore.deleteFile(existing.photoRelPath);
      }
      if (existing.thumbRelPath && existing.thumbRelPath !== nextThumbRel) {
        await this.fileStore.deleteFile(existing.thumbRelPath);
      }
      return { ok: true, meal: await toPublicRecord(this.fileStore, updated) };
    });
  }

  delete(id: string): Promise<boolean> {
    return this.enqueueMutation(async () => {
      const existing = this.rows.get(id);
      if (!existing) return false;
      this.rows.delete(id);
      if (existing.photoRelPath) await this.fileStore.deleteFile(existing.photoRelPath);
      if (existing.thumbRelPath) await this.fileStore.deleteFile(existing.thumbRelPath);
      return true;
    });
  }

  deleteAll(): Promise<number> {
    return this.enqueueMutation(async () => {
      const count = this.rows.size;
      this.rows.clear();
      await this.fileStore.deleteAll();
      return count;
    });
  }
}

export function createDefaultMealStore(
  healthStore: MobileHealthStore,
  fileStore: MealMediaFileStore = createDefaultMealFileStore(),
): MobileMealStore {
  const executor = healthStore.getSqlExecutor?.();
  if (executor) {
    return new SqliteMobileMealStore(executor, fileStore);
  }
  return new InMemoryMobileMealStore(fileStore);
}
