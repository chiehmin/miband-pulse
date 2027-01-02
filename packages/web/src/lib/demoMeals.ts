import {
  generateMealId,
  isMealDateRangeValid,
  isValidMealIsoDate,
  normalizeCreateMealInput,
  normalizeMealId,
  normalizeUpdateMealInput,
  parseMealHistoryQuery,
  shiftIsoDate,
  summarizeDailyMeals,
  type MealLogRecord,
  type MealType,
  type StoredMealRow,
} from '@miband-pulse/core';
import { resolveInitialLang } from './connection';
import { type Lang, resolveBrowserLang } from './i18n';

interface LocalizedSeedCopy {
  title: string;
  notes: string;
}

interface DemoSeedTemplate {
  seedKey: string;
  dayOffset: number;
  hour: number;
  minute: number;
  mealType: MealType;
  copy: Record<Lang, LocalizedSeedCopy>;
  calories: number;
  proteinG: number | null;
  carbsG: number | null;
  fatG: number | null;
  svg: string;
}

interface DemoMealEntry {
  row: StoredMealRow;
  seedKey?: string;
  photoUrl: string | null;
  thumbUrl: string | null;
  byteLength: number;
}

interface DemoMealBucket {
  todayIso: string;
  entries: DemoMealEntry[];
}

const demoMealsByUser = new Map<string, DemoMealBucket>();

function makeSvgPlate(bg1: string, bg2: string, accent: string, label: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 240">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${bg1}"/><stop offset="100%" stop-color="${bg2}"/></linearGradient></defs>
    <rect width="320" height="240" fill="url(#g)"/>
    <circle cx="160" cy="116" r="72" fill="#ffffff" fill-opacity="0.92"/>
    <circle cx="160" cy="116" r="56" fill="${accent}" fill-opacity="0.24"/>
    <text x="160" y="130" text-anchor="middle" font-size="44" font-family="system-ui,sans-serif">${label}</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const SEED_TEMPLATES: readonly DemoSeedTemplate[] = [
  {
    seedKey: 'yogurt',
    dayOffset: 0,
    hour: 8,
    minute: 20,
    mealType: 'breakfast',
    copy: {
      'zh-TW': { title: '希臘優格莓果碗', notes: '燕麥、藍莓、少許蜂蜜' },
      'zh-CN': { title: '希腊酸奶莓果碗', notes: '燕麦、蓝莓、少许蜂蜜' },
      en: { title: 'Greek Yogurt & Berry Bowl', notes: 'Oats, blueberries, honey' },
    },
    calories: 380,
    proteinG: 22,
    carbsG: 48,
    fatG: 10,
    svg: makeSvgPlate('#fde68a', '#fdba74', '#f59e0b', '🥣'),
  },
  {
    seedKey: 'chicken',
    dayOffset: 0,
    hour: 12,
    minute: 35,
    mealType: 'lunch',
    copy: {
      'zh-TW': { title: '嫩烤雞胸健康餐盒', notes: '糙米飯、花椰菜、溏心蛋' },
      'zh-CN': { title: '嫩烤鸡胸健康餐盒', notes: '糙米饭、西兰花、溏心蛋' },
      en: { title: 'Grilled Chicken Bento', notes: 'Brown rice, broccoli, soft-boiled egg' },
    },
    calories: 640,
    proteinG: 46,
    carbsG: 62,
    fatG: 19,
    svg: makeSvgPlate('#a7f3d0', '#6ee7b7', '#10b981', '🍱'),
  },
  {
    seedKey: 'salmon',
    dayOffset: -1,
    hour: 19,
    minute: 10,
    mealType: 'dinner',
    copy: {
      'zh-TW': { title: '鮭魚藜麥溫沙拉', notes: '酪梨、胡麻醬' },
      'zh-CN': { title: '三文鱼藜麦温沙拉', notes: '牛油果、焙煎芝麻酱' },
      en: { title: 'Salmon & Quinoa Salad', notes: 'Avocado, sesame dressing' },
    },
    calories: 590,
    proteinG: 39,
    carbsG: 40,
    fatG: 28,
    svg: makeSvgPlate('#c7d2fe', '#a5b4fc', '#6366f1', '🥗'),
  },
  {
    seedKey: 'latte',
    dayOffset: -1,
    hour: 15,
    minute: 40,
    mealType: 'snack',
    copy: {
      'zh-TW': { title: '冰燕麥拿鐵', notes: '無糖少冰' },
      'zh-CN': { title: '冰燕麦拿铁', notes: '无糖少冰' },
      en: { title: 'Iced Oat Latte', notes: 'Unsweetened' },
    },
    calories: 140,
    proteinG: 4,
    carbsG: 18,
    fatG: 5,
    svg: makeSvgPlate('#ddd6fe', '#c4b5fd', '#8b5cf6', '☕'),
  },
  {
    seedKey: 'ramen',
    dayOffset: -3,
    hour: 18,
    minute: 45,
    mealType: 'dinner',
    copy: {
      'zh-TW': { title: '豚骨拉麵', notes: '跑完步補給' },
      'zh-CN': { title: '豚骨拉面', notes: '跑完步补给' },
      en: { title: 'Tonkotsu Ramen', notes: 'Post-run recovery bowl' },
    },
    calories: 780,
    proteinG: 34,
    carbsG: 86,
    fatG: 31,
    svg: makeSvgPlate('#fecdd3', '#fda4af', '#f43f5e', '🍜'),
  },
];

const SEED_BY_KEY = new Map(SEED_TEMPLATES.map((t) => [t.seedKey, t]));

function getActiveDemoLang(): Lang {
  try {
    if (typeof document !== 'undefined' && document.documentElement?.lang) {
      return resolveBrowserLang(document.documentElement.lang);
    }
    return resolveInitialLang();
  } catch {
    return 'en';
  }
}

function localEpochAndOffsetForDemo(
  isoDate: string,
  hour: number,
  minute: number,
): { eatenTs: number; tzOffsetMin: number } {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, m - 1, d, hour, minute, 0, 0);
  return {
    eatenTs: Math.floor(dt.getTime() / 1000),
    tzOffsetMin: -dt.getTimezoneOffset(),
  };
}

