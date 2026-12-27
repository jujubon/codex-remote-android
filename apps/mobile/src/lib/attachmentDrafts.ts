import { openLocalDatabase, readLocal, writeLocal } from './localDatabase';
import type { InboxFile } from './deviceTools';
import { draftIndexUpdates } from './composerDraft';

type Draft = { files: File[]; inbox?: InboxFile | InboxFile[] };
const drafts = new Map<string, Draft>();
const updates = new EventTarget();
let database: Promise<IDBDatabase> | undefined;

function openDatabase() {
  return database ??= openLocalDatabase('codex-mobile-attachment-drafts', 'drafts').then(db => {
    db.onversionchange = () => { database = undefined; db.close(); };
    db.onclose = () => { database = undefined; };
    return db;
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
    const keys = await readLocal(db.transaction('drafts').objectStore('drafts')
      .getAllKeys(IDBKeyRange.bound(prefix, prefix + '\uffff')));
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
  const stored = await readLocal<Draft | undefined>(db.transaction('drafts').objectStore('drafts').get(key));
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
  await writeLocal(db, 'drafts', store => {
    if (draft.files.length || (Array.isArray(draft.inbox) ? draft.inbox.length : draft.inbox)) store.put(draft, key);
    else store.delete(key);
  });
}

export async function forgetAttachmentDrafts(prefix?: string) {
  if (typeof indexedDB !== 'undefined') {
    const db = await openDatabase();
    await writeLocal(db, 'drafts', store => {
      if (prefix === undefined) store.clear();
      else if (prefix) store.delete(IDBKeyRange.bound(prefix, prefix + '\uffff'));
    });
  }
  for (const key of drafts.keys()) {
    if (prefix === undefined || (prefix && key.startsWith(prefix))) drafts.delete(key);
  }
  draftIndexUpdates.dispatchEvent(new Event('change'));
}
