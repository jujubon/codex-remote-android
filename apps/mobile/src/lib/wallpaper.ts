import { useSyncExternalStore } from 'react';
import { extractHue, type Mode } from './scenes';

export type Wallpaper = { file: Blob; hue: number };
export type Photos = Partial<Record<Mode, Wallpaper>>;
export type PhotoChanges = Partial<Record<Mode, Wallpaper | null>>;
type PhotoState = { photos: Photos; urls: Partial<Record<Mode, string>>; failed?: boolean };
const modes: Mode[] = ['light', 'dark'];
const storeName = 'pictures';
const listeners = new Set<() => void>();
let state: PhotoState = { photos: {}, urls: {} };
let generation = 0;
export function wallpaperState() { return state; }
export function useWallpapers() {
  return useSyncExternalStore(fn => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    wallpaperState, wallpaperState);
}
function publish(photos: Photos, failed = false) {
  const urls: PhotoState['urls'] = {};
  const old = state;
  for (const mode of modes) {
    const entry = photos[mode];
    if (entry) urls[mode] = entry === old.photos[mode] ? old.urls[mode] : URL.createObjectURL(entry.file);
    const obsolete = old.urls[mode];
    if (obsolete && obsolete !== urls[mode]) window.setTimeout(() => URL.revokeObjectURL(obsolete), 1000);
  }
  state = { photos, urls, failed };
  listeners.forEach(fn => fn());
}
function openStore() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('rovedock.personal-themes', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

export async function loadWallpapers() {
  const token = generation;
  try {
    const db = await openStore();
    try {
      const photos: Photos = {};
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(storeName, 'readonly');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        for (const mode of modes) {
          const request = tx.objectStore(storeName).get(mode);
          request.onsuccess = () => {
            const v = request.result as Wallpaper | undefined;
            if (v?.file instanceof Blob && /^image\/(webp|jpeg|png)$/.test(v.file.type) &&
                v.hue >= 0 && v.hue < 360 && Number.isInteger(v.hue)) photos[mode] = v;
          };
        }
      });
      if (generation === token) publish(photos);
    } finally { db.close(); }
  } catch { if (token === generation) publish(state.photos, true); }
}

export async function storePhotos(changes: PhotoChanges) {
  if (!Object.keys(changes).length) return;
  const db = await openStore();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      for (const mode of modes) {
        const edit = changes[mode];
        if (edit === undefined) continue;
        if (edit) tx.objectStore(storeName).put(edit, mode);
        else tx.objectStore(storeName).delete(mode);
      }
    });
    generation++;
    const photos = { ...state.photos };
    for (const mode of modes) {
      const edit = changes[mode];
      if (edit === null) delete photos[mode];
      else if (edit) photos[mode] = edit;
    }
    publish(photos);
  } finally { db.close(); }
}

// Only the re-encoded raster is kept. No camera metadata, original path or file name.
export async function prepareWallpaper(file: File): Promise<Wallpaper> {
  if (!file.size || file.size > 30 * 1024 * 1024) throw Error('请选择 30 MB 以内的图片。');
  if (file.type && !/^image\/(jpeg|jpg|png|webp|avif|heic|heif)$/i.test(file.type))
    throw Error('请选用 JPG、PNG 或 WebP 等静态图片。');
  const img = new Image();
  img.src = URL.createObjectURL(file);
  try {
    await img.decode();
    if (!img.naturalWidth || !img.naturalHeight || img.naturalWidth * img.naturalHeight > 64000000) throw Error();
    const ratio = Math.min(1, 1920 / Math.max(img.naturalHeight, img.naturalWidth));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(ratio * img.naturalWidth));
    canvas.height = Math.max(1, Math.round(ratio * img.naturalHeight));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw Error();
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const data = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', 0.86));
    if (!data) throw Error();
    canvas.width = canvas.height = 40;
    ctx.drawImage(img, 0, 0, 40, 40);
    return { file: data, hue: extractHue(ctx.getImageData(0, 0, 40, 40).data) };
  } catch { throw Error('这张图片无法读取，请改用较小的 JPG、PNG 或 WebP。'); }
  finally { URL.revokeObjectURL(img.src); }
}
