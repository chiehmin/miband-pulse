const FULL_MAX_EDGE = 1280;
const FULL_FALLBACK_EDGE = 960;
const FULL_MAX_BYTES = 1_200_000;
const FULL_QUALITIES = [0.8, 0.65, 0.5] as const;

const THUMB_MAX_EDGE = 320;
const THUMB_FALLBACK_EDGE = 240;
const THUMB_MAX_BYTES = 140_000;
const THUMB_QUALITIES = [0.72, 0.55, 0.4] as const;

const MAX_RAW_INPUT_BYTES = 30 * 1024 * 1024; // 30 MiB guard before decode

export type MealImageErrorCode = 'too_large' | 'decode_failed' | 'encoder_unavailable';

export class MealImageError extends Error {
  readonly code: MealImageErrorCode;

  constructor(code: MealImageErrorCode, message: string) {
    super(message);
    this.name = 'MealImageError';
    this.code = code;
  }
}

export interface CompressedMealPhoto {
  photoDataUrl: string;
  thumbDataUrl: string | null;
  width: number;
  height: number;
}

export function estimateDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return dataUrl.length;
  const b64 = dataUrl.slice(comma + 1);
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.floor((b64.length * 3) / 4) - padding;
}

function isValidJpegDataUrlWithin(dataUrl: string, maxBytes: number): boolean {
  if (!dataUrl.startsWith('data:image/jpeg;base64,')) return false;
  const bytes = estimateDataUrlBytes(dataUrl);
  return bytes >= 4 && bytes <= maxBytes;
}

function fitDimensions(
  srcWidth: number,
  srcHeight: number,
  maxEdge: number,
): { width: number; height: number } {
  const longest = Math.max(srcWidth, srcHeight);
  if (longest <= maxEdge) {
    return { width: Math.max(1, Math.round(srcWidth)), height: Math.max(1, Math.round(srcHeight)) };
  }
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(srcWidth * scale)),
    height: Math.max(1, Math.round(srcHeight * scale)),
  };
}

function renderToJpeg(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  maxEdge: number,
  qualities: readonly number[],
  maxBytes: number,
): { dataUrl: string; width: number; height: number } {
  const { width, height } = fitDimensions(srcWidth, srcHeight, maxEdge);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    throw new MealImageError('encoder_unavailable', 'Unable to initialize image encoder.');
  }
  try {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(source, 0, 0, width, height);

    let last = '';
    for (const q of qualities) {
      last = canvas.toDataURL('image/jpeg', q);
      if (isValidJpegDataUrlWithin(last, maxBytes)) {
        return { dataUrl: last, width, height };
      }
    }
    return { dataUrl: last, width, height };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function encodeSource(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
): CompressedMealPhoto {
  if (!Number.isFinite(srcWidth) || !Number.isFinite(srcHeight) || srcWidth <= 0 || srcHeight <= 0) {
    throw new MealImageError('decode_failed', 'Failed to decode selected image.');
  }

  let full = renderToJpeg(
    source,
    srcWidth,
    srcHeight,
    FULL_MAX_EDGE,
    FULL_QUALITIES,
    FULL_MAX_BYTES,
  );
  if (!isValidJpegDataUrlWithin(full.dataUrl, FULL_MAX_BYTES)) {
    full = renderToJpeg(
      source,
      srcWidth,
      srcHeight,
      FULL_FALLBACK_EDGE,
      [0.65, 0.5, 0.4],
      FULL_MAX_BYTES,
    );
  }
  if (!full.dataUrl.startsWith('data:image/jpeg;base64,') || estimateDataUrlBytes(full.dataUrl) < 4) {
    throw new MealImageError('encoder_unavailable', 'Unable to initialize image encoder.');
  }
  if (!isValidJpegDataUrlWithin(full.dataUrl, FULL_MAX_BYTES)) {
    throw new MealImageError('too_large', 'Image is too large after compression.');
  }

  let thumb = renderToJpeg(
    source,
    srcWidth,
    srcHeight,
    THUMB_MAX_EDGE,
    THUMB_QUALITIES,
    THUMB_MAX_BYTES,
  );
  if (!isValidJpegDataUrlWithin(thumb.dataUrl, THUMB_MAX_BYTES)) {
    thumb = renderToJpeg(
      source,
      srcWidth,
      srcHeight,
      THUMB_FALLBACK_EDGE,
      [0.5, 0.35],
      THUMB_MAX_BYTES,
    );
  }
  const thumbDataUrl = isValidJpegDataUrlWithin(thumb.dataUrl, THUMB_MAX_BYTES)
    ? thumb.dataUrl
    : null;

  return {
    photoDataUrl: full.dataUrl,
    thumbDataUrl,
    width: full.width,
    height: full.height,
  };
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new MealImageError('decode_failed', 'Failed to decode selected image.'));
    img.src = src;
  });
}

/**
 * Decodes, auto-orients, strips EXIF metadata (including GPS), and re-encodes a meal photo
 * into a <=1280px display JPEG and an optional <=320px thumbnail JPEG.
 */
export async function compressMealImageFromBlob(blob: Blob): Promise<CompressedMealPhoto> {
  if (blob.size <= 0) {
    throw new MealImageError('decode_failed', 'Failed to decode selected image.');
  }
  if (blob.size > MAX_RAW_INPUT_BYTES) {
    throw new MealImageError('too_large', 'Image is too large after compression.');
  }

  if (typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    } catch {
      bitmap = null;
    }
    if (bitmap) {
      try {
        return encodeSource(bitmap, bitmap.width, bitmap.height);
      } finally {
        bitmap.close();
      }
    }
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await loadHtmlImage(objectUrl);
    return encodeSource(img, img.naturalWidth || img.width, img.naturalHeight || img.height);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function compressMealImageFromUrl(url: string): Promise<CompressedMealPhoto> {
  let fetchedBlob: Blob | null = null;
  try {
    const res = await fetch(url);
    if (res.ok) {
      fetchedBlob = await res.blob();
    }
  } catch {
    fetchedBlob = null;
  }
  if (fetchedBlob) {
    return compressMealImageFromBlob(fetchedBlob);
  }
  const img = await loadHtmlImage(url);
  return encodeSource(img, img.naturalWidth || img.width, img.naturalHeight || img.height);
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
