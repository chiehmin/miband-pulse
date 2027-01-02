import {
  formatDateWithTzOffset,
  getLocalMinutesWithOffset,
  isValidTzOffsetMin,
} from '../time/index.js';
import {
  type DailyNutritionSummary,
  MEAL_TYPES,
  type MealLogRecord,
  type MealsHistoryQuery,
  type MealType,
  type RawMealSqlRow,
  type StoredMealRow,
} from './types.js';

export const MEAL_TITLE_MAX_LEN = 120;
export const MEAL_NOTES_MAX_LEN = 1000;
export const MEAL_MAX_CALORIES = 20_000;
export const MEAL_MAX_MACRO_G = 2_000;
export const MEAL_MAX_PHOTO_BYTES = 1_300_000;
export const MEAL_MAX_THUMB_BYTES = 150_000;
export const MEAL_MAX_PHOTO_DIM = 8192;
export const MEAL_DAY_MAX_LIMIT = 200;
export const MEAL_HISTORY_DEFAULT_LIMIT = 30;
export const MEAL_HISTORY_MAX_LIMIT = 50;
export const MEAL_SEARCH_MAX_LEN = 100;
export const MEAL_DATES_MAX_SPAN_DAYS = 400;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const JPEG_DATA_URL_PREFIX_RE = /^data:image\/jpeg;base64,/i;
const BASE64_BODY_RE = /^[A-Za-z0-9+/]*={0,2}$/;

const MEAL_TYPE_SET = new Set<string>(MEAL_TYPES);

export function isValidMealId(value: string): boolean {
  return UUID_RE.test(value);
}

export function normalizeMealId(value: string): string | null {
  const trimmed = value.trim().toLowerCase();
  return UUID_RE.test(trimmed) ? trimmed : null;
}

export function isValidMealIsoDate(date: string): boolean {
  const match = ISO_DATE_RE.exec(date);
  if (!match) return false;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isMealDateRangeValid(
  from: string,
  to: string,
  maxSpanDays = MEAL_DATES_MAX_SPAN_DAYS,
): boolean {
  if (!isValidMealIsoDate(from) || !isValidMealIsoDate(to) || from > to) return false;
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  const diffDays = (Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000;
  return diffDays >= 0 && diffDays <= maxSpanDays;
}

export function isMealType(value: unknown): value is MealType {
  return typeof value === 'string' && MEAL_TYPE_SET.has(value);
}

export function inferMealTypeFromHour(hour: number): MealType {
  const h = Number.isFinite(hour) ? ((Math.floor(hour) % 24) + 24) % 24 : 12;
  if (h >= 5 && h < 10) return 'breakfast';
  if (h >= 10 && h < 15) return 'lunch';
  if (h >= 17 && h < 21) return 'dinner';
  return 'snack';
}

export function inferMealTypeFromTimestamp(
  eatenTs: number,
  tzOffsetMin: number | null | undefined,
  timeZone: string,
): MealType {
  const mins = getLocalMinutesWithOffset(eatenTs, tzOffsetMin, timeZone);
  return inferMealTypeFromHour(Math.floor(mins / 60));
}

export function generateMealId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID().toLowerCase();
  }
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export interface DecodedJpegDataUrl {
  base64: string;
  bytes: Uint8Array;
}

/**
 * Validates and decodes a `data:image/jpeg;base64,...` payload, verifying exact size bounds
 * and JPEG SOI magic bytes (`FF D8 FF`).
 */
export function parseJpegDataUrl(
  dataUrl: string,
  maxBytes: number,
): DecodedJpegDataUrl | null {
  if (typeof dataUrl !== 'string') return null;
  const trimmed = dataUrl.trim();
  if (!JPEG_DATA_URL_PREFIX_RE.test(trimmed)) return null;
  const rawBase64 = trimmed.replace(JPEG_DATA_URL_PREFIX_RE, '').replace(/\s+/g, '');
  if (!rawBase64 || rawBase64.length % 4 !== 0 || !BASE64_BODY_RE.test(rawBase64)) {
    return null;
  }
  const padding = rawBase64.endsWith('==') ? 2 : rawBase64.endsWith('=') ? 1 : 0;
  const estimatedBytes = (rawBase64.length / 4) * 3 - padding;
  if (estimatedBytes < 4 || estimatedBytes > maxBytes) {
    return null;
  }
  let bytes: Uint8Array;
  try {
    const binary = globalThis.atob(rawBase64);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
  } catch {
    return null;
  }
  if (bytes.length < 4 || bytes.length > maxBytes) return null;
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
    return null;
  }
  return { base64: rawBase64, bytes };
}

