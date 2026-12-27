import type { DesktopProject, ModelOption, RemoteMessage, RemoteThread } from '../types/protocol';
import { asyncQuestionDetail } from './asyncQuestions';
import { historyReference } from './historyDetail';
import { hasPartialProjects } from './threadProjects';
import { isAbsoluteHostPath } from './hostPath';

export interface CachedHistoryState {
  nextCursor: string | null;
  backwardsCursor: string | null;
  hasMore: boolean;
  loaded: boolean;
}

export interface RemoteCacheSnapshot {
  schema: 4;
  savedAt: number;
  serverId?: string;
  syncVersion?: string;
  syncCursor: number;
  threadIndexVersion: number;
  projectIndexFormat?: 1;
  desktopProjectMap?: DesktopProject[];
  selectedThreadId: string | null;
  threads: RemoteThread[];
  models?: ModelOption[];
  messagesByThread: Record<string, RemoteMessage[]>;
  historyByThread: Record<string, CachedHistoryState>;
}

const DB_NAME = 'codex-mobile-remote-cache';
const STORE_NAME = 'snapshots';
const FALLBACK_PREFIX = 'codex-mobile.remote-cache.v4.';
const FALLBACK_ROOT_PREFIX = 'codex-mobile.remote-cache.';
const MAX_THREADS_WITH_MESSAGES = 24;
const MAX_MESSAGES_PER_THREAD = 500;

