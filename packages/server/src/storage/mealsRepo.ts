import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_USER_ID,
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

const SAFE_USER_SEGMENT_RE = /^[a-z0-9_-]{1,64}$/;
const SAFE_FILE_NAME_RE = /^[a-z0-9_-]+\.jpg$/;
const O_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;

/** Cap inline base64 thumbnail raw bytes per list response to avoid event-loop/memory bloat. */
export const DEFAULT_INLINE_THUMB_BUDGET_BYTES = 1_000_000;
/** Default per-user limits on shared self-hosted servers (configurable via constructor). */
export const DEFAULT_MAX_MEALS_PER_USER = 5_000;
export const DEFAULT_MAX_PHOTO_BYTES_PER_USER = 1024 * 1024 * 1024; // 1 GiB

export interface MealsRepositoryOptions {
  maxMealsPerUser?: number;
  maxPhotoBytesPerUser?: number;
  inlineThumbBudgetBytes?: number;
}

export class MealQuotaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MealQuotaError';
  }
}

function sha256Hex(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function safeUserDirSegment(userId: string): string {
  if (SAFE_USER_SEGMENT_RE.test(userId)) return userId;
  return `u_${crypto.createHash('sha256').update(userId).digest('hex')}`;
}

function isJpegBuffer(buf: Buffer): boolean {
  return buf.byteLength >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}

interface WrittenPhotoFiles {
  photoRelPath: string;
  thumbRelPath: string | null;
  photoSha256: string;
  photoWidth: number | null;
  photoHeight: number | null;
  createdRelPaths: string[];
}

/**
 * Multi-user meal log persistence combining SQLite `meal_logs` metadata with isolated,
 * symlink-safe, atomically written JPEG files under `<dataDir>/meals/<userId>/`
 * (or an in-memory map when constructed against an `:memory:` SQLite database in unit tests).
 *
 * Kept intentionally separate from `MetricsRepository` so Xiaomi cache clears and
 * `pruneOldMetrics()` never destroy user-authored meal photos.
 */
export class MealsRepository {
  private readonly mediaRootDir: string | null;
  private readonly memBlobs = new Map<string, Buffer>();
  private readonly maxMealsPerUser: number;
  private readonly maxPhotoBytesPerUser: number;
  private readonly inlineThumbBudgetBytes: number;

  constructor(
    private readonly db: DatabaseSync,
    mediaRootDir: string | null,
    options: MealsRepositoryOptions = {},
  ) {
    this.mediaRootDir = mediaRootDir ? path.resolve(mediaRootDir) : null;
    this.maxMealsPerUser = options.maxMealsPerUser ?? DEFAULT_MAX_MEALS_PER_USER;
    this.maxPhotoBytesPerUser = options.maxPhotoBytesPerUser ?? DEFAULT_MAX_PHOTO_BYTES_PER_USER;
    this.inlineThumbBudgetBytes =
      options.inlineThumbBudgetBytes ?? DEFAULT_INLINE_THUMB_BUDGET_BYTES;
  }

  private memKey(userId: string, relPath: string): string {
    return `${safeUserDirSegment(userId)}/${relPath}`;
  }

  private resolveSafeUserDir(userId: string, createIfMissing: boolean): string | null {
    if (!this.mediaRootDir) return null;
    if (createIfMissing) {
      fs.mkdirSync(this.mediaRootDir, { recursive: true, mode: 0o700 });
    }
    let rootLstat: fs.Stats;
    try {
      rootLstat = fs.lstatSync(this.mediaRootDir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
      throw err;
    }
    if (rootLstat.isSymbolicLink() || !rootLstat.isDirectory()) {
      throw new Error('Invalid meal media root directory.');
    }
    const realRoot = fs.realpathSync(this.mediaRootDir);
    const candidate = path.resolve(realRoot, safeUserDirSegment(userId));
    if (!candidate.startsWith(`${realRoot}${path.sep}`)) {
      throw new Error('Invalid meal media directory.');
    }
    if (createIfMissing) {
      fs.mkdirSync(candidate, { recursive: true, mode: 0o700 });
    }
    let userLstat: fs.Stats;
    try {
      userLstat = fs.lstatSync(candidate);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
      throw err;
    }
    if (userLstat.isSymbolicLink() || !userLstat.isDirectory()) {
      throw new Error('Invalid meal media directory.');
    }
    const realUserDir = fs.realpathSync(candidate);
    if (!realUserDir.startsWith(`${realRoot}${path.sep}`)) {
      throw new Error('Invalid meal media directory.');
    }
    return realUserDir;
  }

  private writeBlob(userId: string, relPath: string, bytes: Uint8Array): void {
    if (!SAFE_FILE_NAME_RE.test(relPath)) {
      throw new Error('Invalid meal media filename.');
    }
    if (!this.mediaRootDir) {
      this.memBlobs.set(this.memKey(userId, relPath), Buffer.from(bytes));
      return;
    }
    const userDir = this.resolveSafeUserDir(userId, true)!;
    const target = path.resolve(userDir, relPath);
    if (!target.startsWith(`${userDir}${path.sep}`)) {
      throw new Error('Invalid meal media path.');
    }
    const tmp = path.resolve(userDir, `.${relPath}.${crypto.randomBytes(6).toString('hex')}.tmp`);
    let fd: number | null = null;
    try {
      fd = fs.openSync(
        tmp,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | O_NOFOLLOW,
        0o600,
      );
      fs.writeFileSync(fd, bytes);
      try {
        fs.fchmodSync(fd, 0o600);
      } catch {
        // Best-effort permission hardening on filesystems supporting fchmod
      }
      fs.closeSync(fd);
      fd = null;
      fs.renameSync(tmp, target);
    } catch (err) {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
      }
      try {
        fs.unlinkSync(tmp);
      } catch {
        // ignore cleanup failure
      }
      throw err;
    }
  }

  private resolveUserDirOnce(userId: string): string | null {
    try {
      return this.resolveSafeUserDir(userId, false);
    } catch {
      return null;
    }
  }

  private readBlob(
    userId: string,
    relPath: string | null,
    preResolvedUserDir?: string | null,
  ): Buffer | null {
    if (!relPath || !SAFE_FILE_NAME_RE.test(relPath)) return null;
    if (!this.mediaRootDir) {
      const buf = this.memBlobs.get(this.memKey(userId, relPath)) ?? null;
      return buf && isJpegBuffer(buf) ? buf : null;
    }
    const userDir =
      preResolvedUserDir !== undefined ? preResolvedUserDir : this.resolveUserDirOnce(userId);
    if (!userDir) return null;
    const target = path.resolve(userDir, relPath);
    if (!target.startsWith(`${userDir}${path.sep}`)) return null;
    let fd: number | null = null;
    try {
      if (O_NOFOLLOW === 0 && fs.lstatSync(target).isSymbolicLink()) return null;
      fd = fs.openSync(target, fs.constants.O_RDONLY | O_NOFOLLOW);
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.size < 4 || st.size > 4 * 1024 * 1024) return null;
      const buf = fs.readFileSync(fd);
      return isJpegBuffer(buf) ? buf : null;
    } catch {
      return null;
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
      }
    }
  }

  private statBlobSize(
    userId: string,
    relPath: string | null,
    preResolvedUserDir?: string | null,
  ): number {
    if (!relPath || !SAFE_FILE_NAME_RE.test(relPath)) return 0;
    if (!this.mediaRootDir) {
      return this.memBlobs.get(this.memKey(userId, relPath))?.byteLength ?? 0;
    }
    const userDir =
      preResolvedUserDir !== undefined ? preResolvedUserDir : this.resolveUserDirOnce(userId);
    if (!userDir) return 0;
    const target = path.resolve(userDir, relPath);
    if (!target.startsWith(`${userDir}${path.sep}`)) return 0;
    try {
      const st = fs.lstatSync(target);
      return !st.isSymbolicLink() && st.isFile() ? st.size : 0;
    } catch {
      return 0;
    }
  }

  private deleteBlob(userId: string, relPath: string | null): void {
    if (!relPath || !SAFE_FILE_NAME_RE.test(relPath)) return;
    if (!this.mediaRootDir) {
      this.memBlobs.delete(this.memKey(userId, relPath));
      return;
    }
    let userDir: string | null;
    try {
      userDir = this.resolveSafeUserDir(userId, false);
    } catch {
      return;
    }
    if (!userDir) return;
    const target = path.resolve(userDir, relPath);
    if (!target.startsWith(`${userDir}${path.sep}`)) return;
    try {
      // Unlink directly (without existsSync) so dangling symlinks are also removed.
      fs.unlinkSync(target);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        console.warn('[MiBand Pulse] Failed to remove meal media file:', (err as NodeJS.ErrnoException)?.code ?? 'ERR');
      }
    }
  }

  private persistPhotoFiles(
    userId: string,
    mealId: string,
    photo: NormalizedMealPhoto,
  ): WrittenPhotoFiles {
    const hash = sha256Hex(photo.photo.bytes);
    const rev = hash.slice(0, 12);
    // Append a random nonce so re-uploading identical bytes never collides with or
    // deletes live committed files on write/SQLite rollback.
    const nonce = crypto.randomBytes(4).toString('hex');
    const photoRelPath = `${mealId}_${rev}_${nonce}.jpg`;
    const thumbSource =
      photo.thumb ??
      (photo.photo.bytes.byteLength <= MEAL_MAX_THUMB_BYTES ? photo.photo : null);
    const thumbRelPath = thumbSource ? `${mealId}_${rev}_${nonce}_thumb.jpg` : null;
    const createdRelPaths: string[] = [];

    try {
      this.writeBlob(userId, photoRelPath, photo.photo.bytes);
      createdRelPaths.push(photoRelPath);
      if (thumbRelPath && thumbSource) {
        this.writeBlob(userId, thumbRelPath, thumbSource.bytes);
        createdRelPaths.push(thumbRelPath);
      }
    } catch (err) {
      for (const rel of createdRelPaths) this.deleteBlob(userId, rel);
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

  private toPublicRecord(
    userId: string,
    row: StoredMealRow,
    inlineBudget?: { remainingBytes: number },
    preResolvedUserDir?: string | null,
  ): MealLogRecord {
    const hasPhoto = Boolean(row.photoRelPath);
    let thumbDataUrl: string | null = null;
    // Never fall back to reading full `photoRelPath` synchronously in list calls:
    // `persistPhotoFiles` already populates `thumbRelPath` when `photo <= MEAL_MAX_THUMB_BYTES`.
    // When `thumbDataUrl` is null (or budget exhausted), clients fetch `?variant=thumb` on demand.
    if (hasPhoto && row.thumbRelPath && (!inlineBudget || inlineBudget.remainingBytes >= 4)) {
      const size = this.statBlobSize(userId, row.thumbRelPath, preResolvedUserDir);
      if (
        size >= 4 &&
        size <= MEAL_MAX_THUMB_BYTES &&
        (!inlineBudget || size <= inlineBudget.remainingBytes)
      ) {
        const buf = this.readBlob(userId, row.thumbRelPath, preResolvedUserDir);
        if (buf && buf.byteLength <= MEAL_MAX_THUMB_BYTES) {
          thumbDataUrl = `data:image/jpeg;base64,${buf.toString('base64')}`;
          if (inlineBudget) {
            inlineBudget.remainingBytes -= buf.byteLength;
          }
        }
      }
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
      thumbDataUrl,
      aiMetaJson: row.aiMetaJson,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  getRowById(userId: string, id: string): StoredMealRow | null {
    const raw = this.db
      .prepare('SELECT * FROM meal_logs WHERE user_id = ? AND id = ? LIMIT 1')
      .get(userId, id) as unknown as RawMealSqlRow | undefined;
    return raw ? mapMealRow(raw) : null;
  }

  getById(userId: string, id: string): MealLogRecord | null {
    const row = this.getRowById(userId, id);
    return row ? this.toPublicRecord(userId, row) : null;
  }

  listByDate(userId: string, date: string): MealsDayResponse {
    const raws = this.db
      .prepare(
        `SELECT * FROM meal_logs
         WHERE user_id = ? AND date = ?
         ORDER BY eaten_ts ASC, id ASC
         LIMIT ?`,
      )
      .all(userId, date, MEAL_DAY_MAX_LIMIT) as unknown as RawMealSqlRow[];
    const budget = { remainingBytes: this.inlineThumbBudgetBytes };
    const userDir = this.resolveUserDirOnce(userId);
    const meals = raws.map((r) => this.toPublicRecord(userId, mapMealRow(r), budget, userDir));
    return {
      date,
      meals,
      summary: summarizeDailyMeals(meals),
    };
  }

  listHistory(userId: string, query: MealsHistoryQuery): MealsHistoryResponse {
    const where: string[] = ['user_id = ?'];
    const params: Array<string | number> = [userId];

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

    const fetchLimit = query.limit + 1;
    params.push(fetchLimit);

    const raws = this.db
      .prepare(
        `SELECT * FROM meal_logs
         WHERE ${where.join(' AND ')}
         ORDER BY eaten_ts DESC, id DESC
         LIMIT ?`,
      )
      .all(...params) as unknown as RawMealSqlRow[];

    const hasMore = raws.length > query.limit;
    const slice = hasMore ? raws.slice(0, query.limit) : raws;
    const budget = { remainingBytes: this.inlineThumbBudgetBytes };
    const userDir = this.resolveUserDirOnce(userId);
    const meals = slice.map((r) => this.toPublicRecord(userId, mapMealRow(r), budget, userDir));
    const last = slice[slice.length - 1];

    return {
      meals,
      hasMore,
      nextCursor:
        hasMore && last
          ? { eatenTs: Number(last.eaten_ts), id: String(last.id) }
          : null,
    };
  }

  getDatesInRange(userId: string, from: string, to: string): MealDatesResponse {
    const raws = this.db
      .prepare(
        `SELECT date, COUNT(*) as cnt
         FROM meal_logs
         WHERE user_id = ? AND date >= ? AND date <= ?
         GROUP BY date
         ORDER BY date ASC`,
      )
      .all(userId, from, to) as unknown as Array<{ date: string; cnt: number }>;
    const counts: Record<string, number> = {};
    for (const r of raws) {
      counts[String(r.date)] = Number(r.cnt);
    }
    return { from, to, counts };
  }

  getStorageInfo(userId: string): MealStorageInfo {
    const raws = this.db
      .prepare('SELECT photo_rel_path, thumb_rel_path FROM meal_logs WHERE user_id = ?')
      .all(userId) as unknown as Array<{
      photo_rel_path: string | null;
      thumb_rel_path: string | null;
    }>;
    const userDir = this.resolveUserDirOnce(userId);
    let photoCount = 0;
    let photoBytes = 0;
    for (const r of raws) {
      if (r.photo_rel_path) {
        photoCount += 1;
        photoBytes += this.statBlobSize(userId, r.photo_rel_path, userDir);
      }
      if (r.thumb_rel_path) {
        photoBytes += this.statBlobSize(userId, r.thumb_rel_path, userDir);
      }
    }
    return {
      count: raws.length,
      photoCount,
      photoBytes,
    };
  }

  private assertQuota(userId: string, deltaCount: number, deltaPhotoBytes: number): void {
    if (deltaCount > 0) {
      const row = this.db
        .prepare('SELECT COUNT(*) AS cnt FROM meal_logs WHERE user_id = ?')
        .get(userId) as unknown as { cnt: number } | undefined;
      const count = Number(row?.cnt ?? 0);
      if (count + deltaCount > this.maxMealsPerUser) {
        throw new MealQuotaError(`Meal log limit reached (max ${this.maxMealsPerUser} entries).`);
      }
    }
    if (deltaPhotoBytes > 0) {
      const info = this.getStorageInfo(userId);
      if (info.photoBytes + deltaPhotoBytes > this.maxPhotoBytesPerUser) {
        const limitMb = Math.round(this.maxPhotoBytesPerUser / (1024 * 1024));
        throw new MealQuotaError(`Meal photo storage quota exceeded (max ${limitMb} MB).`);
      }
    }
  }

  private estimateIncomingPhotoBytes(photo: NormalizedMealPhoto | null): number {
    if (!photo) return 0;
    const thumbBytes =
      photo.thumb?.bytes.byteLength ??
      (photo.photo.bytes.byteLength <= MEAL_MAX_THUMB_BYTES ? photo.photo.bytes.byteLength : 0);
    return photo.photo.bytes.byteLength + thumbBytes;
  }

  create(
    userId = DEFAULT_USER_ID,
    input: NormalizedCreateMeal,
    nowSec = Math.floor(Date.now() / 1000),
  ): MealLogRecord {
    this.assertQuota(userId, 1, this.estimateIncomingPhotoBytes(input.photo));
    const id = generateMealId();
    const written = input.photo ? this.persistPhotoFiles(userId, id, input.photo) : null;

    try {
      this.db
        .prepare(
          `INSERT INTO meal_logs (
            user_id, id, date, eaten_ts, tz_offset_min, meal_type,
            title, notes, calories, protein_g, carbs_g, fat_g,
            photo_rel_path, thumb_rel_path, photo_sha256, photo_width, photo_height,
            ai_meta_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          userId,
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
        );
    } catch (err) {
      if (written) {
        for (const rel of written.createdRelPaths) this.deleteBlob(userId, rel);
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
    return this.toPublicRecord(userId, row);
  }

  update(
    userId: string,
    id: string,
    raw: Record<string, unknown>,
    opts: { nowSec?: number; timeZone: string },
  ): { ok: true; meal: MealLogRecord } | { ok: false; status: 400 | 404 | 413; error: string } {
    const existing = this.getRowById(userId, id);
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
    if (next.photo) {
      const prevBytes =
        this.statBlobSize(userId, existing.photoRelPath) +
        this.statBlobSize(userId, existing.thumbRelPath);
      const incoming = this.estimateIncomingPhotoBytes(next.photo);
      if (incoming > prevBytes) {
        try {
          this.assertQuota(userId, 0, incoming - prevBytes);
        } catch (err) {
          if (err instanceof MealQuotaError) {
            return { ok: false, status: 413, error: err.message };
          }
          throw err;
        }
      }
    }

    const written = next.photo ? this.persistPhotoFiles(userId, id, next.photo) : null;
    const rollbackWritten = () => {
      if (!written) return;
      for (const rel of written.createdRelPaths) {
        if (rel !== existing.photoRelPath && rel !== existing.thumbRelPath) {
          this.deleteBlob(userId, rel);
        }
      }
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
      const res = this.db
        .prepare(
          `UPDATE meal_logs
           SET date = ?, eaten_ts = ?, tz_offset_min = ?, meal_type = ?,
               title = ?, notes = ?, calories = ?, protein_g = ?, carbs_g = ?, fat_g = ?,
               photo_rel_path = ?, thumb_rel_path = ?, photo_sha256 = ?,
               photo_width = ?, photo_height = ?, ai_meta_json = ?, updated_at = ?
           WHERE user_id = ? AND id = ?`,
        )
        .run(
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
          userId,
          id,
        );
      changes = Number(res.changes ?? 0);
    } catch (err) {
      rollbackWritten();
      throw err;
    }

    if (changes === 0) {
      rollbackWritten();
      return { ok: false, status: 404, error: 'Meal log not found.' };
    }

    if (existing.photoRelPath && existing.photoRelPath !== nextPhotoRel) {
      this.deleteBlob(userId, existing.photoRelPath);
    }
    if (existing.thumbRelPath && existing.thumbRelPath !== nextThumbRel) {
      this.deleteBlob(userId, existing.thumbRelPath);
    }

    const updated = this.getRowById(userId, id);
    if (!updated) {
      return { ok: false, status: 404, error: 'Meal log not found.' };
    }
    return { ok: true, meal: this.toPublicRecord(userId, updated) };
  }

  delete(userId: string, id: string): boolean {
    const existing = this.getRowById(userId, id);
    if (!existing) return false;
    const result = this.db
      .prepare('DELETE FROM meal_logs WHERE user_id = ? AND id = ?')
      .run(userId, id);
    const deleted = Number(result.changes ?? 0) > 0;
    if (deleted) {
      this.deleteBlob(userId, existing.photoRelPath);
      this.deleteBlob(userId, existing.thumbRelPath);
    }
    return deleted;
  }

  deleteAllForUser(userId: string): number {
    const result = this.db.prepare('DELETE FROM meal_logs WHERE user_id = ?').run(userId);
    this.cleanupUserMedia(userId);
    return Number(result.changes ?? 0);
  }

  /** Removes all stored meal photo files for `userId` (invoked on delete-all or user deletion). */
  cleanupUserMedia(userId: string): void {
    const prefix = `${safeUserDirSegment(userId)}/`;
    for (const key of [...this.memBlobs.keys()]) {
      if (key.startsWith(prefix)) this.memBlobs.delete(key);
    }
    let userDir: string | null = null;
    try {
      userDir = this.resolveSafeUserDir(userId, false);
    } catch (err) {
      console.warn(
        '[MiBand Pulse] Refused to remove unsafe meal media directory:',
        (err as NodeJS.ErrnoException)?.code ?? 'INVALID_DIR',
      );
      return;
    }
    if (!userDir) return;
    try {
      fs.rmSync(userDir, { recursive: true, force: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        console.warn(
          '[MiBand Pulse] Failed to clean up meal media directory:',
          (err as NodeJS.ErrnoException)?.code ?? 'ERR',
        );
      }
    }
  }

  getPhotoBytes(
    userId: string,
    id: string,
    variant: 'full' | 'thumb',
  ): { bytes: Buffer; contentHash: string } | null {
    const existing = this.getRowById(userId, id);
    if (!existing || !existing.photoRelPath) return null;
    const isThumb = variant === 'thumb' && Boolean(existing.thumbRelPath);
    const rel = isThumb ? existing.thumbRelPath : existing.photoRelPath;
    const bytes = this.readBlob(userId, rel);
    if (!bytes) return null;
    // Hash the actual returned thumbnail bytes so replacing a thumb while keeping the same
    // full photo never serves a stale immutable/304 response.
    const contentHash = isThumb ? sha256Hex(bytes) : (existing.photoSha256 ?? sha256Hex(bytes));
    return { bytes, contentHash };
  }
}
