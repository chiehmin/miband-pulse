import { describe, expect, it } from 'vitest';
import {
  buildMetricSchemaStatements,
  escapeSqlLike,
  foldAsciiLower,
  inferMealTypeFromHour,
  isMealDateRangeValid,
  isValidMealId,
  MEAL_HISTORY_MAX_LIMIT,
  MEAL_MAX_PHOTO_BYTES,
  MEAL_MAX_THUMB_BYTES,
  normalizeCreateMealInput,
  normalizeUpdateMealInput,
  parseJpegDataUrl,
  parseMealHistoryQuery,
  SCHEMA_VERSION,
  STANDALONE_SQLITE_SCHEMA_STATEMENTS,
  summarizeDailyMeals,
  type StoredMealRow,
} from '../index.js';

function makeJpegDataUrl(payloadBytes = 16): string {
  const bytes = new Uint8Array(4 + payloadBytes);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  bytes[3] = 0xe0;
  for (let i = 4; i < bytes.length; i++) bytes[i] = i & 0xff;
  return `data:image/jpeg;base64,${Buffer.from(bytes).toString('base64')}`;
}

describe('meal schema & domain helpers', () => {
  it('defines meal_logs and indexes in unified schema v10 honoring Android SQLCipher rules', () => {
    expect(SCHEMA_VERSION).toBe(10);
    const standalone = STANDALONE_SQLITE_SCHEMA_STATEMENTS;
    expect(standalone.some((s) => s.includes('CREATE TABLE IF NOT EXISTS meal_logs'))).toBe(true);
    expect(standalone.some((s) => s.includes('reasoning_effort TEXT'))).toBe(true);
    expect(standalone.some((s) => s.includes('idx_meals_date_ts'))).toBe(true);
    expect(standalone.some((s) => s.includes('idx_meals_eaten_ts'))).toBe(true);
    for (const stmt of standalone) {
      expect(stmt.trim().endsWith(';')).toBe(true);
      expect(stmt.toUpperCase()).not.toContain('PRAGMA ');
    }

    const multi = buildMetricSchemaStatements({ multiUser: true });
    const mealTable = multi.find((s) => s.includes('CREATE TABLE IF NOT EXISTS meal_logs')) ?? '';
    expect(mealTable).toContain('user_id TEXT NOT NULL');
    expect(mealTable).toContain('PRIMARY KEY (user_id, id)');
    expect(mealTable).toContain('ON DELETE CASCADE');
  });

  it('infers default meal type from local hour', () => {
    expect(inferMealTypeFromHour(7)).toBe('breakfast');
    expect(inferMealTypeFromHour(12)).toBe('lunch');
    expect(inferMealTypeFromHour(15)).toBe('snack');
    expect(inferMealTypeFromHour(19)).toBe('dinner');
    expect(inferMealTypeFromHour(23)).toBe('snack');
    expect(inferMealTypeFromHour(2)).toBe('snack');
  });

  it('validates JPEG data URLs strictly by prefix, base64, magic bytes, and size', () => {
    const valid = parseJpegDataUrl(makeJpegDataUrl(32), MEAL_MAX_PHOTO_BYTES);
    expect(valid).not.toBeNull();
    expect(valid?.bytes.byteLength).toBe(36);

    // PNG header disguised as JPEG data URL
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]).toString('base64');
    expect(parseJpegDataUrl(`data:image/jpeg;base64,${pngBytes}`, 1024)).toBeNull();

    // Wrong MIME prefix
    expect(parseJpegDataUrl('data:image/png;base64,/9j/4AAQ', 1024)).toBeNull();

    // Oversized
    expect(parseJpegDataUrl(makeJpegDataUrl(100), 50)).toBeNull();

    // Malformed base64
    expect(parseJpegDataUrl('data:image/jpeg;base64,not!valid!', 1024)).toBeNull();
  });

  it('normalizes create meal input and rejects empty or out-of-range payloads', () => {
    const nowSec = 1767330000; // 2026-01-02T05:00:00Z (13:00 UTC+8)
    const empty = normalizeCreateMealInput({}, { nowSec, timeZone: 'Asia/Taipei' });
    expect(empty.ok).toBe(false);

    const photoOnly = normalizeCreateMealInput(
      { photoDataUrl: makeJpegDataUrl(20), tzOffsetMin: 480, eatenTs: nowSec },
      { nowSec, timeZone: 'Asia/Taipei' },
    );
    expect(photoOnly.ok).toBe(true);
    if (photoOnly.ok) {
      expect(photoOnly.value.date).toBe('2026-01-02');
      expect(photoOnly.value.mealType).toBe('lunch');
      expect(photoOnly.value.photo?.photo.bytes.byteLength).toBe(24);
    }

    // Timezone offset flips calendar date accurately across midnight
    const midnightUtc = Date.UTC(2026, 0, 2, 16, 30) / 1000; // 00:30 on Jan 3 in UTC+8
    const lateSnack = normalizeCreateMealInput(
      { title: '  Midnight tea  ', eatenTs: midnightUtc, tzOffsetMin: 480, calories: 85.4, proteinG: 2.26 },
      { nowSec: midnightUtc + 60, timeZone: 'UTC' },
    );
    expect(lateSnack.ok).toBe(true);
    if (lateSnack.ok) {
      expect(lateSnack.value.date).toBe('2026-01-03');
      expect(lateSnack.value.mealType).toBe('snack');
      expect(lateSnack.value.title).toBe('Midnight tea');
      expect(lateSnack.value.calories).toBe(85);
      expect(lateSnack.value.proteinG).toBe(2.3);
    }

    const negCal = normalizeCreateMealInput({ title: 'x', calories: -10 }, { nowSec, timeZone: 'UTC' });
    expect(negCal.ok).toBe(false);

    const badType = normalizeCreateMealInput({ title: 'x', mealType: 'brunch' }, { nowSec, timeZone: 'UTC' });
    expect(badType.ok).toBe(false);
  });

  it('normalizes update meal input and blocks emptying a photo-only meal', () => {
    const existing: StoredMealRow = {
      id: '11111111-1111-4111-8111-111111111111',
      date: '2026-01-02',
      eatenTs: 1767330000,
      tzOffsetMin: 480,
      mealType: 'lunch',
      title: '',
      notes: '',
      calories: null,
      proteinG: null,
      carbsG: null,
      fatG: null,
      photoRelPath: '11111111-1111-4111-8111-111111111111_abc.jpg',
      thumbRelPath: null,
      photoSha256: 'abc',
      photoWidth: 100,
      photoHeight: 100,
      aiMetaJson: null,
      createdAt: 1767330000,
      updatedAt: 1767330000,
    };

    const fail = normalizeUpdateMealInput(
      { removePhoto: true },
      existing,
      { nowSec: 1767330100, timeZone: 'Asia/Taipei' },
    );
    expect(fail.ok).toBe(false);

    const ok = normalizeUpdateMealInput(
      { removePhoto: true, title: 'Ramen', calories: 680 },
      existing,
      { nowSec: 1767330100, timeZone: 'Asia/Taipei' },
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value.removePhoto).toBe(true);
      expect(ok.value.title).toBe('Ramen');
      expect(ok.value.calories).toBe(680);
    }

    const wsUpdate = normalizeUpdateMealInput(
      { tzOffsetMin: '   ' as unknown as number },
      existing,
      { nowSec: 1767330100, timeZone: 'Asia/Taipei' },
    );
    expect(wsUpdate.ok).toBe(true);
    if (wsUpdate.ok) {
      expect(wsUpdate.value.tzOffsetMin).toBeNull();
    }
  });

  it('summarizes daily nutrition and validates helper utilities', () => {
    const summary = summarizeDailyMeals([
      { calories: 350, proteinG: 20.4, carbsG: 40, fatG: 10 },
      { calories: null, proteinG: null, carbsG: null, fatG: null },
      { calories: 520, proteinG: 35.2, carbsG: 50.1, fatG: null },
    ]);
    expect(summary).toEqual({
      mealCount: 3,
      calories: 870,
      proteinG: 55.6,
      carbsG: 90.1,
      fatG: 10,
      hasCalories: true,
      hasMacros: true,
    });

    expect(isValidMealId('11111111-1111-4111-8111-111111111111')).toBe(true);
    expect(isValidMealId('../etc/passwd')).toBe(false);
    expect(isMealDateRangeValid('2026-01-01', '2026-01-31')).toBe(true);
    expect(isMealDateRangeValid('2026-02-30', '2026-03-01')).toBe(false);
    expect(isMealDateRangeValid('2026-03-01', '2026-02-01')).toBe(false);
    expect(isMealDateRangeValid('2024-01-01', '2026-01-01')).toBe(false);
    expect(escapeSqlLike('100%_test\\x')).toBe('100\\%\\_test\\\\x');

    const q = parseMealHistoryQuery({ limit: '500', mealType: 'dinner', q: '  ramen  ' });
    expect(q).toEqual({
      limit: MEAL_HISTORY_MAX_LIMIT,
      mealType: 'dinner',
      q: 'ramen',
      beforeTs: undefined,
      beforeId: undefined,
    });
    expect(MEAL_HISTORY_MAX_LIMIT).toBe(50);

    // Reject boolean coercion & non-string thumbDataUrl
    const nowSec = 1767330000;
    expect(
      normalizeCreateMealInput({ title: 'x', eatenTs: true as unknown as number }, { nowSec, timeZone: 'UTC' }).ok,
    ).toBe(false);
    expect(
      normalizeCreateMealInput({ title: 'x', tzOffsetMin: false as unknown as number }, { nowSec, timeZone: 'UTC' }).ok,
    ).toBe(false);
    expect(
      normalizeCreateMealInput(
        { photoDataUrl: makeJpegDataUrl(10), thumbDataUrl: 123 as unknown as string },
        { nowSec, timeZone: 'UTC' },
      ).ok,
    ).toBe(false);

    // Whitespace-only numeric strings must not coerce via Number('') === 0, and non-number/string dims become null
    const ws = normalizeCreateMealInput(
      {
        title: 'Blank nums',
        calories: '   ' as unknown as number,
        tzOffsetMin: '   ' as unknown as number,
        eatenTs: '   ' as unknown as number,
        photoDataUrl: makeJpegDataUrl(8),
        photoWidth: true as unknown as number,
        photoHeight: {} as unknown as number,
      },
      { nowSec, timeZone: 'UTC' },
    );
    expect(ws.ok).toBe(true);
    if (ws.ok) {
      expect(ws.value.calories).toBeNull();
      expect(ws.value.tzOffsetMin).toBeNull();
      expect(ws.value.eatenTs).toBe(nowSec);
      expect(ws.value.photo?.width).toBeNull();
      expect(ws.value.photo?.height).toBeNull();
    }

    // ASCII-only folding preserves accented Unicode characters for SQLite LOWER() parity
    expect(foldAsciiLower('Éclair CAFE')).toBe('Éclair cafe');

    // Worst-case photo + thumb base64 payload stays comfortably below server's 2 MiB bodyLimit
    const maxB64 =
      Math.ceil(MEAL_MAX_PHOTO_BYTES / 3) * 4 + Math.ceil(MEAL_MAX_THUMB_BYTES / 3) * 4 + 46;
    expect(maxB64 + 8192).toBeLessThan(2 * 1024 * 1024);
  });
});
