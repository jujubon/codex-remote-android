import type { InboxFile } from './deviceTools';
import { draftIndexUpdates } from './composerDraft';

type Draft = { files: File[]; inbox?: InboxFile | InboxFile[] };
const drafts = new Map<string, Draft>();
const updates = new EventTarget();
let database: Promise<IDBDatabase> | undefined;

function openDatabase() {
  return database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('codex-mobile-attachment-drafts', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('drafts');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch(error => {
    database = undefined;
    throw error;
  });
}

export const emptyAttachmentDraft: Draft = { files: [] };

// A list badge needs keys only. Never load file contents into the thread list.
export async function attachmentDraftKeys(prefix: string) {
  const result = new Set<string>();
  if (!prefix) return result;
  try {
    const db = await openDatabase();
    const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const request = db.transaction('drafts').objectStore('drafts').getAllKeys(IDBKeyRange.bound(prefix, prefix + '\uffff'));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    for (const key of keys) if (typeof key === 'string') result.add(key);
  } catch { /* Private mode may only support in-memory files. */ }
  for (const [key, draft] of drafts) if (key.startsWith(prefix)) {
    if (draft.files.length || (Array.isArray(draft.inbox) ? draft.inbox.length : draft.inbox)) result.add(key);
    else result.delete(key);
  }
  return result;
}

export async function readAttachmentDraft(key: string): Promise<Draft> {
  if (drafts.has(key)) return drafts.get(key)!;
  const db = await openDatabase();
  const stored = await new Promise<Draft | undefined>((resolve, reject) => {
    const request = db.transaction('drafts').objectStore('drafts').get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  if (!drafts.has(key)) drafts.set(key, stored ?? emptyAttachmentDraft);
  return drafts.get(key)!;
}

export function onAttachmentDraftChange(key: string, update: (draft: Draft) => void) {
  const listener = () => update(drafts.get(key) ?? emptyAttachmentDraft);
  updates.addEventListener(key, listener);
  return () => updates.removeEventListener(key, listener);
}

export async function saveAttachmentDraft(key: string, draft: Draft) {
  drafts.set(key, draft);
  updates.dispatchEvent(new Event(key));
  draftIndexUpdates.dispatchEvent(new Event('change'));
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction('drafts', 'readwrite');
    const store = transaction.objectStore('drafts');
    if (draft.files.length || (Array.isArray(draft.inbox) ? draft.inbox.length : draft.inbox)) store.put(draft, key);
    else store.delete(key);
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
}

export async function forgetAttachmentDrafts(prefix?: string) {
  if (prefix === undefined) drafts.clear();
  else for (const key of drafts.keys()) if (key.startsWith(prefix)) drafts.delete(key);
  if (typeof indexedDB === 'undefined') return;
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction('drafts', 'readwrite');
    const store = transaction.objectStore('drafts');
    if (prefix === undefined) store.clear();
    else {
      const cursor = store.openKeyCursor(IDBKeyRange.bound(prefix, prefix + '\uffff'));
      cursor.onsuccess = () => {
        const entry = cursor.result;
        if (entry) {
          entry.delete();
          entry.continue();
        }
      };
    }
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
}
