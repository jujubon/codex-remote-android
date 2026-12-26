import type { AssistantPage } from '../components/AssistantSwitcher';
import { cacheScope } from './remoteCache';

export type MessageBookmark = {
  assistant: AssistantPage;
  threadId: string;
  messageId: string;
  savedAt: number;
};
type Source = Omit<MessageBookmark, 'savedAt'>;
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const prefix = 'codex-mobile.message-bookmarks.v1.';

export function copilotBookmarkScope(scope: string, login?: string): string {
  const normalized = login?.trim().toLowerCase();
  return normalized && scope ? scope + ':copilot:' + cacheScope('copilot', normalized) : '';
}

// Never serialize a message, a supplied object, or the optional display text.
function metadata({ assistant, threadId, messageId, savedAt }: MessageBookmark): MessageBookmark {
  return { assistant, threadId, messageId, savedAt };
}

function valid(item: unknown): item is MessageBookmark {
  const value = item as Partial<MessageBookmark> | null;
  return !!value && (value.assistant === 'codex' || value.assistant === 'antigravity' || value.assistant === 'copilot')
    && typeof value.threadId === 'string' && !!value.threadId && typeof value.messageId === 'string' && !!value.messageId
    && Number.isFinite(value.savedAt);
}

function read(scope: string, storage: Store): MessageBookmark[] {
  const parsed: unknown = JSON.parse(storage.getItem(prefix + scope) ?? '[]');
  return Array.isArray(parsed) ? parsed.filter(valid).map(metadata).sort((a, b) => b.savedAt - a.savedAt) : [];
}

export function readMessageBookmarks(scope: string, storage?: Store): MessageBookmark[] {
  if (!scope) return [];
  try { return read(scope, storage ?? localStorage); } catch { return []; }
}

export function setMessageBookmark(scope: string, source: Source, saved: boolean, storage: Store = localStorage) {
  const item = metadata({ ...source, savedAt: Date.now() });
  if (!scope || !valid(item)) throw new Error('找不到这条消息的定位信息。');
  const next = read(scope, storage).filter(row => row.assistant !== item.assistant
    || row.threadId !== item.threadId || row.messageId !== item.messageId);
  if (saved) next.unshift(item);
  if (next.length) storage.setItem(prefix + scope, JSON.stringify(next));
  else storage.removeItem(prefix + scope);
  return next;
}

export function clearMessageBookmarks(scope?: string, storage: Storage = localStorage) {
  if (scope === '') return;
  for (let index = storage.length - 1; index >= 0; index--) {
    const key = storage.key(index);
    if (key?.startsWith(prefix) && (!scope || key === prefix + scope || key.startsWith(prefix + scope + ':copilot:'))) {
      storage.removeItem(key);
    }
  }
}