function parseOptionalMetric(
  raw: unknown,
  field: string,
  max: number,
  decimals: number,
): { ok: true; value: number | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, value: null };
  }
  if (typeof raw === 'string' && raw.trim() === '') {
    return { ok: true, value: null };
  }
  const num = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : NaN;
  if (!Number.isFinite(num) || num < 0 || num > max) {
    return { ok: false, error: `Invalid ${field}. Expected a number between 0 and ${max}.` };
  }
  const factor = 10 ** decimals;
  return { ok: true, value: Math.round(num * factor) / factor };
}

function parseOptionalDimension(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'string' && raw.trim() === '') return null;
  if (typeof raw !== 'number' && typeof raw !== 'string') return null;
  const num = typeof raw === 'number' ? raw : Number(raw.trim());
  if (!Number.isFinite(num)) return null;
  const rounded = Math.round(num);
  return rounded >= 1 && rounded <= MEAL_MAX_PHOTO_DIM ? rounded : null;
}

export interface NormalizedMealPhoto {
  photo: DecodedJpegDataUrl;
  thumb: DecodedJpegDataUrl | null;
  width: number | null;
  height: number | null;
}

function parsePhotoFields(
  raw: Record<string, unknown>,
): { ok: true; photo: NormalizedMealPhoto | null } | { ok: false; error: string } {
  const rawPhoto = raw.photoDataUrl;
  if (rawPhoto === undefined || rawPhoto === null || rawPhoto === '') {
    return { ok: true, photo: null };
  }
  if (typeof rawPhoto !== 'string') {
    return { ok: false, error: 'Invalid photoDataUrl. Expected a JPEG data URL.' };
  }
  const photo = parseJpegDataUrl(rawPhoto, MEAL_MAX_PHOTO_BYTES);
  if (!photo) {
    return {
      ok: false,
      error: `Invalid photo. Expected a JPEG image up to ${Math.round(MEAL_MAX_PHOTO_BYTES / 1000)} KB.`,
    };
  }
  let thumb: DecodedJpegDataUrl | null = null;
  const rawThumb = raw.thumbDataUrl;
  if (rawThumb !== undefined && rawThumb !== null && rawThumb !== '') {
    if (typeof rawThumb !== 'string') {
      return { ok: false, error: 'Invalid thumbDataUrl. Expected a compact JPEG data URL.' };
    }
    if (rawThumb.trim()) {
      thumb = parseJpegDataUrl(rawThumb, MEAL_MAX_THUMB_BYTES);
      if (!thumb) {
        return { ok: false, error: 'Invalid thumbDataUrl. Expected a compact JPEG data URL.' };
      }
    }
  }
  return {
    ok: true,
    photo: {
      photo,
      thumb,
      width: parseOptionalDimension(raw.photoWidth),
      height: parseOptionalDimension(raw.photoHeight),
    },
  };
}

export interface NormalizedCreateMeal {
  eatenTs: number;
  date: string;
  tzOffsetMin: number | null;
  mealType: MealType;
  title: string;
  notes: string;
  calories: number | null;
  proteinG: number | null;
  carbsG: number | null;
  fatG: number | null;
  photo: NormalizedMealPhoto | null;
  aiMetaJson: string | null;
}

const MEAL_AI_META_MAX_LEN = 2048;

function parseOptionalAiMetaJson(
  raw: unknown,
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: null };
  if (typeof raw !== 'string' || raw.length > MEAL_AI_META_MAX_LEN) {
    return { ok: false, error: 'Invalid aiMetaJson.' };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'Invalid aiMetaJson.' };
    }
  } catch {
    return { ok: false, error: 'Invalid aiMetaJson.' };
  }
  return { ok: true, value: trimmed };
}

