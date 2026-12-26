import type { AssistantPage } from '../components/AssistantSwitcher';
import { projectPathKey } from './hiddenProjects';

type CoverOwner = [string, AssistantPage, string];
const storeName = 'covers';
const maxEncodedLength = 64 * 1024;

export function projectCoverOwner(scope: string | undefined, assistant: AssistantPage, markScope?: string): CoverOwner | undefined {
  const account = assistant === 'copilot' ? markScope : '';
  if (!scope || (assistant === 'copilot' && !account)) return;
  return [scope, assistant, account || ''];
}

export function projectCoverId(assistant: AssistantPage, project: string) {
  return assistant === 'copilot' ? project : projectPathKey(project);
}

export function isCoverImage(value: unknown): value is string {
  return typeof value === 'string' && value.length <= maxEncodedLength && /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(value);
}

export async function prepareProjectCover(file: File): Promise<string> {
  if (!['image/jpeg', 'image/webp', 'image/png'].includes(file.type)) throw new Error('请选择 JPG、PNG 或 WebP 图片。');
  if (!file.size || file.size > 16 * 1024 * 1024) throw new Error('请选择 16 MB 以内的图片。');
  const source = await createImageBitmap(file);
  try {
    const side = Math.min(source.width, source.height);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 144;
    const ctx = canvas.getContext('2d');
    if (!ctx || !side) throw new Error('无法读取图片，请换一张。');
    ctx.fillStyle = '#f2f2fa';
    ctx.fillRect(0, 0, 144, 144);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, (source.width - side) / 2, (source.height - side) / 2, side, side, 0, 0, 144, 144);
    const encoded = canvas.toDataURL('image/jpeg', 0.84);
    if (!isCoverImage(encoded)) throw new Error('图片压缩失败，请换一张。');
    return encoded;
  } finally { source.close(); }
}

// Only locally re-encoded thumbnails enter this database. No filenames, original image or EXIF.
async function transaction(mode: IDBTransactionMode, run: (store: IDBObjectStore) => void) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('rovedock-project-covers', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      run(tx.objectStore(storeName));
    });
  } finally { db.close(); }
}

// Array keys sort after strings, so this range matches a whole prefix without string delimiters.
const prefix = (keys: string[]) => IDBKeyRange.bound(keys, [...keys, []]);

export async function readProjectCovers(owner: CoverOwner) {
  const covers = new Map<string, string>();
  await transaction('readonly', store => {
    const request = store.openCursor(prefix(owner));
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      const key = cursor.key;
      if (Array.isArray(key) && typeof key[3] === 'string' && isCoverImage(cursor.value)) covers.set(key[3], cursor.value);
      cursor.continue();
    };
  });
  return covers;
}

export async function saveProjectCover(owner: CoverOwner, id: string, thumbnail: string | null) {
  if (!id || (thumbnail !== null && !isCoverImage(thumbnail))) throw new Error('无效的项目封面。');
  await transaction('readwrite', store => {
    if (thumbnail === null) store.delete([...owner, id]);
    else store.put(thumbnail, [...owner, id]);
  });
}

export async function clearProjectCovers(scope?: string) {
  if (scope === '') return;
  await transaction('readwrite', store => {
    if (scope === undefined) store.clear();
    else store.delete(prefix([scope]));
  });
}
