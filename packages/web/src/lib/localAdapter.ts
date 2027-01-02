import type { LocalApiAdapter } from '@miband-pulse/core/contracts';

export type {
  LocalApiAdapter,
  MobilePlatform,
  MobileSyncPhase,
  MobileSyncState,
} from '@miband-pulse/core/contracts';

export const IS_MOBILE_BUILD: boolean = import.meta.env.VITE_MOBILE_BUILD === 'true';

let activeAdapter: LocalApiAdapter | null = null;
let realAdapterBeforeSample: LocalApiAdapter | null = null;

export function registerLocalApiAdapter(adapter: LocalApiAdapter | null): void {
  activeAdapter = adapter;
  realAdapterBeforeSample = null;
}

export function getLocalApiAdapter(): LocalApiAdapter | null {
  return activeAdapter;
}

export function isStandaloneMobile(): boolean {
  return IS_MOBILE_BUILD || activeAdapter !== null;
}

export function isSamplePreviewActive(): boolean {
  return realAdapterBeforeSample !== null;
}

/**
 * Temporarily swaps the active standalone mobile adapter to an in-memory synthetic
 * dataset (`demoData.ts`, lazily loaded) without touching SQLite or Keychain credentials.
 */
export async function enterSamplePreview(): Promise<boolean> {
  if (!activeAdapter || realAdapterBeforeSample) return false;
  const [{ demoApiRequest, demoPingServer }, { resetDemoMeals }] = await Promise.all([
    import('./demoData'),
    import('./demoMeals'),
  ]);
  if (!activeAdapter || realAdapterBeforeSample) return false;
  resetDemoMeals();
  const prev = activeAdapter;
  realAdapterBeforeSample = prev;
  activeAdapter = {
    mode: prev.mode,
    platform: prev.platform,
    ping: () => demoPingServer(),
    request: <T,>(path: string, init?: RequestInit) => demoApiRequest<T>(path, init),
    getAppVersion: prev.getAppVersion,
    getSyncState: () => ({ syncing: false, phase: null, days: null }),
    subscribeDataUpdated: () => () => {},
  };
  return true;
}

export function exitSamplePreview(): boolean {
  if (!realAdapterBeforeSample) return false;
  activeAdapter = realAdapterBeforeSample;
  realAdapterBeforeSample = null;
  return true;
}
