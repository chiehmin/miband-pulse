export const MEAL_TYPES = ['breakfast', 'lunch', 'dinner', 'snack'] as const;

export type MealType = (typeof MEAL_TYPES)[number];

/** Public meal log record returned by `/api/meals*` across Server, Mobile, and Demo. */
export interface MealLogRecord {
  id: string;
  date: string;
  eatenTs: number;
  tzOffsetMin: number | null;
  mealType: MealType;
  title: string;
  notes: string;
  calories: number | null;
  proteinG: number | null;
  carbsG: number | null;
  fatG: number | null;
  hasPhoto: boolean;
  photoSha256: string | null;
  photoWidth: number | null;
  photoHeight: number | null;
  aiMetaJson?: string | null;
  /** Inline base64 thumbnail returned by Server/Demo for instant authenticated list rendering. */
  thumbDataUrl?: string | null;
  /** Direct display URL for thumbnail (e.g. Capacitor local file URL on Mobile). */
  thumbUrl?: string | null;
  /** Direct display URL for full photo (e.g. Capacitor local file URL on Mobile or data URL in Demo). */
  photoUrl?: string | null;
  createdAt: number;
  updatedAt: number;
}

/** Internal persisted meal row stored in SQLite (`meal_logs`). */
export interface StoredMealRow {
  id: string;
  date: string;
  eatenTs: number;
  tzOffsetMin: number | null;
  mealType: MealType;
  title: string;
  notes: string;
  calories: number | null;
  proteinG: number | null;
  carbsG: number | null;
  fatG: number | null;
  photoRelPath: string | null;
  thumbRelPath: string | null;
  photoSha256: string | null;
  photoWidth: number | null;
  photoHeight: number | null;
  aiMetaJson: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface RawMealSqlRow {
  id: string;
  date: string;
  eaten_ts: number;
  tz_offset_min?: number | null;
  meal_type: string;
  title?: string | null;
  notes?: string | null;
  calories?: number | null;
  protein_g?: number | null;
  carbs_g?: number | null;
  fat_g?: number | null;
  photo_rel_path?: string | null;
  thumb_rel_path?: string | null;
  photo_sha256?: string | null;
  photo_width?: number | null;
  photo_height?: number | null;
  ai_meta_json?: string | null;
  created_at: number;
  updated_at: number;
}

export interface CreateMealInput {
  eatenTs?: number;
  tzOffsetMin?: number | null;
  mealType?: MealType;
  title?: string;
  notes?: string;
  calories?: number | null;
  proteinG?: number | null;
  carbsG?: number | null;
  fatG?: number | null;
  photoDataUrl?: string | null;
  thumbDataUrl?: string | null;
  photoWidth?: number | null;
  photoHeight?: number | null;
  aiMetaJson?: string | null;
}

export interface UpdateMealInput extends CreateMealInput {
  removePhoto?: boolean;
}

export interface DailyNutritionSummary {
  mealCount: number;
  calories: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  hasCalories: boolean;
  hasMacros: boolean;
}

export interface MealsDayResponse {
  date: string;
  meals: MealLogRecord[];
  summary: DailyNutritionSummary;
}

export interface MealHistoryCursor {
  eatenTs: number;
  id: string;
}

export interface MealsHistoryQuery {
  beforeTs?: number;
  beforeId?: string;
  limit: number;
  mealType?: MealType;
  q?: string;
}

export interface MealsHistoryResponse {
  meals: MealLogRecord[];
  hasMore: boolean;
  nextCursor: MealHistoryCursor | null;
}

export interface MealDatesResponse {
  from: string;
  to: string;
  counts: Record<string, number>;
}

export interface MealStorageInfo {
  count: number;
  photoCount: number;
  photoBytes: number;
}
