/**
 * Privacy-preserving coarse location helpers (~0.1° / ~11 km city-level accuracy)
 * for opt-in outdoor running weather & heat-stress VO2 max compensation.
 *
 * Exact GPS coordinates are never stored or transmitted — inputs are rounded to
 * 1 decimal place immediately at the core boundary.
 */

export interface CoarseWeatherLocation {
  /** Coarse latitude rounded to 1 decimal place (~11 km). */
  lat: number;
  /** Coarse longitude rounded to 1 decimal place (~11 km). */
  lon: number;
  /** Optional UTC offset in minutes when the location was captured. */
  tzOffsetMin?: number | null;
}

export function roundCoarseCoord(deg: number): number {
  return Math.round(deg * 10) / 10;
}

export function isValidCoarseLocation(
  lat: number | null | undefined,
  lon: number | null | undefined,
): boolean {
  return (
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

/** Deterministic cache key for a coarse coordinate pair (e.g. `"25.0,121.6"`). */
export function buildWeatherLocationKey(lat: number, lon: number): string {
  return `${roundCoarseCoord(lat).toFixed(1)},${roundCoarseCoord(lon).toFixed(1)}`;
}

/**
 * Checks whether a workout's recorded UTC offset matches the captured location's
 * UTC offset (within ±15 min), preventing travel workouts in another timezone from
 * inheriting home-area weather. When either offset is absent, returns true.
 */
export function isWorkoutTimezoneCompatible(
  workoutTzOffsetMin: number | null | undefined,
  locationTzOffsetMin: number | null | undefined,
): boolean {
  if (
    workoutTzOffsetMin == null ||
    !Number.isFinite(workoutTzOffsetMin) ||
    locationTzOffsetMin == null ||
    !Number.isFinite(locationTzOffsetMin)
  ) {
    return true;
  }
  return Math.abs(workoutTzOffsetMin - locationTzOffsetMin) <= 15;
}