export function cacheScope(serverUrl: string, token: string): string {
  const input = `${serverUrl.trim().replace(/\/+$/, '').toLowerCase()}\n${token}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

export function messagesForThread(threadId: string, messages: RemoteMessage[]): RemoteMessage[] {
  return messages.filter((message) => message.threadId === threadId);
}

export function sanitizeMessagesByThread(messagesByThread: Record<string, RemoteMessage[]>): Record<string, RemoteMessage[]> {
  return Object.fromEntries(
    Object.entries(messagesByThread).map(([threadId, messages]) => [threadId, messagesForThread(threadId, messages)]),
  );
}

// A catalog is a complete replacement. A missing or malformed one cannot
// erase the last good mapping, whereas [] means the desktop cleared it.
export function nextDesktopProjectMap(previous: DesktopProject[] | undefined, value: unknown): DesktopProject[] | undefined {
  if (!Array.isArray(value)) return previous;
  const ids = new Set<string>();
  const projects: DesktopProject[] = [];
  for (const row of value) {
    if (!row || typeof row.id !== 'string' || !row.id.trim() || ids.has(row.id)
        || typeof row.name !== 'string' || !row.name.trim() || !Array.isArray(row.rootPaths)
        || !row.rootPaths.every((path: unknown) => typeof path === 'string' && isAbsoluteHostPath(path))) return previous;
    ids.add(row.id);
    projects.push({ id: row.id, name: row.name, rootPaths: [...row.rootPaths] });
  }
  if (previous && previous.length === projects.length && previous.every((old, i) => {
    const next = projects[i]!;
    return old.id === next.id && old.name === next.name && old.rootPaths.length === next.rootPaths.length
      && old.rootPaths.every((root, j) => root === next.rootPaths[j]);
  })) return previous;
  return projects;
}

// Older clients saved the host's latest version but discarded project IDs.
// Keep history and replay cursors, and request a full list before trusting deltas.
export function resumeThreadIndex(snapshot: RemoteCacheSnapshot): number | undefined {
  if (snapshot.projectIndexFormat !== 1 || hasPartialProjects(snapshot.threads, snapshot.desktopProjectMap)) return undefined;
  return snapshot.threadIndexVersion;
}

export function sanitizeRemoteCache(snapshot: RemoteCacheSnapshot): RemoteCacheSnapshot {
  return { ...snapshot, desktopProjectMap: nextDesktopProjectMap(undefined, snapshot.desktopProjectMap),
    messagesByThread: sanitizeMessagesByThread(snapshot.messagesByThread) };
}

export function compactCache(snapshot: RemoteCacheSnapshot): RemoteCacheSnapshot {
  const sanitized = sanitizeRemoteCache(snapshot);
  const newestThreadIds = sanitized.threads
    .slice()
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_THREADS_WITH_MESSAGES)
    .map((thread) => thread.id);
  if (sanitized.selectedThreadId && !newestThreadIds.includes(sanitized.selectedThreadId)) {
    newestThreadIds.unshift(sanitized.selectedThreadId);
  }
  const allowed = new Set(newestThreadIds);
  const messagesByThread: Record<string, RemoteMessage[]> = {};
  for (const [threadId, messages] of Object.entries(sanitized.messagesByThread)) {
    if (!allowed.has(threadId)) continue;
    const durable = messages
      .filter(message => message.deliveryState !== 'uploading')
      // Reasoning shown in TransientActivity is turn-scoped live state. Persisting a
      // streaming summary lets a long-running task revive hours-old activity after an
      // app restart before the fresh snapshot arrives.
      .filter((message) => !(message.status === 'streaming' && message.itemType?.toLowerCase().includes('reasoning')));
    let start = Math.max(0, durable.length - MAX_MESSAGES_PER_THREAD);
    // Trim older turns together. Retain the latest turn intact even when its execution log exceeds the cache budget.
    if (start > 0) {
      const boundary = durable[start]?.turnId;
      if (boundary && durable[start - 1]?.turnId === boundary) {
        const next = durable.findIndex((message, index) => index >= start && message.turnId && message.turnId !== boundary);
        start = next < 0 ? durable.findIndex(message => message.turnId === boundary) : next;
      }
    }
    messagesByThread[threadId] = durable.slice(start)
      .map(({ detail, ...message }) => {
        if (message.deliveryState === 'sending') message.deliveryState = 'unconfirmed';
        const question = asyncQuestionDetail({ ...message, detail });
        if (question) return { ...message, detail: question };
        const roveDetail = historyReference(detail);
        if (roveDetail) return { ...message, detail: { roveDetail } };
        if (message.role === 'user' && message.id.startsWith('local_') && detail && typeof detail === 'object'
          && 'clientUserMessageId' in detail && typeof detail.clientUserMessageId === 'string') {
          return { ...message, detail: { clientUserMessageId: detail.clientUserMessageId } };
        }
        return message;
      });
  }
  const historyByThread = Object.fromEntries(
    Object.entries(sanitized.historyByThread).filter(([threadId]) => allowed.has(threadId)),
  );
  const threads = sanitized.threads.map(({ sharedTurnId: _transient, ...thread }) => thread);
  return { ...sanitized, threads, messagesByThread, historyByThread };
}

export async function loadRemoteCache(scope: string): Promise<RemoteCacheSnapshot | null> {
  try {
    const database = await openDatabase();
    if (database) {
      const value = await new Promise<unknown>((resolve, reject) => {
        const request = database.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(scope);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      return validSnapshot(value) ? sanitizeRemoteCache(value) : null;
    }
  } catch {
    // Fall back to localStorage below.
  }
  try {
    const raw = globalThis.localStorage?.getItem(`${FALLBACK_PREFIX}${scope}`);
    const value: unknown = raw ? JSON.parse(raw) : null;
    return validSnapshot(value) ? sanitizeRemoteCache(value) : null;
  } catch {
    return null;
  }
}

export async function clearRemoteCache(scope?: string): Promise<void> {
  const failures: string[] = [];
  try {
    const database = await openDatabase();
    if (database) {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(STORE_NAME, 'readwrite');
        const store = transaction.objectStore(STORE_NAME);
        if (scope) store.delete(scope);
        else store.clear();
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
      });
    }
  } catch (error) {
    failures.push(error instanceof Error ? error.message : 'IndexedDB cache cleanup failed');
  }
  try {
    const storage = globalThis.localStorage;
    if (storage) {
      const keys: string[] = [];
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (!key?.startsWith(FALLBACK_ROOT_PREFIX)) continue;
        if (!scope || key.endsWith(`.${scope}`)) keys.push(key);
      }
      keys.forEach((key) => storage.removeItem(key));
    }
  } catch (error) {
    failures.push(error instanceof Error ? error.message : 'localStorage cache cleanup failed');
  }
  if (failures.length > 0) {
    throw new Error(`无法完全清除本地缓存：${failures.join('；')}`);
  }
}

export async function saveRemoteCache(scope: string, snapshot: RemoteCacheSnapshot): Promise<void> {
  const compacted = compactCache(snapshot);
  try {
    const database = await openDatabase();
    if (database) {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(STORE_NAME, 'readwrite');
        transaction.objectStore(STORE_NAME).put(compacted, scope);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
      });
      return;
    }
  } catch {
    // Fall back to localStorage below.
  }
  try {
    globalThis.localStorage?.setItem(`${FALLBACK_PREFIX}${scope}`, JSON.stringify(compacted));
  } catch {
    // A cache failure must never block the live connection.
  }
}

function openDatabase(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) database.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function validSnapshot(value: unknown): value is RemoteCacheSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const snapshot = value as Partial<RemoteCacheSnapshot>;
  return snapshot.schema === 4
    && typeof snapshot.savedAt === 'number'
    && typeof snapshot.syncCursor === 'number'
    && typeof snapshot.threadIndexVersion === 'number'
    && Array.isArray(snapshot.threads)
    && Boolean(snapshot.messagesByThread && typeof snapshot.messagesByThread === 'object')
    && Boolean(snapshot.historyByThread && typeof snapshot.historyByThread === 'object');
}
