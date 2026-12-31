import {
  AI_PROVIDERS,
  DEFAULT_AI_SETTINGS,
  getAiProvider,
  isAiProviderId,
  type AiSettings,
  type AiSettingsState,
} from './types';

const CONFIG_STORAGE_KEY = 'miband_pulse_ai_config_v1';
export const AI_API_KEY_STORE_KEY = 'miband_pulse_ai_api_key_v1';

/**
 * Pluggable secret store (Android Keystore / iOS Keychain on mobile).
 * When absent (web / server mode) the API key falls back to localStorage.
 */
export interface AiSecretStore {
  load(key: string): Promise<string | null>;
  save(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

let secretStore: AiSecretStore | null = null;

export function registerAiSecretStore(store: AiSecretStore | null): void {
  secretStore = store;
}

type Listener = () => void;
const listeners = new Set<Listener>();

export function subscribeAiSettings(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notifyAiSettingsChanged(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // A broken subscriber must never break settings persistence.
    }
  }
}

function getLocalStorage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function readPlaintextApiKey(): string | null {
  const storage = getLocalStorage();
  if (!storage) return null;
  try {
    const value = storage.getItem(AI_API_KEY_STORE_KEY);
    return value && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
}

function clearPlaintextApiKey(): void {
  const storage = getLocalStorage();
  if (!storage) return;
  try {
    storage.removeItem(AI_API_KEY_STORE_KEY);
  } catch {
    // ignore quota / privacy-mode errors
  }
}

export function loadAiSettings(): AiSettings {
  const fallback = { ...DEFAULT_AI_SETTINGS };
  const storage = getLocalStorage();
  if (!storage) return fallback;
  try {
    const raw = storage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<AiSettings> | null;
    if (!parsed || typeof parsed !== 'object') return fallback;
    const provider = isAiProviderId(parsed.provider) ? parsed.provider : fallback.provider;
    const preset = getAiProvider(provider);
    const baseUrl =
      typeof parsed.baseUrl === 'string' ? parsed.baseUrl.trim() : preset.baseUrl;
    const model = typeof parsed.model === 'string' ? parsed.model.trim() : preset.defaultModel;
    return { provider, baseUrl, model };
  } catch {
    return fallback;
  }
}

export function saveAiSettings(settings: AiSettings): void {
  const next: AiSettings = {
    provider: isAiProviderId(settings.provider) ? settings.provider : DEFAULT_AI_SETTINGS.provider,
    baseUrl: settings.baseUrl.trim(),
    model: settings.model.trim(),
  };
  const storage = getLocalStorage();
  if (storage) {
    try {
      storage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore quota / privacy-mode errors
    }
  }
  notifyAiSettingsChanged();
}

export async function loadAiApiKey(): Promise<string | null> {
  if (secretStore) {
    let secure: string | null = null;
    try {
      secure = await secretStore.load(AI_API_KEY_STORE_KEY);
    } catch (err) {
      console.error('[AI] Failed to read API key from secure storage:', err);
    }
    if (secure && secure.trim()) return secure.trim();

    // One-time transparent migration of a legacy plaintext key.
    const legacy = readPlaintextApiKey();
    if (legacy) {
      try {
        await secretStore.save(AI_API_KEY_STORE_KEY, legacy);
        clearPlaintextApiKey();
      } catch (err) {
        console.error('[AI] Failed to migrate API key into secure storage:', err);
      }
      return legacy;
    }
    return null;
  }
  return readPlaintextApiKey();
}

export async function saveAiApiKey(value: string): Promise<void> {
  const key = value.trim();
  if (!key) {
    await clearAiApiKey();
    return;
  }
  if (secretStore) {
    await secretStore.save(AI_API_KEY_STORE_KEY, key);
    clearPlaintextApiKey();
    notifyAiSettingsChanged();
    return;
  }
  const storage = getLocalStorage();
  if (!storage) throw new Error('Local storage is unavailable.');
  storage.setItem(AI_API_KEY_STORE_KEY, key);
  notifyAiSettingsChanged();
}

export async function clearAiApiKey(): Promise<void> {
  if (secretStore) {
    try {
      await secretStore.remove(AI_API_KEY_STORE_KEY);
    } finally {
      clearPlaintextApiKey();
    }
  } else {
    clearPlaintextApiKey();
  }
  notifyAiSettingsChanged();
}

export async function loadAiSettingsState(): Promise<AiSettingsState> {
  const [settings, apiKey] = await Promise.all([Promise.resolve(loadAiSettings()), loadAiApiKey()]);
  return { ...settings, hasApiKey: Boolean(apiKey && apiKey.trim()) };
}

export function isSupportedAiProvider(value: unknown): boolean {
  return AI_PROVIDERS.some((provider) => provider.id === value);
}
