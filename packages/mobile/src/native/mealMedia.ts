import { Camera, CameraResultType, CameraSource } from '@capacitor/camera';
import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { MEAL_MAX_PHOTO_BYTES } from '@miband-pulse/core';

const MEALS_DIR = 'meals';
const ANDROID_PICTURES_DIR = 'Pictures';
const SAFE_FILE_NAME_RE = /^[a-z0-9_-]+\.jpg$/;
const CAMERA_TEMP_JPEG_RE = /^JPEG_.*\.jpg$/i;
const ANDROID_GALLERY_TEMP_RE = /^(?:\d+|image:\d+)\.\d{13}\.jpe?g$/i;

export interface NativeCapturedPhoto {
  webPath?: string;
  dataUrl?: string;
  /** Removes the raw EXIF-bearing temporary file created by `@capacitor/camera` after compression. */
  cleanup?: () => Promise<void>;
}

export interface NativeMealMediaAdapter {
  readonly isNative: boolean;
  capturePhoto(source: 'camera' | 'photos'): Promise<NativeCapturedPhoto | null>;
}

export interface MealMediaFileStore {
  writeJpeg(relPath: string, base64: string, byteLength: number): Promise<void>;
  deleteFile(relPath: string): Promise<void>;
  deleteAll(): Promise<void>;
  resolveDisplayUrl(relPath: string): Promise<string | null>;
  readBase64?(relPath: string): Promise<string | null>;
  getTotalBytes(knownRelPaths: readonly string[]): Promise<number>;
}

function assertSafeFileName(relPath: string): void {
  if (!SAFE_FILE_NAME_RE.test(relPath)) {
    throw new Error('Invalid meal photo filename.');
  }
}

export function isUserCancelledCameraError(err: unknown): boolean {
  const msg = String(
    err && typeof err === 'object' && 'message' in err
      ? (err as { message?: unknown }).message
      : err ?? '',
  ).toLowerCase();
  return (
    msg.includes('cancel') ||
    msg.includes('no image picked') ||
    msg.includes('user did not pick')
  );
}

function stripQueryAndHash(rawPath: string): string {
  return rawPath.split('?')[0].split('#')[0].replace(/\/+$/, '');
}

