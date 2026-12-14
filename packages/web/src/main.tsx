import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { resolveInitialLang } from './lib/connection';
import { ensureLocaleLoaded } from './lib/i18n';
import { IS_MOBILE_BUILD } from './lib/localAdapter';

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`)
      .catch(() => undefined);
  });
}

// Recover once from stale Vite lazy-chunk URLs after a server upgrade (guarded against reload loops).
window.addEventListener('vite:preloadError', (event) => {
  try {
    const key = 'mp_preload_reload_ts';
    const last = Number(sessionStorage.getItem(key) || '0');
    if (Date.now() - last > 30_000) {
      sessionStorage.setItem(key, String(Date.now()));
      event.preventDefault();
      window.location.reload();
    }
  } catch {
    // ignore storage errors in private mode
  }
});

// Disable pinch-to-zoom only inside the Capacitor native app shell; preserve browser/PWA zoom (WCAG 1.4.4).
if (IS_MOBILE_BUILD) {
  document.documentElement.classList.add('native-shell');
  const preventZoom = (event: Event) => {
    event.preventDefault();
  };
  document.addEventListener('gesturestart', preventZoom, { passive: false });
  document.addEventListener('gesturechange', preventZoom, { passive: false });
  document.addEventListener('gestureend', preventZoom, { passive: false });
}

async function mountApp(): Promise<void> {
  try {
    await ensureLocaleLoaded(resolveInitialLang());
  } catch {
    // Fall back to bundled English dictionary if chunk fails to load offline
  }
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </StrictMode>,
  );
}

void mountApp();
