import { useEffect, useState } from 'react';
import type { PulseApiClient } from '../lib/api';
import type { MealLogRecord } from '../lib/types';

function getImmediateSrc(meal: MealLogRecord | null, variant: 'full' | 'thumb'): string | null {
  if (!meal || !meal.hasPhoto) return null;
  if (variant === 'thumb') {
    return meal.thumbUrl || meal.thumbDataUrl || meal.photoUrl || null;
  }
  return meal.photoUrl || null;
}

/**
 * Resolves a displayable image URL for a meal log, returning synchronously for Mobile/Demo
 * and inline thumbnails (with zero 1-frame stale flash when switching meals), while
 * fetching authenticated Server full/un-inlined photos and ref-counting `blob:` URLs so
 * LRU eviction never revokes an image while it is still mounted.
 */
export function useMealPhotoSrc(
  api: PulseApiClient | null,
  meal: MealLogRecord | null,
  variant: 'full' | 'thumb' = 'thumb',
): string | null {
  const immediate = getImmediateSrc(meal, variant);
  const fallbackThumb =
    variant === 'full' && meal?.hasPhoto ? meal.thumbUrl || meal.thumbDataUrl || null : null;
  const targetKey = meal?.hasPhoto
    ? `${meal.id}:${variant}:${meal.photoSha256 ?? ''}:${meal.updatedAt}`
    : '';

  const [asyncResult, setAsyncResult] = useState<{
    api: PulseApiClient;
    key: string;
    url: string;
  } | null>(null);

  useEffect(() => {
    if (!meal || !meal.hasPhoto || immediate || !api) {
      setAsyncResult(null);
      return;
    }

    setAsyncResult((prev) => (prev && (prev.api !== api || prev.key !== targetKey) ? null : prev));
    let active = true;
    let retainedUrl: string | null = null;

    void api
      .resolveMealPhotoUrl(meal, variant, { retain: true })
      .then((url) => {
        if (!url) return;
        if (!active || !api.isMealPhotoUrlAlive(url)) {
          api.releaseMealPhotoUrl(url);
          return;
        }
        retainedUrl = url;
        setAsyncResult({ api, key: targetKey, url });
      })
      .catch(() => {
        // Keep thumbnail fallback or placeholder on transient fetch error
      });

    return () => {
      active = false;
      if (retainedUrl) {
        api.releaseMealPhotoUrl(retainedUrl);
      }
    };
  }, [
    api,
    immediate,
    meal?.id,
    meal?.hasPhoto,
    meal?.photoSha256,
    meal?.updatedAt,
    targetKey,
    variant,
  ]);

  if (!meal || !meal.hasPhoto) return null;
  if (immediate) return immediate;
  if (
    api &&
    asyncResult &&
    asyncResult.api === api &&
    asyncResult.key === targetKey &&
    api.isMealPhotoUrlAlive(asyncResult.url)
  ) {
    return asyncResult.url;
  }
  return fallbackThumb;
}