function extractSafeBaseName(stripped: string): string | null {
  const idx = stripped.lastIndexOf('/');
  const base = idx >= 0 ? stripped.slice(idx + 1) : stripped;
  if (!base || base === '.' || base === '..' || base.includes('\\')) return null;
  try {
    const decoded = decodeURIComponent(base);
    if (!decoded || decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\\')) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

/**
 * Deletes a temporary image file written by `@capacitor/camera` (which retains full EXIF/GPS
 * when `CameraResultType.Uri` is used), failing closed to explicit `Directory` temp roots on
 * Android/iOS so arbitrary app-sandbox paths can never be deleted and Android 11–12 never
 * prompts for legacy external storage permissions (which `@capacitor/filesystem` triggers when
 * `directory` is omitted).
 */
export async function deleteCameraTempFile(
  rawPath: string | undefined,
  platform: string = Capacitor.getPlatform(),
): Promise<void> {
  if (!rawPath || /^content:\/\//i.test(rawPath)) return;
  const stripped = stripQueryAndHash(rawPath);
  const base = extractSafeBaseName(stripped);
  if (!base) return;
  const dirPath = stripped.slice(0, stripped.lastIndexOf('/') + 1);
  if (!dirPath || dirPath.split('/').includes('..') || /%2e%2e/i.test(dirPath)) return;

  const attempts: Array<{ directory: Directory; path: string }> = [];
  if (platform === 'android') {
    if (/\/Android\/data\/[^/]+\/files\/Pictures\/$/i.test(dirPath)) {
      attempts.push({ directory: Directory.External, path: `${ANDROID_PICTURES_DIR}/${base}` });
    } else if (/\/Android\/data\/[^/]+\/cache\/$/i.test(dirPath)) {
      attempts.push({ directory: Directory.ExternalCache, path: base });
    } else if (/\/cache\/$/i.test(dirPath)) {
      attempts.push({ directory: Directory.Cache, path: base });
    }
  } else if (platform === 'ios') {
    if (/\/tmp\/$/i.test(dirPath) || /\/NSTemporaryDirectory\/$/i.test(dirPath)) {
      attempts.push({ directory: Directory.Temporary, path: base });
    } else if (/\/Caches\/$/i.test(dirPath)) {
      attempts.push({ directory: Directory.Cache, path: base });
    }
  }

  for (const target of attempts) {
    try {
      await Filesystem.deleteFile(target);
      return;
    } catch {
      // Try next candidate location or ignore if OS already purged the temp file
    }
  }
}

async function sweepLeftoverCameraTemps(options: { zeroByteOnly?: boolean } = {}): Promise<void> {
  const platform = Capacitor.getPlatform();
  const targets: Array<{ directory: Directory; path: string; prefix: string }> =
    platform === 'android'
      ? [
          { directory: Directory.External, path: ANDROID_PICTURES_DIR, prefix: `${ANDROID_PICTURES_DIR}/` },
          { directory: Directory.Cache, path: '', prefix: '' },
        ]
      : platform === 'ios'
        ? [{ directory: Directory.Temporary, path: '', prefix: '' }]
        : [];

  for (const t of targets) {
    try {
      const { files } = await Filesystem.readdir({ directory: t.directory, path: t.path });
      for (const entry of files) {
        if (entry.type !== 'file') continue;
        const isCamFile =
          platform === 'android'
            ? CAMERA_TEMP_JPEG_RE.test(entry.name) ||
              (t.directory === Directory.Cache && ANDROID_GALLERY_TEMP_RE.test(entry.name))
            : /^photo-\d+\.jpg$/i.test(entry.name);
        if (!isCamFile) continue;
        if (options.zeroByteOnly && entry.size !== 0) continue;
        await Filesystem.deleteFile({
          directory: t.directory,
          path: `${t.prefix}${entry.name}`,
        }).catch(() => undefined);
      }
    } catch {
      // Directory absent or inaccessible
    }
  }
}

/**
 * Persists compressed meal JPEGs inside Capacitor's private `Directory.Data/meals/`
 * folder and serves them straight via `Capacitor.convertFileSrc` (zero Base64 bridge
 * copying while scrolling meal history).
 */
export class CapacitorMealFileStore implements MealMediaFileStore {
  private dirReady = false;
  private baseWebUrl: string | null = null;

  private async ensureDir(): Promise<void> {
    if (this.dirReady) return;
    try {
      await Filesystem.mkdir({
        directory: Directory.Data,
        path: MEALS_DIR,
        recursive: true,
      });
      this.dirReady = true;
    } catch (err) {
      const msg = String(err ?? '').toLowerCase();
      if (msg.includes('exist')) {
        this.dirReady = true;
      }
    }
  }

  private async getBaseWebUrl(): Promise<string | null> {
    if (this.baseWebUrl) return this.baseWebUrl;
    await this.ensureDir();
    try {
      const { uri } = await Filesystem.getUri({
        directory: Directory.Data,
        path: MEALS_DIR,
      });
      const converted = Capacitor.convertFileSrc(uri).replace(/\/+$/, '');
      if (converted) {
        this.baseWebUrl = converted;
      }
      return this.baseWebUrl;
    } catch {
      return null;
    }
  }

  async writeJpeg(relPath: string, base64: string): Promise<void> {
    assertSafeFileName(relPath);
    await this.ensureDir();
    await Filesystem.writeFile({
      directory: Directory.Data,
      path: `${MEALS_DIR}/${relPath}`,
      data: base64,
      recursive: true,
    });
    this.dirReady = true;
  }

  async deleteFile(relPath: string): Promise<void> {
    if (!SAFE_FILE_NAME_RE.test(relPath)) return;
    try {
      await Filesystem.deleteFile({
        directory: Directory.Data,
        path: `${MEALS_DIR}/${relPath}`,
      });
    } catch {
      // Best-effort cleanup if already deleted
    }
  }

  async deleteAll(): Promise<void> {
    try {
      await Filesystem.rmdir({
        directory: Directory.Data,
        path: MEALS_DIR,
        recursive: true,
      });
    } catch {
      // Directory may not exist yet
    } finally {
      this.dirReady = false;
      this.baseWebUrl = null;
    }
    // Also sweep any leftover raw camera temp files outside `Directory.Data/meals/`.
    await sweepLeftoverCameraTemps({ zeroByteOnly: false });
  }

  async resolveDisplayUrl(relPath: string): Promise<string | null> {
    if (!SAFE_FILE_NAME_RE.test(relPath)) return null;
    const base = await this.getBaseWebUrl();
    return base ? `${base}/${relPath}` : null;
  }

  async readBase64(relPath: string): Promise<string | null> {
    if (!SAFE_FILE_NAME_RE.test(relPath)) return null;
    try {
      const fullPath = `${MEALS_DIR}/${relPath}`;
      if (typeof Filesystem.stat === 'function') {
        const info = await Filesystem.stat({ directory: Directory.Data, path: fullPath });
        if (typeof info?.size === 'number' && info.size > MEAL_MAX_PHOTO_BYTES) {
          return null;
        }
      }
      const { data } = await Filesystem.readFile({
        directory: Directory.Data,
        path: fullPath,
      });
      if (typeof data === 'string' && data.length > 0) {
        return data;
      }
      if (data instanceof Blob && data.size > 0 && data.size <= MEAL_MAX_PHOTO_BYTES) {
        const buf = new Uint8Array(await data.arrayBuffer());
        let bin = '';
        for (let i = 0; i < buf.length; i += 0x8000) {
          bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        }
        return globalThis.btoa(bin);
      }
      return null;
    } catch {
      return null;
    }
  }

  async getTotalBytes(knownRelPaths: readonly string[]): Promise<number> {
    if (knownRelPaths.length === 0) return 0;
    try {
      const { files } = await Filesystem.readdir({
        directory: Directory.Data,
        path: MEALS_DIR,
      });
      const known = new Set(knownRelPaths);
      let total = 0;
      for (const entry of files) {
        if (known.has(entry.name) && typeof entry.size === 'number' && Number.isFinite(entry.size)) {
          total += entry.size;
        }
      }
      return total;
    } catch {
      return 0;
    }
  }
}

/**
 * In-memory fallback used in browser preview and Vitest runs when native Capacitor
 * filesystem APIs are unavailable.
 */
export class InMemoryMealFileStore implements MealMediaFileStore {
  private readonly files = new Map<string, { base64: string; byteLength: number }>();

  async writeJpeg(relPath: string, base64: string, byteLength: number): Promise<void> {
    assertSafeFileName(relPath);
    this.files.set(relPath, { base64, byteLength });
  }

  async deleteFile(relPath: string): Promise<void> {
    this.files.delete(relPath);
  }

  async deleteAll(): Promise<void> {
    this.files.clear();
  }

  async resolveDisplayUrl(relPath: string): Promise<string | null> {
    const entry = this.files.get(relPath);
    return entry ? `data:image/jpeg;base64,${entry.base64}` : null;
  }

  async readBase64(relPath: string): Promise<string | null> {
    return this.files.get(relPath)?.base64 ?? null;
  }

  async getTotalBytes(knownRelPaths: readonly string[]): Promise<number> {
    let total = 0;
    for (const rel of knownRelPaths) {
      total += this.files.get(rel)?.byteLength ?? 0;
    }
    return total;
  }
}

export function createDefaultMealFileStore(): MealMediaFileStore {
  return Capacitor.isNativePlatform()
    ? new CapacitorMealFileStore()
    : new InMemoryMealFileStore();
}

/**
 * Native camera / photo picker adapter backed by `@capacitor/camera`.
 * Uses `saveToGallery: false`, system Photo Picker on Android (no `READ_MEDIA_IMAGES`),
 * and returns a `cleanup()` callback to delete the raw EXIF-bearing temp file immediately
 * once client-side EXIF-stripped JPEG compression finishes.
 */
export function createNativeMealMediaAdapter(): NativeMealMediaAdapter | null {
  if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable('Camera')) {
    return null;
  }
  return {
    isNative: true,
    async capturePhoto(source) {
      const platform = Capacitor.getPlatform();
      try {
        const photo = await Camera.getPhoto({
          source: source === 'camera' ? CameraSource.Camera : CameraSource.Photos,
          resultType: CameraResultType.Uri,
          quality: 88,
          width: 1600,
          correctOrientation: true,
          saveToGallery: false,
        });
        const tempPath = photo.path;
        const cleanup = tempPath ? () => deleteCameraTempFile(tempPath, platform) : undefined;
        if (photo.webPath) return { webPath: photo.webPath, cleanup };
        if (photo.dataUrl) return { dataUrl: photo.dataUrl, cleanup };
        await cleanup?.();
        return null;
      } catch (err) {
        if (isUserCancelledCameraError(err)) {
          // On Android, cancelling the stock camera intent can leave a 0-byte `JPEG_*.jpg`.
          if (source === 'camera' && platform === 'android') {
            await sweepLeftoverCameraTemps({ zeroByteOnly: true });
          }
          return null;
        }
        throw err;
      }
    },
  };
}
