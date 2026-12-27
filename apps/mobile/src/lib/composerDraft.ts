const DRAFT_PREFIX = 'codex-mobile.composer-draft.v1.';
// On storage failure keep even an empty edit, so a stale saved draft cannot reappear.
const unsaved = new Map<string, string>();
export const temporaryDraft = (key: string) => unsaved.has(key);
export function textDraftKeys(prefix: string) {
  const keys = new Set<string>();
  try { for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) keys.add(key); }
  catch { /* A blocked store can still have a live draft. */ }
  for (const [key, value] of unsaved) {
    if (key.startsWith(prefix)) { if (value) keys.add(key); else keys.delete(key); }
  }
  return keys;
}

const clearedDrafts = new EventTarget();
const sendingDrafts = new Set<string>();
const sendChanges = new EventTarget();
export const draftIndexUpdates = new EventTarget();

export function composerDraftSending(key: string): boolean {
  return sendingDrafts.has(key);
}

export function onComposerSendChange(key: string, update: () => void): () => void {
  sendChanges.addEventListener(key, update);
  return () => sendChanges.removeEventListener(key, update);
}

export function beginComposerSend(key: string): (() => void) | undefined {
  if (sendingDrafts.has(key)) return;
  sendingDrafts.add(key);
  sendChanges.dispatchEvent(new Event(key));
  return () => {
    sendingDrafts.delete(key);
    sendChanges.dispatchEvent(new Event(key));
  };
}

export function composerDraftKey(scope: string, threadId: string): string {
  return `${DRAFT_PREFIX}${scope}:${threadId}`;
}

export function readComposerDraft(key: string): string {
  try {
    if (unsaved.has(key)) return unsaved.get(key)!;
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

export function saveComposerDraft(key: string, text: string): boolean {
  try {
    if (text) localStorage.setItem(key, text);
    else localStorage.removeItem(key);
  } catch {
    unsaved.set(key, text);
    draftIndexUpdates.dispatchEvent(new Event('change'));
    return false;
  }
  unsaved.delete(key);
  draftIndexUpdates.dispatchEvent(new Event('change'));
  return true;
}

export function clearSentComposerDraft(key: string, sent: string): void {
  if (!sent || readComposerDraft(key) !== sent) return;
  saveComposerDraft(key, '');
  // A receipt may arrive after this chat has been opened in a new composer.
  clearedDrafts.dispatchEvent(new Event(key));
}

export function onComposerDraftSent(key: string, clear: () => void): () => void {
  clearedDrafts.addEventListener(key, clear);
  return () => clearedDrafts.removeEventListener(key, clear);
}

export function forgetComposerDrafts(scope?: string): void {
  const prefix = scope === undefined ? DRAFT_PREFIX : composerDraftKey(scope, '');
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(prefix)) localStorage.removeItem(key);
  }
  for (const key of unsaved.keys()) if (key.startsWith(prefix)) unsaved.delete(key);
  draftIndexUpdates.dispatchEvent(new Event('change'));
}
