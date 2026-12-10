import { Capacitor } from '@capacitor/core';
import { SecureStoragePlugin } from 'capacitor-secure-storage-plugin';
import type { MiCredentials } from '@miband-pulse/core';

const CREDENTIALS_KEY = 'miband_pulse_mi_credentials_v1';
const DEVICE_ID_KEY = 'miband_pulse_mi_device_id_v1';

export interface MobileCredentialStore {
  loadCredentials(): Promise<MiCredentials | null>;
  saveCredentials(creds: MiCredentials): Promise<void>;
  clearCredentials(): Promise<void>;
  getStableDeviceId(): Promise<string | null>;
}

/**
 * Hardware-backed credential store using iOS Keychain and Android Keystore
 * (EncryptedSharedPreferences) via `capacitor-secure-storage-plugin`.
 */
export class NativeSecureCredentialStore implements MobileCredentialStore {
  private readonly isNative = Capacitor.isNativePlatform();

  private async getItem(key: string): Promise<string | null> {
    if (!this.isNative) {
      try {
        return localStorage.getItem(key);
      } catch {
        return null;
      }
    }
    try {
      const { value } = await SecureStoragePlugin.get({ key });
      return value ?? null;
    } catch {
      // SecureStoragePlugin rejects when the key does not exist yet
      return null;
    }
  }

  private async setItem(key: string, value: string): Promise<void> {
    if (!this.isNative) {
      localStorage.setItem(key, value);
      return;
    }
    await SecureStoragePlugin.set({ key, value });
  }

  private async removeItem(key: string): Promise<void> {
    if (!this.isNative) {
      localStorage.removeItem(key);
      return;
    }
    try {
      await SecureStoragePlugin.remove({ key });
    } catch {
      // Ignore missing-key errors on removal
    }
  }

  async loadCredentials(): Promise<MiCredentials | null> {
    const raw = await this.getItem(CREDENTIALS_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<MiCredentials>;
      if (!parsed.userId || !parsed.ssecurity || !parsed.serviceToken) {
        return null;
      }
      return {
        userId: String(parsed.userId),
        ssecurity: String(parsed.ssecurity),
        serviceToken: String(parsed.serviceToken),
        passToken: String(parsed.passToken ?? ''),
        deviceId: String(parsed.deviceId ?? ''),
        region: String(parsed.region ?? 'sg'),
        cUserId: parsed.cUserId ? String(parsed.cUserId) : undefined,
      };
    } catch {
      return null;
    }
  }

  async saveCredentials(creds: MiCredentials): Promise<void> {
    await this.setItem(CREDENTIALS_KEY, JSON.stringify(creds));
    if (creds.deviceId) {
      await this.setItem(DEVICE_ID_KEY, creds.deviceId);
    }
  }

  async clearCredentials(): Promise<void> {
    await this.removeItem(CREDENTIALS_KEY);
  }

  async getStableDeviceId(): Promise<string | null> {
    return this.getItem(DEVICE_ID_KEY);
  }
}

export class InMemoryCredentialStore implements MobileCredentialStore {
  private creds: MiCredentials | null = null;
  private deviceId: string | null = null;

  async loadCredentials(): Promise<MiCredentials | null> {
    return this.creds ? { ...this.creds } : null;
  }

  async saveCredentials(creds: MiCredentials): Promise<void> {
    this.creds = { ...creds };
    if (creds.deviceId) this.deviceId = creds.deviceId;
  }

  async clearCredentials(): Promise<void> {
    this.creds = null;
  }

  async getStableDeviceId(): Promise<string | null> {
    return this.deviceId;
  }
}
