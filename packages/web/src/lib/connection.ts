const STORAGE_KEY = 'miband_pulse_connection_v1';
const LANG_KEY = 'miband_pulse_lang_v1';

export interface SavedConnection {
  /** Empty string means same-origin backend; otherwise normalized origin like https://health.example.com */
  serverUrl: string;
  token: string;
  authRequired: boolean;
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (!/^https?:\/\//i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

export function loadConnection(): SavedConnection | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedConnection>;
    if (typeof parsed.serverUrl !== 'string' || typeof parsed.token !== 'string') {
      return null;
    }
    return {
      serverUrl: parsed.serverUrl,
      token: parsed.token,
      authRequired: Boolean(parsed.authRequired),
    };
  } catch {
    return null;
  }
}

export function saveConnection(conn: SavedConnection): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(conn));
}

export function clearConnection(): void {
  localStorage.removeItem(STORAGE_KEY);
}

export function loadSavedLang(): 'zh-TW' | 'en' {
  const raw = localStorage.getItem(LANG_KEY);
  if (raw === 'en' || raw === 'zh-TW') return raw;
  return navigator.language.toLowerCase().startsWith('zh') ? 'zh-TW' : 'en';
}

export function saveLang(lang: 'zh-TW' | 'en'): void {
  localStorage.setItem(LANG_KEY, lang);
}
