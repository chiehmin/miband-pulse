import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { SplashScreen } from '@capacitor/splash-screen';
import { StatusBar, Style } from '@capacitor/status-bar';
import type { Theme } from '@miband-pulse/web';

export function syncNativeStatusBar(theme: Theme): void {
  if (!Capacitor.isNativePlatform()) return;
  const isDark = theme === 'dark';
  void StatusBar.setStyle({ style: isDark ? Style.Dark : Style.Light }).catch(() => undefined);
  if (Capacitor.getPlatform() === 'android') {
    void StatusBar.setOverlaysWebView({ overlay: true }).catch(() => undefined);
    void StatusBar.setBackgroundColor({ color: isDark ? '#09090b' : '#f4f4f5' }).catch(
      () => undefined,
    );
  }
}

export function attachNativeBackButtonHandler(): void {
  if (Capacitor.getPlatform() !== 'android') return;
  void App.addListener('backButton', ({ canGoBack }) => {
    const backEvent = new CustomEvent('miband-pulse:back', { cancelable: true });
    const notPrevented = window.dispatchEvent(backEvent);
    if (!notPrevented) {
      // Handled by React UI (e.g. returned to Today tab)
      return;
    }
    if (canGoBack) {
      window.history.back();
    } else {
      void App.exitApp();
    }
  });
}

export function hideNativeSplashScreen(): void {
  if (!Capacitor.isNativePlatform()) return;
  void SplashScreen.hide({ fadeOutDuration: 200 }).catch(() => undefined);
}

export async function getNativeAppVersion(): Promise<string> {
  const fallback = import.meta.env.VITE_APP_VERSION || '0.1.0';
  if (!Capacitor.isNativePlatform()) return fallback;
  try {
    const info = await App.getInfo();
    return info.version?.trim() || fallback;
  } catch {
    return fallback;
  }
}
