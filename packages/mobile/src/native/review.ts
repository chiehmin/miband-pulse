import { Capacitor, registerPlugin } from '@capacitor/core';

export interface NativeStoreReviewResult {
  requested: boolean;
}

export interface NativeStoreReviewAdapter {
  requestReview(): Promise<NativeStoreReviewResult>;
}

interface MiReviewNativePlugin {
  requestReview(): Promise<NativeStoreReviewResult>;
}

const MiReviewNative = registerPlugin<MiReviewNativePlugin>('MiReview');

/**
 * Returns the Capacitor native in-app review adapter backed by `MiReviewPlugin`
 * (StoreKit `AppStore.requestReview` on iOS, Google Play In-App Review on Android),
 * or `null` on web / environments where the native plugin is unavailable.
 */
export function createNativeStoreReviewAdapter(): NativeStoreReviewAdapter | null {
  if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable('MiReview')) {
    return null;
  }
  return {
    requestReview: () => MiReviewNative.requestReview(),
  };
}