function buildSeedMeals(todayIso: string): DemoMealEntry[] {
  return SEED_TEMPLATES.map((item, idx) => {
    const date = shiftIsoDate(todayIso, item.dayOffset);
    const { eatenTs, tzOffsetMin } = localEpochAndOffsetForDemo(date, item.hour, item.minute);
    const id = `00000000-0000-4000-8000-${String(100000000000 + idx + 1)}`;
    const byteLength = item.svg.length;
    return {
      seedKey: item.seedKey,
      row: {
        id,
        date,
        eatenTs,
        tzOffsetMin,
        mealType: item.mealType,
        title: item.copy.en.title,
        notes: item.copy.en.notes,
        calories: item.calories,
        proteinG: item.proteinG,
        carbsG: item.carbsG,
        fatG: item.fatG,
        photoRelPath: `${id}.jpg`,
        thumbRelPath: `${id}_thumb.jpg`,
        photoSha256: `demo-${idx + 1}`,
        photoWidth: 320,
        photoHeight: 240,
        aiMetaJson: null,
        createdAt: eatenTs,
        updatedAt: eatenTs,
      },
      photoUrl: item.svg,
      thumbUrl: item.svg,
      byteLength,
    };
  });
}

function getBucket(userId: string, todayIso: string): DemoMealEntry[] {
  const existing = demoMealsByUser.get(userId);
  if (existing && existing.todayIso === todayIso) {
    return existing.entries;
  }
  const entries = buildSeedMeals(todayIso);
  demoMealsByUser.set(userId, { todayIso, entries });
  return entries;
}

function resolveDisplayText(entry: DemoMealEntry, lang: Lang): { title: string; notes: string } {
  if (entry.seedKey) {
    const tpl = SEED_BY_KEY.get(entry.seedKey);
    if (tpl) {
      return tpl.copy[lang] ?? tpl.copy.en;
    }
  }
  return { title: entry.row.title, notes: entry.row.notes };
}

