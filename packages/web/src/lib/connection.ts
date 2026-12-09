import { AuthUser } from './types';

const STORAGE_KEY = 'miband_pulse_session_v1';
const LEGACY_STORAGE_KEY = 'miband_pulse_connection_v1';
const LANG_KEY = 'miband_pulse_lang_v1';

export interface SavedSession {
  token: string;
  authRequired: boolean;
  user?: AuthUser | null;
}

export function loadSession(): SavedSession | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedSession>;
    if (typeof parsed.token !== 'string') {
      return null;
    }
    return {
      token: parsed.token,
      authRequired: Boolean(parsed.authRequired),
      user: parsed.user ?? null,
    };
  } catch {
    return null;
  }
}

export function saveSession(session: SavedSession): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
}

export function clearSession(): void {
  localStorage.removeItem(STORAGE_KEY);
  localStorage.removeItem(LEGACY_STORAGE_KEY);
}

export function loadSavedLang(): 'zh-TW' | 'en' {
  const raw = localStorage.getItem(LANG_KEY);
  if (raw === 'en' || raw === 'zh-TW') return raw;
  return navigator.language.toLowerCase().startsWith('zh') ? 'zh-TW' : 'en';
}

export function saveLang(lang: 'zh-TW' | 'en'): void {
  localStorage.setItem(LANG_KEY, lang);
}
