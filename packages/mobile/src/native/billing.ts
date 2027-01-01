import { Capacitor, registerPlugin } from '@capacitor/core';

export interface NativeTipProduct {
  id: string;
  title?: string;
  description?: string;
  displayPrice: string;
  priceMicros?: number;
  currencyCode?: string;
}

export interface NativeTipProductsResult {
  available: boolean;
  products: NativeTipProduct[];
}

export interface NativeTipPurchaseResult {
  status: 'purchased' | 'pending' | 'cancelled';
  productId?: string;
  transactionId?: string;
}

export interface NativeTipJarAdapter {
  getTipProducts(options: { productIds: string[] }): Promise<NativeTipProductsResult>;
  purchaseTip(options: { productId: string }): Promise<NativeTipPurchaseResult>;
}

interface MiBillingNativePlugin {
  getTipProducts(options: { productIds: string[] }): Promise<NativeTipProductsResult>;
  purchaseTip(options: { productId: string }): Promise<NativeTipPurchaseResult>;
}

const MiBillingNative = registerPlugin<MiBillingNativePlugin>('MiBilling');

/**
 * Returns the Capacitor native billing adapter backed by `MiBillingPlugin`
 * (StoreKit 2 on iOS, Google Play Billing 9.x on Android), or `null` on web /
 * environments where the native plugin is unavailable.
 */
export function createNativeTipJarAdapter(): NativeTipJarAdapter | null {
  if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable('MiBilling')) {
    return null;
  }
  return {
    getTipProducts: (options) => MiBillingNative.getTipProducts(options),
    purchaseTip: (options) => MiBillingNative.purchaseTip(options),
  };
}
