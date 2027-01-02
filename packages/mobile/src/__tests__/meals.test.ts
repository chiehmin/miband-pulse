import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Directory } from '@capacitor/filesystem';

const { mockFsDeleteFile } = vi.hoisted(() => ({
  mockFsDeleteFile: vi.fn(),
}));

vi.mock('@capacitor/filesystem', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@capacitor/filesystem')>();
  return {
    ...actual,
    Filesystem: {
      deleteFile: mockFsDeleteFile,
      mkdir: vi.fn(),
      getUri: vi.fn(),
      writeFile: vi.fn(),
      rmdir: vi.fn(),
      readdir: vi.fn(async () => ({ files: [] })),
    },
  };
});
import {
  normalizeCreateMealInput,
  STANDALONE_SQLITE_SCHEMA_STATEMENTS,
  type MealLogRecord,
  type MealsDayResponse,
  type MealsHistoryResponse,
  type MealStorageInfo,
  type MiHttpTransport,
} from '@miband-pulse/core';
import {
  deleteCameraTempFile,
  InMemoryMealFileStore,
  type MealMediaFileStore,
} from '../native/mealMedia';
import { createDefaultMealStore, SqliteMobileMealStore } from '../native/mealStore';
import { createMobileBackendAdapter } from '../native/mobileBackend';
import { InMemoryCredentialStore } from '../native/secureCredentials';
import { InMemoryHealthStore, type SqliteExecutor } from '../native/sqliteStore';

function makeJpegDataUrl(seed: number, extraBytes = 20): string {
  const bytes = new Uint8Array(4 + extraBytes);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  bytes[3] = 0xe0;
  for (let i = 4; i < bytes.length; i++) bytes[i] = (seed + i) & 0xff;
  return `data:image/jpeg;base64,${Buffer.from(bytes).toString('base64')}`;
}

const noopTransport: MiHttpTransport = {
  async request() {
    throw new Error('Unexpected network call');
  },
};

function createNodeSqliteExecutor(): { db: DatabaseSync; executor: SqliteExecutor } {
  const db = new DatabaseSync(':memory:');
  db.exec(STANDALONE_SQLITE_SCHEMA_STATEMENTS.join('\n'));
  const executor: SqliteExecutor = {
    async query<T = Record<string, unknown>>(statement: string, values: unknown[] = []) {
      return db.prepare(statement).all(...(values as Array<string | number | null>)) as unknown as T[];
    },
    async run(statement: string, values: unknown[] = []) {
      const res = db.prepare(statement).run(...(values as Array<string | number | null>));
      return { changes: Number(res.changes ?? 0) };
    },
  };
  return { db, executor };
}

