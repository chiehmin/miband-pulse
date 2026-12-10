import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App, registerLocalApiAdapter } from '@miband-pulse/web';
import './mobile.css';
import { createCapacitorHttpTransport } from './native/capacitorHttpTransport';
import { createMobileBackendAdapter } from './native/mobileBackend';
import {
  attachNativeBackButtonHandler,
  getNativeAppVersion,
  hideNativeSplashScreen,
  syncNativeStatusBar,
} from './native/nativeChrome';
import { NativeSecureCredentialStore } from './native/secureCredentials';
import { createDefaultHealthStore } from './native/sqliteStore';

// Disable pinch-to-zoom on iOS WKWebView / Android WebView while preserving single-finger scroll & taps.
const preventZoom = (event: Event) => {
  event.preventDefault();
};
document.addEventListener('gesturestart', preventZoom, { passive: false });
document.addEventListener('gesturechange', preventZoom, { passive: false });
document.addEventListener('gestureend', preventZoom, { passive: false });
document.addEventListener(
  'touchmove',
  (event: TouchEvent) => {
    if (event.touches.length > 1) {
      event.preventDefault();
    }
  },
  { passive: false },
);

async function bootstrapMobileApp(): Promise<void> {
  const store = createDefaultHealthStore();
  const credentials = new NativeSecureCredentialStore();
  const transport = createCapacitorHttpTransport();

  const { adapter, syncManager } = createMobileBackendAdapter({
    store,
    credentials,
    transport,
    onThemeChange: syncNativeStatusBar,
    getAppVersion: getNativeAppVersion,
  });

  registerLocalApiAdapter(adapter);
  attachNativeBackButtonHandler();

  // Sync initial status bar style right away
  const isDark = document.documentElement.classList.contains('dark');
  syncNativeStatusBar(isDark ? 'dark' : 'light');

  try {
    await store.init();
  } catch (err) {
    console.error('[MiBand Pulse Mobile] Failed to initialize on-device SQLite:', err);
  }

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );

  hideNativeSplashScreen();
  syncManager.attachLifecycleHooks();
}

void bootstrapMobileApp();
