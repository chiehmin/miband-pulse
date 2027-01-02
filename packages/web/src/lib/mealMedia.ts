export interface CapturedMealPhoto {
  webPath?: string;
  dataUrl?: string;
  /** Optional cleanup hook removing raw EXIF-bearing temp files created by the native camera. */
  cleanup?: () => Promise<void>;
}

/**
 * Optional native bridge implemented by `@miband-pulse/mobile` (`@capacitor/camera`)
 * so `@miband-pulse/web` remains decoupled from Capacitor native plugins.
 */
export interface MealMediaAdapter {
  readonly isNative: boolean;
  capturePhoto(source: 'camera' | 'photos'): Promise<CapturedMealPhoto | null>;
}

let activeMealMediaAdapter: MealMediaAdapter | null = null;

export function registerMealMediaAdapter(adapter: MealMediaAdapter | null): void {
  activeMealMediaAdapter = adapter;
}

export function getMealMediaAdapter(): MealMediaAdapter | null {
  return activeMealMediaAdapter;
}
