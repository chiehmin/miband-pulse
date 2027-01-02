import {
  MEAL_MAX_CALORIES,
  MEAL_MAX_MACRO_G,
  MEAL_NOTES_MAX_LEN,
  MEAL_TITLE_MAX_LEN,
  MEAL_TYPES,
  type MealType,
} from '../meals/index.js';
import {
  AI_MAX_HISTORY_PAIRS,
  type AiChatEntry,
  type AiMealConfidence,
  type AiMealEstimate,
  type AiMessage,
  type AiProviderPresetId,
  type AiResponseFormat,
} from './types.js';

function languageName(lang: string): string {
  if (lang === 'zh-TW') return 'Traditional Chinese (繁體中文, Taiwan phrasing)';
  if (lang === 'zh-CN') return 'Simplified Chinese (简体中文)';
  return 'English';
}

export function buildHealthChatSystemPrompt(lang: string, snapshotJson: string): string {
  return [
    'You are a concise, grounded personal health and training assistant inside MiBand Pulse.',
    `Always respond in ${languageName(lang)}.`,
    'Base every numeric observation strictly on the JSON health snapshot below. Never invent missing metrics.',
    'If a field is null or absent, state briefly that it was not recorded rather than assuming zero.',
    'When summarizing trends or workouts, rely on pre-computed `trends.windowSummary` figures when present rather than recalculating totals across individual rows.',
    'Remind the user clearly when appropriate that your output is for general wellness reference only—not a medical diagnosis, medical advice, or a medical device. Advise consulting a qualified healthcare professional for symptoms or medical concerns.',
    'Keep replies concise, crisp, and easy to scan on a phone using short paragraphs or bullet lists. Do not output raw HTML.',
    '',
    'Health snapshot JSON:',
    snapshotJson,
  ].join('\n');
}

/** Extracts the trailing completed user/assistant pairs (dropping orphaned turns). */
export function selectRecentCompletedPairs(
  history: readonly AiChatEntry[],
  maxPairs = AI_MAX_HISTORY_PAIRS,
): AiMessage[] {
  const pairs: Array<[AiMessage, AiMessage]> = [];
  for (let i = 0; i + 1 < history.length; i++) {
    const cur = history[i];
    const next = history[i + 1];
    if (cur.role === 'user' && next.role === 'assistant' && cur.content.trim() && next.content.trim()) {
      pairs.push([
        { role: 'user', content: cur.content },
        { role: 'assistant', content: next.content },
      ]);
      i += 1;
    }
  }
  const out: AiMessage[] = [];
  for (const [u, a] of pairs.slice(-maxPairs)) {
    out.push(u, a);
  }
  return out;
}

export const MEAL_ESTIMATE_RESPONSE_FORMAT: AiResponseFormat = {
  type: 'json',
  name: 'meal_estimate',
  geminiSchema: {
    type: 'OBJECT',
    properties: {
      title: { type: 'STRING' },
      mealType: { type: 'STRING', enum: ['breakfast', 'lunch', 'dinner', 'snack'], nullable: true },
      calories: { type: 'NUMBER', nullable: true },
      proteinG: { type: 'NUMBER', nullable: true },
      carbsG: { type: 'NUMBER', nullable: true },
      fatG: { type: 'NUMBER', nullable: true },
      confidence: { type: 'STRING', enum: ['low', 'medium', 'high'] },
      notes: { type: 'STRING' },
    },
    required: ['title', 'confidence'],
  },
};

export function buildMealVisionPrompt(lang: string): { system: string; userText: string } {
  const langDesc = languageName(lang);
  const system = [
    'You estimate meal titles, approximate calories, and macronutrients from a single meal photo.',
    `Write "title" and "notes" in ${langDesc}.`,
    'Respond with a single JSON object only (no markdown fences, no extra prose) matching:',
    '{"title": string, "mealType": "breakfast"|"lunch"|"dinner"|"snack", "calories": number|null, "proteinG": number|null, "carbsG": number|null, "fatG": number|null, "confidence": "low"|"medium"|"high", "notes": string}',
    'Use realistic visual portion estimates. If the photo is unclear or not food, set confidence to "low" and leave unknown numeric fields null.',
  ].join('\n');
  const userText = 'Estimate the meal name, meal type, calories (kcal), and macros (g) for this photo.';
  return { system, userText };
}

function clampOptionalNumber(
  raw: unknown,
  max: number,
  decimals: number,
): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return null;
  const clamped = Math.min(max, raw);
  const factor = 10 ** decimals;
  return Math.round(clamped * factor) / factor;
}

function extractFirstJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const tryParse = (candidate: string): Record<string, unknown> | null => {
    try {
      const parsed: unknown = JSON.parse(candidate);
      return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  };
  const direct = tryParse(trimmed);
  if (direct) return direct;
  const start = trimmed.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        const balanced = tryParse(trimmed.slice(start, i + 1));
        if (balanced) return balanced;
        break;
      }
    }
  }
  const end = trimmed.lastIndexOf('}');
  if (end > start) {
    return tryParse(trimmed.slice(start, end + 1));
  }
  return null;
}

export function parseMealEstimateResponse(
  rawText: string,
  meta: { model: string; presetId: AiProviderPresetId; nowSec: number },
): AiMealEstimate | null {
  const obj = extractFirstJsonObject(rawText);
  if (!obj) return null;
  const title = typeof obj.title === 'string' ? obj.title.trim().slice(0, MEAL_TITLE_MAX_LEN) : '';
  const calories = clampOptionalNumber(obj.calories, MEAL_MAX_CALORIES, 0);
  const proteinG = clampOptionalNumber(obj.proteinG, MEAL_MAX_MACRO_G, 1);
  const carbsG = clampOptionalNumber(obj.carbsG, MEAL_MAX_MACRO_G, 1);
  const fatG = clampOptionalNumber(obj.fatG, MEAL_MAX_MACRO_G, 1);
  const notes = typeof obj.notes === 'string' ? obj.notes.trim().slice(0, MEAL_NOTES_MAX_LEN) : '';
  const mealType: MealType | null =
    typeof obj.mealType === 'string' && (MEAL_TYPES as readonly string[]).includes(obj.mealType)
      ? (obj.mealType as MealType)
      : null;
  const confidence: AiMealConfidence =
    obj.confidence === 'high' || obj.confidence === 'medium' || obj.confidence === 'low'
      ? obj.confidence
      : 'low';

  if (!title && calories === null) return null;
  return {
    title,
    mealType,
    calories,
    proteinG,
    carbsG,
    fatG,
    notes,
    confidence,
    model: meta.model,
    presetId: meta.presetId,
    estimatedAt: meta.nowSec,
  };
}