export function normalizeCreateMealInput(
  raw: Record<string, unknown>,
  opts: { nowSec: number; timeZone: string },
): { ok: true; value: NormalizedCreateMeal } | { ok: false; error: string } {
  const { nowSec, timeZone } = opts;
  let eatenTs = Math.floor(nowSec);
  if (raw.eatenTs !== undefined && raw.eatenTs !== null && (typeof raw.eatenTs !== 'string' || raw.eatenTs.trim() !== '')) {
    if (typeof raw.eatenTs !== 'number' && typeof raw.eatenTs !== 'string') {
      return { ok: false, error: 'Invalid eatenTs timestamp.' };
    }
    const parsed = typeof raw.eatenTs === 'number' ? raw.eatenTs : Number(raw.eatenTs.trim());
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed > nowSec + 86_400) {
      return { ok: false, error: 'Invalid eatenTs timestamp.' };
    }
    eatenTs = Math.floor(parsed);
  }

  let tzOffsetMin: number | null = null;
  if (raw.tzOffsetMin !== undefined && raw.tzOffsetMin !== null && (typeof raw.tzOffsetMin !== 'string' || raw.tzOffsetMin.trim() !== '')) {
    if (typeof raw.tzOffsetMin !== 'number' && typeof raw.tzOffsetMin !== 'string') {
      return { ok: false, error: 'Invalid tzOffsetMin.' };
    }
    const parsedTz =
      typeof raw.tzOffsetMin === 'number' ? raw.tzOffsetMin : Number(raw.tzOffsetMin.trim());
    if (!isValidTzOffsetMin(parsedTz)) {
      return { ok: false, error: 'Invalid tzOffsetMin.' };
    }
    tzOffsetMin = Math.round(parsedTz);
  }

  const date = formatDateWithTzOffset(eatenTs, tzOffsetMin, timeZone);

  let mealType: MealType;
  if (raw.mealType === undefined || raw.mealType === null || raw.mealType === '') {
    mealType = inferMealTypeFromTimestamp(eatenTs, tzOffsetMin, timeZone);
  } else if (isMealType(raw.mealType)) {
    mealType = raw.mealType;
  } else {
    return { ok: false, error: `Invalid mealType. Expected one of: ${MEAL_TYPES.join(', ')}.` };
  }

  if (raw.title !== undefined && raw.title !== null && typeof raw.title !== 'string') {
    return { ok: false, error: 'Invalid title.' };
  }
  if (raw.notes !== undefined && raw.notes !== null && typeof raw.notes !== 'string') {
    return { ok: false, error: 'Invalid notes.' };
  }
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  const notes = typeof raw.notes === 'string' ? raw.notes.trim() : '';
  if (title.length > MEAL_TITLE_MAX_LEN) {
    return { ok: false, error: `Title exceeds ${MEAL_TITLE_MAX_LEN} characters.` };
  }
  if (notes.length > MEAL_NOTES_MAX_LEN) {
    return { ok: false, error: `Notes exceed ${MEAL_NOTES_MAX_LEN} characters.` };
  }

  const calories = parseOptionalMetric(raw.calories, 'calories', MEAL_MAX_CALORIES, 0);
  if (!calories.ok) return calories;
  const proteinG = parseOptionalMetric(raw.proteinG, 'proteinG', MEAL_MAX_MACRO_G, 1);
  if (!proteinG.ok) return proteinG;
  const carbsG = parseOptionalMetric(raw.carbsG, 'carbsG', MEAL_MAX_MACRO_G, 1);
  if (!carbsG.ok) return carbsG;
  const fatG = parseOptionalMetric(raw.fatG, 'fatG', MEAL_MAX_MACRO_G, 1);
  if (!fatG.ok) return fatG;

  const photoRes = parsePhotoFields(raw);
  if (!photoRes.ok) return photoRes;
  const aiMetaRes = parseOptionalAiMetaJson(raw.aiMetaJson);
  if (!aiMetaRes.ok) return aiMetaRes;

  if (!photoRes.photo && !title && !notes && calories.value === null) {
    return { ok: false, error: 'Add a photo, title, note, or calories before saving.' };
  }

  return {
    ok: true,
    value: {
      eatenTs,
      date,
      tzOffsetMin,
      mealType,
      title,
      notes,
      calories: calories.value,
      proteinG: proteinG.value,
      carbsG: carbsG.value,
      fatG: fatG.value,
      photo: photoRes.photo,
      aiMetaJson: aiMetaRes.value,
    },
  };
}

export interface NormalizedUpdateMeal {
  eatenTs: number;
  date: string;
  tzOffsetMin: number | null;
  mealType: MealType;
  title: string;
  notes: string;
  calories: number | null;
  proteinG: number | null;
  carbsG: number | null;
  fatG: number | null;
  removePhoto: boolean;
  photo: NormalizedMealPhoto | null;
  aiMetaJson: string | null;
}