function toRecord(entry: DemoMealEntry, lang: Lang): MealLogRecord {
  const { row } = entry;
  const text = resolveDisplayText(entry, lang);
  return {
    id: row.id,
    date: row.date,
    eatenTs: row.eatenTs,
    tzOffsetMin: row.tzOffsetMin,
    mealType: row.mealType,
    title: text.title,
    notes: text.notes,
    calories: row.calories,
    proteinG: row.proteinG,
    carbsG: row.carbsG,
    fatG: row.fatG,
    hasPhoto: Boolean(row.photoRelPath && entry.photoUrl),
    photoSha256: row.photoSha256,
    photoWidth: row.photoWidth,
    photoHeight: row.photoHeight,
    photoUrl: entry.photoUrl,
    thumbUrl: entry.thumbUrl ?? entry.photoUrl,
    aiMetaJson: row.aiMetaJson,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function resetDemoMeals(): void {
  demoMealsByUser.clear();
}

export function handleDemoMealsRequest(
  userId: string,
  method: string,
  pathname: string,
  params: URLSearchParams,
  body: Record<string, unknown>,
  todayIso: string,
  timeZone: string,
): unknown {
  const bucket = getBucket(userId, todayIso);
  const lang = getActiveDemoLang();
  const nowSec = Math.floor(Date.now() / 1000);

  if (pathname === '/api/meals/dates' && method === 'GET') {
    const from = (params.get('from') ?? '').trim();
    const to = (params.get('to') ?? '').trim();
    if (!isMealDateRangeValid(from, to)) {
      throw new Error('Invalid date range.');
    }
    const counts: Record<string, number> = {};
    for (const e of bucket) {
      if (e.row.date >= from && e.row.date <= to) {
        counts[e.row.date] = (counts[e.row.date] ?? 0) + 1;
      }
    }
    return { from, to, counts };
  }

  if (pathname === '/api/meals/storage' && method === 'GET') {
    let photoCount = 0;
    let photoBytes = 0;
    for (const e of bucket) {
      if (e.photoUrl) {
        photoCount += 1;
        photoBytes += e.byteLength;
      }
    }
    return { count: bucket.length, photoCount, photoBytes };
  }

  if (pathname === '/api/meals' && method === 'GET') {
    const dateParam = params.get('date');
    if (dateParam !== null) {
      const date = dateParam.trim();
      if (!isValidMealIsoDate(date)) throw new Error('Invalid date format.');
      const meals = bucket
        .filter((e) => e.row.date === date)
        .sort((a, b) => a.row.eatenTs - b.row.eatenTs || a.row.id.localeCompare(b.row.id))
        .map((e) => toRecord(e, lang));
      return { date, meals, summary: summarizeDailyMeals(meals) };
    }
    const query = parseMealHistoryQuery({
      beforeTs: params.get('beforeTs'),
      beforeId: params.get('beforeId'),
      limit: params.get('limit'),
      mealType: params.get('mealType'),
      q: params.get('q'),
    });
    const needle = query.q ? query.q.toLowerCase() : '';
    const filtered = bucket
      .filter((e) => {
        if (query.mealType && e.row.mealType !== query.mealType) return false;
        if (needle) {
          const text = resolveDisplayText(e, lang);
          if (
            !text.title.toLowerCase().includes(needle) &&
            !text.notes.toLowerCase().includes(needle)
          ) {
            return false;
          }
        }
        if (query.beforeTs !== undefined && query.beforeId) {
          if (e.row.eatenTs > query.beforeTs) return false;
          if (e.row.eatenTs === query.beforeTs && e.row.id >= query.beforeId) return false;
        }
        return true;
      })
      .sort((a, b) => b.row.eatenTs - a.row.eatenTs || b.row.id.localeCompare(a.row.id));
    const hasMore = filtered.length > query.limit;
    const slice = hasMore ? filtered.slice(0, query.limit) : filtered;
    const last = slice[slice.length - 1];
    return {
      meals: slice.map((e) => toRecord(e, lang)),
      hasMore,
      nextCursor: hasMore && last ? { eatenTs: last.row.eatenTs, id: last.row.id } : null,
    };
  }

  if (pathname === '/api/meals' && method === 'POST') {
    const normalized = normalizeCreateMealInput(body, { nowSec, timeZone });
    if (!normalized.ok) throw new Error(normalized.error);
    const v = normalized.value;
    const id = generateMealId();
    const photoUrl = v.photo ? `data:image/jpeg;base64,${v.photo.photo.base64}` : null;
    const thumbUrl = v.photo?.thumb
      ? `data:image/jpeg;base64,${v.photo.thumb.base64}`
      : photoUrl;
    const byteLength =
      (v.photo?.photo.bytes.byteLength ?? 0) + (v.photo?.thumb?.bytes.byteLength ?? 0);
    const entry: DemoMealEntry = {
      row: {
        id,
        date: v.date,
        eatenTs: v.eatenTs,
        tzOffsetMin: v.tzOffsetMin,
        mealType: v.mealType,
        title: v.title,
        notes: v.notes,
        calories: v.calories,
        proteinG: v.proteinG,
        carbsG: v.carbsG,
        fatG: v.fatG,
        photoRelPath: photoUrl ? `${id}.jpg` : null,
        thumbRelPath: thumbUrl ? `${id}_thumb.jpg` : null,
        photoSha256: photoUrl ? `demo-${nowSec}` : null,
        photoWidth: v.photo?.width ?? null,
        photoHeight: v.photo?.height ?? null,
        aiMetaJson: v.aiMetaJson,
        createdAt: nowSec,
        updatedAt: nowSec,
      },
      photoUrl,
      thumbUrl,
      byteLength,
    };
    bucket.push(entry);
    return { ok: true, meal: toRecord(entry, lang) };
  }

  if (pathname === '/api/meals' && method === 'DELETE') {
    if (body.confirm !== true) throw new Error('Confirmation required.');
    const deleted = bucket.length;
    bucket.length = 0;
    return { ok: true, deleted };
  }

  if (pathname.startsWith('/api/meals/')) {
    const rawId = decodeURIComponent(pathname.slice('/api/meals/'.length));
    const id = normalizeMealId(rawId);
    if (!id) throw new Error('Invalid meal ID.');
    const idx = bucket.findIndex((e) => e.row.id === id);
    if (idx < 0) throw new Error('Meal log not found.');
    const existing = bucket[idx];

    if (method === 'GET') return { meal: toRecord(existing, lang) };
    if (method === 'PUT') {
      const currentText = resolveDisplayText(existing, lang);
      const baseRow: StoredMealRow = {
        ...existing.row,
        title: currentText.title,
        notes: currentText.notes,
      };
      const normalized = normalizeUpdateMealInput(body, baseRow, { nowSec, timeZone });
      if (!normalized.ok) throw new Error(normalized.error);
      const next = normalized.value;
      const photoUrl = next.removePhoto
        ? null
        : next.photo
          ? `data:image/jpeg;base64,${next.photo.photo.base64}`
          : existing.photoUrl;
      const thumbUrl = next.removePhoto
        ? null
        : next.photo?.thumb
          ? `data:image/jpeg;base64,${next.photo.thumb.base64}`
          : next.photo
            ? photoUrl
            : existing.thumbUrl;
      const byteLength = next.removePhoto
        ? 0
        : next.photo
          ? next.photo.photo.bytes.byteLength + (next.photo.thumb?.bytes.byteLength ?? 0)
          : existing.byteLength;
      const textEdited = next.title !== currentText.title || next.notes !== currentText.notes;
      const updated: DemoMealEntry = {
        seedKey: textEdited ? undefined : existing.seedKey,
        row: {
          ...existing.row,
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
          photoRelPath: photoUrl ? `${id}.jpg` : null,
          thumbRelPath: thumbUrl ? `${id}_thumb.jpg` : null,
          photoSha256: photoUrl ? `demo-${nowSec}` : null,
          photoWidth: next.removePhoto ? null : (next.photo?.width ?? existing.row.photoWidth),
          photoHeight: next.removePhoto ? null : (next.photo?.height ?? existing.row.photoHeight),
          aiMetaJson: next.aiMetaJson,
          updatedAt: nowSec,
        },
        photoUrl,
        thumbUrl,
        byteLength,
      };
      bucket[idx] = updated;
      return { ok: true, meal: toRecord(updated, lang) };
    }
    if (method === 'DELETE') {
      bucket.splice(idx, 1);
      return { ok: true };
    }
  }

  throw new Error(`Unsupported demo meal route: ${method} ${pathname}`);
}
