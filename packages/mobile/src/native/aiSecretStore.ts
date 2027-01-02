import { Capacitor, registerPlugin } from '@capacitor/core';
import { AiError } from '@miband-pulse/core';

const KEY_PREFIX = 'miband_pulse_ai_key_v1:';

interface MiSecureStorageNativePlugin {
  get(options: { key: string }): Promise<{ value: string }>;
  set(options: { key: string; value: string }): Promise<{ value: boolean }>;
  remove(options: { key: string }): Promise<{ value: boolean }>;
}

const MiSecureStorage = registerPlugin<MiSecureStorageNativePlugin>('MiSecureStorage');

export interface StoredAiSecret {
  origin: string;
  apiKey: string;
}

export interface MobileAiSecretStore {
  load(profileId: string): Promise<StoredAiSecret | null>;
  save(profileId: string, secret: StoredAiSecret): Promise<void>;
  remove(profileId: string): Promise<void>;
}

function isNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; message?: string };
  if (typeof e.code === 'string' && e.code.length > 0) {
    return e.code === 'NOT_FOUND';
  }
  const msg = String(e.message ?? '').toLowerCase();
  return msg.includes('not found') || msg.includes('does not exist');
}

function storageKey(profileId: string): string {
  return `${KEY_PREFIX}${profileId}`;
}

/**
 * Fail-closed, origin-bound API-key store backed by the existing `MiSecureStorage`
 * plugin (AndroidKeyStore AES-256-GCM / iOS Keychain `AfterFirstUnlockThisDeviceOnly`).
 * Never falls back to plaintext `localStorage` on native platforms.
 */
export class NativeAiSecretStore implements MobileAiSecretStore {
  private writeChain: Promise<unknown> = Promise.resolve();

  private enqueueWrite<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writeChain.then(fn, fn);
    this.writeChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private assertAvailable(): void {
    if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable('MiSecureStorage')) {
      throw new AiError(
        'storage_unavailable',
        'Secure storage (MiSecureStorage) is unavailable; refusing insecure fallback.',
      );
    }
  }

  async load(profileId: string): Promise<StoredAiSecret | null> {
    this.assertAvailable();
    try {
      const { value } = await MiSecureStorage.get({ key: storageKey(profileId) });
      if (!value) return null;
      const parsed = JSON.parse(value) as Partial<StoredAiSecret> | null;
      if (
        !parsed ||
        typeof parsed.origin !== 'string' ||
        typeof parsed.apiKey !== 'string' ||
        !parsed.origin.trim() ||
        !parsed.apiKey.trim()
      ) {
        return null;
      }
      return { origin: parsed.origin.trim(), apiKey: parsed.apiKey.trim() };
    } catch (err) {
      if (isNotFoundError(err)) return null;
      throw new AiError(
        'storage_unavailable',
        'Failed to read API key from secure storage.',
      );
    }
  }

  async save(profileId: string, secret: StoredAiSecret): Promise<void> {
    return this.enqueueWrite(async () => {
      this.assertAvailable();
      try {
        await MiSecureStorage.set({
          key: storageKey(profileId),
          value: JSON.stringify({ origin: secret.origin.trim(), apiKey: secret.apiKey.trim() }),
        });
      } catch {
        throw new AiError('storage_unavailable', 'Failed to save API key to secure storage.');
      }
    });
  }

  async remove(profileId: string): Promise<void> {
    return this.enqueueWrite(async () => {
      this.assertAvailable();
      try {
        await MiSecureStorage.remove({ key: storageKey(profileId) });
      } catch (err) {
        if (!isNotFoundError(err)) {
          throw new AiError('storage_unavailable', 'Failed to remove API key from secure storage.');
        }
      }
    });
  }
}

export class InMemoryAiSecretStore implements MobileAiSecretStore {
  private readonly items = new Map<string, StoredAiSecret>();

  async load(profileId: string): Promise<StoredAiSecret | null> {
    const hit = this.items.get(profileId);
    return hit ? { ...hit } : null;
  }

  async save(profileId: string, secret: StoredAiSecret): Promise<void> {
    this.items.set(profileId, { origin: secret.origin.trim(), apiKey: secret.apiKey.trim() });
  }

  async remove(profileId: string): Promise<void> {
    this.items.delete(profileId);
  }
}

export function createDefaultAiSecretStore(): MobileAiSecretStore {
  return Capacitor.isNativePlatform()
    ? new NativeAiSecretStore()
    : new InMemoryAiSecretStore();
}
