import { composerDraftKey } from './composerDraft';

export function copilotDraftKey(scope: string, login: string, conversationId: string, project: string) {
  // Keep existing and unassigned drafts on their original keys.
  const key = conversationId === 'new' && project ? 'new:project:' + encodeURIComponent(project) : conversationId;
  return composerDraftKey(scope, 'copilot:' + login + ':' + key);
}

type Page = { id: string; beforeTurnId?: string | null; turns: { id: string }[] };

// Keep already loaded history when progress, a reconnect or the next send
// refreshes the last page. Never join disjoint pages across a missed gap.
export function mergeLatestPage<T extends Page>(current: T | undefined, page: T): T {
  if (!current || current.id !== page.id || !page.beforeTurnId) return page;
  const start = current.turns.findIndex(turn => turn.id === page.turns[0]?.id);
  if (start <= 0) return page;
  return { ...page, beforeTurnId: current.beforeTurnId, turns: [...current.turns.slice(0, start), ...page.turns] };
}

export function prependPage<T extends Page>(current: T, before: string, earlier: T): T {
  if (current.id !== earlier.id || current.beforeTurnId !== before || earlier.beforeTurnId === before) return current;
  return { ...current, beforeTurnId: earlier.beforeTurnId, turns: [...earlier.turns, ...current.turns] };
}

type Pending = { id: string; fingerprint: string };
const temporary = new Map<string, Pending>();

function pending(key: string): Pending | undefined {
  if (temporary.has(key)) return temporary.get(key);
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (typeof value?.id === 'string' && typeof value.fingerprint === 'string') return value;
  } catch { /* Private browser previews can disable storage. */ }
}

// Save only the nonce and a content digest under the existing draft scope.
// Re-selecting a file with the same name but different bytes is a new send.
export async function copilotSubmission(draftKey: string, text: string, attachments?: { name: string; data: string }[]) {
  const key = draftKey + ':pending-id';
  const input = new TextEncoder().encode(JSON.stringify([text.trim(), attachments]));
  const hash = await crypto.subtle.digest('SHA-256', input);
  const fingerprint = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  const previous = pending(key);
  const retry = previous?.fingerprint === fingerprint;
  const id = retry ? previous.id : crypto.randomUUID();
  if (!retry) {
    const value = { id, fingerprint };
    try {
      localStorage.setItem(key, JSON.stringify(value));
      temporary.delete(key);
    } catch { temporary.set(key, value); }
  }
  function acknowledge() {
    if (pending(key)?.id !== id) return;
    temporary.delete(key);
    try { localStorage.removeItem(key); } catch { /* In-memory receipt only. */ }
  }
  return { id, retry, acknowledge };
}
