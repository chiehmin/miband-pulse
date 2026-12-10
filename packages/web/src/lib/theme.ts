import { getLocalApiAdapter } from './localAdapter';

export type Theme = 'light' | 'dark';

const THEME_KEY = 'miband_pulse_theme_v1';

export function resolveInitialTheme(): Theme {
  if (typeof window === 'undefined') return 'dark';
  const param = new URLSearchParams(window.location.search).get('theme');
  if (param === 'light' || param === 'dark') return param;
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore storage access errors
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applyTheme(theme: Theme, persist = true): void {
  const isDark = theme === 'dark';
  document.documentElement.classList.toggle('dark', isDark);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', isDark ? '#09090b' : '#f4f4f5');
  }
  getLocalApiAdapter()?.onThemeChange?.(theme);
  if (persist) {
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore storage access errors
    }
  }
}

export function subscribeSystemTheme(onChange: (theme: Theme) => void): () => void {
  const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
  if (!mq) return () => {};
  const handler = (e: MediaQueryListEvent) => {
    try {
      if (localStorage.getItem(THEME_KEY)) return;
    } catch {
      // ignore
    }
    const next: Theme = e.matches ? 'dark' : 'light';
    applyTheme(next, false);
    onChange(next);
  };
  mq.addEventListener('change', handler);
  return () => mq.removeEventListener('change', handler);
}
