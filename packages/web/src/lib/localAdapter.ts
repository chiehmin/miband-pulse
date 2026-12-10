import type { PingResult } from './api';
import type { Theme } from './theme';

export type MobilePlatform = 'android' | 'ios' | 'web';

export type MobileSyncPhase = 'quick' | 'backfill' | 'manual' | 'auto';

export interface MobileSyncState {
  syncing: boolean;
  phase: MobileSyncPhase | null;
  days: number | null;
}

export interface LocalApiAdapter {
  mode: 'mobile';
  platform: MobilePlatform;
  ping(): Promise<PingResult>;
  request<T>(path: string, init?: RequestInit): Promise<T>;
  onThemeChange?(theme: Theme): void;
  subscribeDataUpdated?(listener: () => void): () => void;
  getSyncState?(): MobileSyncState;
  getAppVersion?(): Promise<string>;
  clearLocalData?(): Promise<void>;
}

let activeAdapter: LocalApiAdapter | null = null;

export function registerLocalApiAdapter(adapter: LocalApiAdapter | null): void {
  activeAdapter = adapter;
}

export function getLocalApiAdapter(): LocalApiAdapter | null {
  return activeAdapter;
}

export function isStandaloneMobile(): boolean {
  return activeAdapter !== null;
}