export function normalizeUpdateMealInput(
  raw: Record<string, unknown>,
  existing: StoredMealRow,
  opts: { nowSec: number; timeZone: string },
): { ok: true; value: NormalizedUpdateMeal } | { ok: false; error: string } {
  const { nowSec, timeZone } = opts;

  let eatenTs = existing.eatenTs;
  let tsChanged = false;
  if (raw.eatenTs !== undefined) {
    if (typeof raw.eatenTs !== 'number' && typeof raw.eatenTs !== 'string') {
      return { ok: false, error: 'Invalid eatenTs timestamp.' };
    }
    const parsed = typeof raw.eatenTs === 'number' ? raw.eatenTs : Number(raw.eatenTs.trim());
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed > nowSec + 86_400) {
      return { ok: false, error: 'Invalid eatenTs timestamp.' };
    }
    eatenTs = Math.floor(parsed);
    tsChanged = true;
  }

  let tzOffsetMin = existing.tzOffsetMin;
  let tzChanged = false;
  if (raw.tzOffsetMin !== undefined) {
    if (raw.tzOffsetMin === null || (typeof raw.tzOffsetMin === 'string' && raw.tzOffsetMin.trim() === '')) {
      tzOffsetMin = null;
    } else {
      if (typeof raw.tzOffsetMin !== 'number' && typeof raw.tzOffsetMin !== 'string') {
        return { ok: false, error: 'Invalid tzOffsetMin.' };
      }
      const parsedTz =
        typeof raw.tzOffsetMin === 'number' ? raw.tzOffsetMin : Number(raw.tzOffsetMin.trim());
      if (!isValidTzOffsetMin(parsedTz)) {
        return { ok: false, error: 'Invalid tzOffsetMin.' };
      }
      tzOffsetMin = Math.round(parsedTz);
    }
    tzChanged = true;
  }

  const date = tsChanged || tzChanged
    ? formatDateWithTzOffset(eatenTs, tzOffsetMin, timeZone)
    : existing.date;

  let mealType = existing.mealType;
  if (raw.mealType !== undefined) {
    if (!isMealType(raw.mealType)) {
      return { ok: false, error: `Invalid mealType. Expected one of: ${MEAL_TYPES.join(', ')}.` };
    }
    mealType = raw.mealType;
  }

  let title = existing.title;
  if (raw.title !== undefined) {
    if (raw.title !== null && typeof raw.title !== 'string') {
      return { ok: false, error: 'Invalid title.' };
    }
    title = typeof raw.title === 'string' ? raw.title.trim() : '';
    if (title.length > MEAL_TITLE_MAX_LEN) {
      return { ok: false, error: `Title exceeds ${MEAL_TITLE_MAX_LEN} characters.` };
    }
  }

  let notes = existing.notes;
  if (raw.notes !== undefined) {
    if (raw.notes !== null && typeof raw.notes !== 'string') {
      return { ok: false, error: 'Invalid notes.' };
    }
    notes = typeof raw.notes === 'string' ? raw.notes.trim() : '';
    if (notes.length > MEAL_NOTES_MAX_LEN) {
      return { ok: false, error: `Notes exceed ${MEAL_NOTES_MAX_LEN} characters.` };
    }
  }

  let calories = existing.calories;
  if (raw.calories !== undefined) {
    const res = parseOptionalMetric(raw.calories, 'calories', MEAL_MAX_CALORIES, 0);
    if (!res.ok) return res;
    calories = res.value;
  }
  let proteinG = existing.proteinG;
  if (raw.proteinG !== undefined) {
    const res = parseOptionalMetric(raw.proteinG, 'proteinG', MEAL_MAX_MACRO_G, 1);
    if (!res.ok) return res;
    proteinG = res.value;
  }
  let carbsG = existing.carbsG;
  if (raw.carbsG !== undefined) {
    const res = parseOptionalMetric(raw.carbsG, 'carbsG', MEAL_MAX_MACRO_G, 1);
    if (!res.ok) return res;
    carbsG = res.value;
  }
  let fatG = existing.fatG;
  if (raw.fatG !== undefined) {
    const res = parseOptionalMetric(raw.fatG, 'fatG', MEAL_MAX_MACRO_G, 1);
    if (!res.ok) return res;
    fatG = res.value;
  }

  const removePhoto = raw.removePhoto === true;
  const photoRes = removePhoto ? ({ ok: true as const, photo: null }) : parsePhotoFields(raw);
  if (!photoRes.ok) return photoRes;

  let aiMetaJson = existing.aiMetaJson;
  if (raw.aiMetaJson !== undefined) {
    const res = parseOptionalAiMetaJson(raw.aiMetaJson);
    if (!res.ok) return res;
    aiMetaJson = res.value;
  } else if (removePhoto || photoRes.photo !== null) {
    aiMetaJson = null;
  }

  const willHavePhoto = photoRes.photo !== null || (!removePhoto && Boolean(existing.photoRelPath));
  if (!willHavePhoto && !title && !notes && calories === null) {
    return { ok: false, error: 'Add a photo, title, note, or calories before saving.' };
  }

  return {
    ok: true,
    value: {
      eatenTs,
      date,
      tzOffsetMin,
      mealType,
      title,
      notes,
      calories,
      proteinG,
      carbsG,
      fatG,
      removePhoto,
      photo: photoRes.photo,
      aiMetaJson,
    },
  };
}

