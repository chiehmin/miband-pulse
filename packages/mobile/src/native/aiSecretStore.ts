import { Capacitor, registerPlugin } from '@capacitor/core';

interface MiSecureStorageNativePlugin {
  get(options: { key: string }): Promise<{ value: string }>;
  set(options: { key: string; value: string }): Promise<{ value: boolean }>;
  remove(options: { key: string }): Promise<{ value: boolean }>;
}

const MiSecureStorage = registerPlugin<MiSecureStorageNativePlugin>('MiSecureStorage');

function isNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; message?: string };
  if (e.code === 'NOT_FOUND') return true;
  const message = String(e.message ?? '').toLowerCase();
  return message.includes('not found') || message.includes('does not exist');
}

export function isNativeAiSecretStoreAvailable(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('MiSecureStorage');
}

/**
 * Hardware-backed API-key store for the AI feature. Reuses the existing
 * MiSecureStorage plugin (Android Keystore / iOS Keychain) with a dedicated key.
 */
export class NativeAiSecretStore {
  async load(key: string): Promise<string | null> {
    try {
      const { value } = await MiSecureStorage.get({ key });
      return value ?? null;
    } catch (err) {
      if (isNotFoundError(err)) return null;
      throw err;
    }
  }

  async save(key: string, value: string): Promise<void> {
    await MiSecureStorage.set({ key, value });
  }

  async remove(key: string): Promise<void> {
    try {
      await MiSecureStorage.remove({ key });
    } catch (err) {
      if (!isNotFoundError(err)) throw err;
    }
  }
}