describe('mobile meal logs (backend adapter & SqliteMobileMealStore)', () => {
  it('routes /api/meals* locally and preserves meal logs across clearLocalData()', async () => {
    const store = new InMemoryHealthStore();
    const credentials = new InMemoryCredentialStore();
    const { adapter } = createMobileBackendAdapter({
      store,
      credentials,
      transport: noopTransport,
      getTimeZone: () => 'Asia/Taipei',
      platform: 'android',
    });

    const nowSec = Math.floor(Date.now() / 1000) - 600;
    const created = await adapter.request<{ ok: boolean; meal: MealLogRecord }>('/api/meals', {
      method: 'POST',
      body: JSON.stringify({
        eatenTs: nowSec,
        tzOffsetMin: 480,
        mealType: 'lunch',
        title: 'Grilled salmon bowl',
        calories: 620,
        photoDataUrl: makeJpegDataUrl(5),
      }),
    });
    expect(created.ok).toBe(true);
    expect(created.meal.hasPhoto).toBe(true);
    expect(created.meal.photoUrl).toMatch(/^data:image\/jpeg;base64,/);

    // Clearing cached Xiaomi health metrics must NOT remove meal logs
    await adapter.clearLocalData?.();
    await store.pruneOldData('Asia/Taipei', 120);

    const day = await adapter.request<MealsDayResponse>(`/api/meals?date=${created.meal.date}`);
    expect(day.meals).toHaveLength(1);
    expect(day.summary.calories).toBe(620);

    const history = await adapter.request<MealsHistoryResponse>('/api/meals?q=salmon');
    expect(history.meals).toHaveLength(1);

    const storage = await adapter.request<MealStorageInfo>('/api/meals/storage');
    expect(storage.count).toBe(1);
    expect(storage.photoCount).toBe(1);
    expect(storage.photoBytes).toBeGreaterThan(0);

    // Delete-all requires explicit confirmation
    await expect(
      adapter.request('/api/meals', { method: 'DELETE', body: JSON.stringify({}) }),
    ).rejects.toThrow(/Confirmation required/i);

    const cleared = await adapter.request<{ ok: boolean; deleted: number }>('/api/meals', {
      method: 'DELETE',
      body: JSON.stringify({ confirm: true }),
    });
    expect(cleared).toEqual({ ok: true, deleted: 1 });
  });

  it('executes SqliteMobileMealStore queries cleanly against STANDALONE_SQLITE_SCHEMA_STATEMENTS and rolls back photo files on SQL failure', async () => {
    const { db, executor } = createNodeSqliteExecutor();
    const fileStore = new InMemoryMealFileStore();
    const mealStore = new SqliteMobileMealStore(executor, fileStore);
    const nowSec = Math.floor(Date.now() / 1000) - 3600;

    try {
      const n1 = normalizeCreateMealInput(
        {
          eatenTs: nowSec,
          tzOffsetMin: 480,
          mealType: 'breakfast',
          title: 'Eggs & toast',
          calories: 420,
          photoDataUrl: makeJpegDataUrl(1, 30),
          thumbDataUrl: makeJpegDataUrl(2, 10),
        },
        { nowSec: nowSec + 10, timeZone: 'Asia/Taipei' },
      );
      expect(n1.ok).toBe(true);
      if (!n1.ok) return;
      const m1 = await mealStore.create(n1.value, nowSec);

      const n2 = normalizeCreateMealInput(
        {
          eatenTs: nowSec + 1800,
          tzOffsetMin: 480,
          mealType: 'lunch',
          title: 'Beef noodles',
          notes: 'extra greens',
          calories: 740,
        },
        { nowSec: nowSec + 1810, timeZone: 'Asia/Taipei' },
      );
      expect(n2.ok).toBe(true);
      if (!n2.ok) return;
      await mealStore.create(n2.value, nowSec + 1800);

      const page1 = await mealStore.listHistory({ limit: 1 });
      expect(page1.meals[0].title).toBe('Beef noodles');
      expect(page1.hasMore).toBe(true);

      const page2 = await mealStore.listHistory({
        limit: 1,
        beforeTs: page1.nextCursor?.eatenTs,
        beforeId: page1.nextCursor?.id,
      });
      expect(page2.meals[0].title).toBe('Eggs & toast');
      expect(page2.hasMore).toBe(false);

      const search = await mealStore.listHistory({ limit: 10, q: 'GREENS' });
      expect(search.meals.map((m) => m.title)).toEqual(['Beef noodles']);

      const dates = await mealStore.getDatesInRange(m1.date, m1.date);
      expect(dates.counts[m1.date]).toBe(2);

      // Update replacing photo removes old file reference
      const prevPhotoUrl = m1.photoUrl;
      const upd = await mealStore.update(
        m1.id,
        { photoDataUrl: makeJpegDataUrl(77, 32) },
        { nowSec: nowSec + 2000, timeZone: 'Asia/Taipei' },
      );
      expect(upd.ok).toBe(true);
      if (upd.ok) {
        expect(upd.meal.photoUrl).not.toBe(prevPhotoUrl);
      }

      // Failing SQLite write cleans up newly persisted photo files
      let deletedOnRollback = 0;
      const trackingFiles = new InMemoryMealFileStore();
      const origDelete = trackingFiles.deleteFile.bind(trackingFiles);
      trackingFiles.deleteFile = async (rel: string) => {
        deletedOnRollback += 1;
        return origDelete(rel);
      };
      const failingStore = new SqliteMobileMealStore(
        {
          query: async () => [],
          run: async () => {
            throw new Error('SQLITE_FULL');
          },
        },
        trackingFiles,
      );
      await expect(failingStore.create(n1.value, nowSec)).rejects.toThrow('SQLITE_FULL');
      expect(deletedOnRollback).toBe(2);

      // Same-photo update rollback must preserve existing committed files
      const samePhoto = makeJpegDataUrl(42, 24);
      const nSame = normalizeCreateMealInput(
        { title: 'Keep photo', photoDataUrl: samePhoto },
        { nowSec: nowSec + 2500, timeZone: 'UTC' },
      );
      expect(nSame.ok).toBe(true);
      if (!nSame.ok) return;
      const savedSame = await mealStore.create(nSame.value, nowSec + 2500);
      db.exec(`
        CREATE TRIGGER fail_mobile_update BEFORE UPDATE ON meal_logs
        BEGIN SELECT RAISE(ABORT, 'SQLITE_FULL'); END;
      `);
      await expect(
        mealStore.update(savedSame.id, { photoDataUrl: samePhoto }, { nowSec: nowSec + 2600, timeZone: 'UTC' }),
      ).rejects.toThrow('SQLITE_FULL');
      db.exec('DROP TRIGGER fail_mobile_update;');
      const afterFail = await mealStore.getById(savedSame.id);
      expect(afterFail?.photoUrl).toBe(savedSame.photoUrl);

      // Non-ASCII exact-case search matches via foldAsciiLower
      const nAccent = normalizeCreateMealInput(
        { title: 'Éclair Café', calories: 290 },
        { nowSec: nowSec + 2700, timeZone: 'UTC' },
      );
      expect(nAccent.ok).toBe(true);
      if (nAccent.ok) {
        await mealStore.create(nAccent.value, nowSec + 2700);
        const foundAccent = await mealStore.listHistory({ limit: 10, q: 'Éclair' });
        expect(foundAccent.meals.map((m) => m.title)).toEqual(['Éclair Café']);
      }

      // Concurrent update + delete are serialized (no orphaned files or dangling rows)
      const [updRes, delRes] = await Promise.all([
        mealStore.update(savedSame.id, { photoDataUrl: makeJpegDataUrl(88, 28) }, { nowSec: nowSec + 2800, timeZone: 'UTC' }),
        mealStore.delete(savedSame.id),
      ]);
      expect(updRes.ok).toBe(true);
      expect(delRes).toBe(true);
      expect(await mealStore.getById(savedSame.id)).toBeNull();
    } finally {
      db.close();
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    mockFsDeleteFile.mockReset();
  });

  it('declares all required @capacitor/camera iOS usage keys, excludes meal dirs from Android backup, and forwards custom fileStore', async () => {
    const mobileRoot = path.resolve(__dirname, '../..');
    const plist = fs.readFileSync(path.join(mobileRoot, 'ios/App/App/Info.plist'), 'utf8');
    expect(plist).toContain('<key>NSCameraUsageDescription</key>');
    expect(plist).toContain('<key>NSPhotoLibraryUsageDescription</key>');
    expect(plist).toContain('<key>NSPhotoLibraryAddUsageDescription</key>');

    const privacy = fs.readFileSync(path.join(mobileRoot, 'ios/App/App/PrivacyInfo.xcprivacy'), 'utf8');
    expect(privacy).toContain('NSPrivacyAccessedAPICategoryFileTimestamp');
    expect(privacy).toContain('C617.1');

    const extractRules = fs.readFileSync(
      path.join(mobileRoot, 'android/app/src/main/res/xml/data_extraction_rules.xml'),
      'utf8',
    );
    expect(extractRules).toContain('path="meals"');
    expect(extractRules).toContain('path="Pictures"');

    const backupRules = fs.readFileSync(
      path.join(mobileRoot, 'android/app/src/main/res/xml/backup_rules.xml'),
      'utf8',
    );
    expect(backupRules).toContain('path="meals"');
    expect(backupRules).toContain('path="Pictures"');

    // createDefaultMealStore honors caller-supplied fileStore for InMemoryHealthStore
    const customWrite = vi.fn(async () => undefined);
    const customFiles: MealMediaFileStore = {
      writeJpeg: customWrite,
      deleteFile: async () => undefined,
      deleteAll: async () => undefined,
      resolveDisplayUrl: async () => 'data:image/jpeg;base64,/9j/4AA=',
      getTotalBytes: async () => 10,
    };
    const inMemMealStore = createDefaultMealStore(new InMemoryHealthStore(), customFiles);
    const normalized = normalizeCreateMealInput(
      { title: 'Custom store', photoDataUrl: makeJpegDataUrl(9, 16) },
      { nowSec: Math.floor(Date.now() / 1000), timeZone: 'UTC' },
    );
    expect(normalized.ok).toBe(true);
    if (normalized.ok) {
      await inMemMealStore.create(normalized.value, Math.floor(Date.now() / 1000));
    }
    // Small JPEG (<= MEAL_MAX_THUMB_BYTES) writes both full and thumbnail variants to customFiles
    expect(customWrite).toHaveBeenCalledTimes(2);
  });

  it('deletes camera temp files using explicit Directory roots and never falls back to raw URIs on Android', async () => {
    mockFsDeleteFile.mockRejectedValue(new Error('missing'));

    // Android app-private Pictures -> Directory.External only (no raw-URI fallback on failure)
    await deleteCameraTempFile(
      'file:///storage/emulated/0/Android/data/dev.cmwang.mibandpulse/files/Pictures/JPEG_1.jpg',
      'android',
    );
    expect(mockFsDeleteFile).toHaveBeenCalledTimes(1);
    expect(mockFsDeleteFile).toHaveBeenLastCalledWith({
      directory: Directory.External,
      path: 'Pictures/JPEG_1.jpg',
    });

    // Android app-private external cache -> Directory.ExternalCache (before generic /cache/)
    mockFsDeleteFile.mockClear();
    await deleteCameraTempFile(
      'file:///storage/emulated/0/Android/data/dev.cmwang.mibandpulse/cache/JPEG_2.jpg',
      'android',
    );
    expect(mockFsDeleteFile).toHaveBeenCalledTimes(1);
    expect(mockFsDeleteFile).toHaveBeenLastCalledWith({
      directory: Directory.ExternalCache,
      path: 'JPEG_2.jpg',
    });

    // Android internal cache -> Directory.Cache
    mockFsDeleteFile.mockClear();
    await deleteCameraTempFile(
      'file:///data/user/0/dev.cmwang.mibandpulse/cache/123.1767330000000.jpg',
      'android',
    );
    expect(mockFsDeleteFile).toHaveBeenCalledTimes(1);
    expect(mockFsDeleteFile).toHaveBeenLastCalledWith({
      directory: Directory.Cache,
      path: '123.1767330000000.jpg',
    });

    // Unknown paths, nested subdirs, query-spoofed paths, content://, non-temp iOS/web paths,
    // and encoded or malformed percent-encoding -> fail closed (never invoked)
    mockFsDeleteFile.mockClear();
    await deleteCameraTempFile('file:///storage/emulated/0/DCIM/Camera/IMG_1.jpg', 'android');
    await deleteCameraTempFile('file:///storage/emulated/0/Pictures/IMG_1.jpg', 'android');
    await deleteCameraTempFile(
      'file:///storage/emulated/0/Android/data/dev.cmwang.mibandpulse/files/Pictures/sub/JPEG_1.jpg',
      'android',
    );
    await deleteCameraTempFile('content://media/picker/0/1', 'android');
    await deleteCameraTempFile('file:///storage/emulated/0/Android/data/x/cache/%2e%2e', 'android');
    await deleteCameraTempFile(
      'file:///storage/emulated/0/Android/data/x/cache/%2e%2e%2fsecret%ZZ',
      'android',
    );
    await deleteCameraTempFile('file:///tmp/%2e%2e', 'ios');
    await deleteCameraTempFile('file:///tmp/..%2Fsecret%ZZ', 'ios');
    await deleteCameraTempFile(
      'file:///var/mobile/Containers/Data/Application/UUID/Documents/meals/keep.jpg',
      'ios',
    );
    await deleteCameraTempFile(
      'file:///var/mobile/Containers/Data/Application/UUID/tmp/../Documents/miband_pulseSQLite.db',
      'ios',
    );
    await deleteCameraTempFile(
      'file:///var/mobile/Containers/Data/Application/UUID/Documents/keep.jpg?x=/tmp/',
      'ios',
    );
    await deleteCameraTempFile('file:///tmp/photo-1.jpg', 'web');
    expect(mockFsDeleteFile).not.toHaveBeenCalled();

    // iOS tmp -> Directory.Temporary (no raw-URI fallback needed when succeeded)
    mockFsDeleteFile.mockResolvedValueOnce(undefined);
    await deleteCameraTempFile(
      'file:///var/mobile/Containers/Data/Application/UUID/tmp/photo-1.jpg',
      'ios',
    );
    expect(mockFsDeleteFile).toHaveBeenCalledTimes(1);
    expect(mockFsDeleteFile).toHaveBeenLastCalledWith({
      directory: Directory.Temporary,
      path: 'photo-1.jpg',
    });
  });
});