export function mapMealRow(raw: RawMealSqlRow): StoredMealRow {
  const numOrNull = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : null;
  return {
    id: String(raw.id),
    date: String(raw.date),
    eatenTs: Number(raw.eaten_ts),
    tzOffsetMin: numOrNull(raw.tz_offset_min),
    mealType: isMealType(raw.meal_type) ? raw.meal_type : 'snack',
    title: typeof raw.title === 'string' ? raw.title : '',
    notes: typeof raw.notes === 'string' ? raw.notes : '',
    calories: numOrNull(raw.calories),
    proteinG: numOrNull(raw.protein_g),
    carbsG: numOrNull(raw.carbs_g),
    fatG: numOrNull(raw.fat_g),
    photoRelPath: typeof raw.photo_rel_path === 'string' && raw.photo_rel_path ? raw.photo_rel_path : null,
    thumbRelPath: typeof raw.thumb_rel_path === 'string' && raw.thumb_rel_path ? raw.thumb_rel_path : null,
    photoSha256: typeof raw.photo_sha256 === 'string' && raw.photo_sha256 ? raw.photo_sha256 : null,
    photoWidth: numOrNull(raw.photo_width),
    photoHeight: numOrNull(raw.photo_height),
    aiMetaJson: typeof raw.ai_meta_json === 'string' && raw.ai_meta_json ? raw.ai_meta_json : null,
    createdAt: Number(raw.created_at),
    updatedAt: Number(raw.updated_at),
  };
}

export function summarizeDailyMeals(
  meals: ReadonlyArray<Pick<MealLogRecord, 'calories' | 'proteinG' | 'carbsG' | 'fatG'>>,
): DailyNutritionSummary {
  let calories = 0;
  let proteinG = 0;
  let carbsG = 0;
  let fatG = 0;
  let hasCalories = false;
  let hasMacros = false;

  for (const m of meals) {
    if (m.calories != null && Number.isFinite(m.calories)) {
      calories += m.calories;
      hasCalories = true;
    }
    if (m.proteinG != null && Number.isFinite(m.proteinG)) {
      proteinG += m.proteinG;
      hasMacros = true;
    }
    if (m.carbsG != null && Number.isFinite(m.carbsG)) {
      carbsG += m.carbsG;
      hasMacros = true;
    }
    if (m.fatG != null && Number.isFinite(m.fatG)) {
      fatG += m.fatG;
      hasMacros = true;
    }
  }

  return {
    mealCount: meals.length,
    calories: Math.round(calories),
    proteinG: Math.round(proteinG * 10) / 10,
    carbsG: Math.round(carbsG * 10) / 10,
    fatG: Math.round(fatG * 10) / 10,
    hasCalories,
    hasMacros,
  };
}

export function parseMealHistoryQuery(params: {
  beforeTs?: string | null;
  beforeId?: string | null;
  limit?: string | null;
  mealType?: string | null;
  q?: string | null;
}): MealsHistoryQuery {
  const rawLimit = params.limit ? Number(params.limit) : MEAL_HISTORY_DEFAULT_LIMIT;
  const limit = Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.min(MEAL_HISTORY_MAX_LIMIT, Math.max(1, Math.round(rawLimit)))
    : MEAL_HISTORY_DEFAULT_LIMIT;

  let beforeTs: number | undefined;
  let beforeId: string | undefined;
  if (params.beforeTs && params.beforeId) {
    const parsedTs = Number(params.beforeTs);
    const normalizedId = normalizeMealId(params.beforeId);
    if (Number.isFinite(parsedTs) && parsedTs > 0 && normalizedId) {
      beforeTs = Math.floor(parsedTs);
      beforeId = normalizedId;
    }
  }

  const mealType = params.mealType && isMealType(params.mealType) ? params.mealType : undefined;
  const trimmedQ = typeof params.q === 'string' ? params.q.trim().slice(0, MEAL_SEARCH_MAX_LEN) : '';
  const q = trimmedQ || undefined;

  return { limit, beforeTs, beforeId, mealType, q };
}

export function escapeSqlLike(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * Folds only ASCII `A-Z` to lowercase, matching SQLite's built-in `LOWER()` behavior so
 * exact-case non-ASCII queries (e.g. `Éclair`, `CAFÉ`) still match their stored rows.
 */
export function foldAsciiLower(term: string): string {
  return term.replace(/[A-Z]/g, (ch) => ch.toLowerCase());
}
