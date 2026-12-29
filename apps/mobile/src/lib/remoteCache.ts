import { openLocalDatabase, readLocal, writeLocal } from './localDatabase';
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
  const threads = sanitized.threads.map(({ sharedTurnId: _transient, sharedDetached: _detached, ...thread }) => thread);
  return { ...sanitized, threads, messagesByThread, historyByThread };
}

// Repair individual records and force a snapshot after a partial restore.
// The desktop remains authoritative. A bad local row must never block pairing.
function restoreSnapshot(value: unknown): RemoteCacheSnapshot | null {
  if (!validSnapshot(value)) return null;
  const seen = new Set<string>();
  const threads = value.threads.filter(t => {
    if (!t || typeof t.id !== 'string' || !t.id || seen.has(t.id) ||
        ![t.title, t.preview, t.cwd].every(s => typeof s === 'string') || !Number.isFinite(t.updatedAt) ||
        ![t.projectLabel, t.projectId, t.projectRoot, t.agentNickname, t.agentRole, t.parentThreadId, t.modelProvider, t.model, t.effort, t.assistant, t.state].every(s => s == null || typeof s === 'string')) return false;
    seen.add(t.id);
    return true;
  });
  let incomplete = threads.length !== value.threads.length;
  const messagesByThread: RemoteCacheSnapshot['messagesByThread'] = Object.create(null);
  for (const [id, items] of Object.entries(value.messagesByThread)) {
    if (!Array.isArray(items)) { incomplete = true; continue; }
    const valid = items.filter(m => m && typeof m.id === 'string' && id === m.threadId &&
      typeof m.content === 'string' && ['assistant','system','tool','user'].includes(m.role) && Number.isFinite(m.createdAt)
      && [m.itemType, m.toolName, m.turnId].every(v => v == null || typeof v === 'string')
      && (m.asyncAnswerIds == null || (Array.isArray(m.asyncAnswerIds) && m.asyncAnswerIds.every((a: unknown) => typeof a === 'string')))
      && (m.attachments == null || (Array.isArray(m.attachments) && m.attachments.every(a =>
        a && typeof a.path === 'string' && typeof a.name === 'string' && (a.mimeType == null || typeof a.mimeType === 'string')))));
    if (valid.length !== items.length) incomplete = true;
    messagesByThread[id] = valid;
  }
  const historyByThread = Object.fromEntries(Object.entries(value.historyByThread).filter(([, row]) =>
    row && typeof row.hasMore === 'boolean' && (row.nextCursor == null || typeof row.nextCursor === 'string')));
  const desktopProjectMap = nextDesktopProjectMap(undefined, value.desktopProjectMap);
  incomplete ||= (value.desktopProjectMap !== undefined && !desktopProjectMap)
    || Object.keys(historyByThread).length !== Object.keys(value.historyByThread).length;
  return { ...value, threads, messagesByThread, historyByThread, desktopProjectMap,
    models: Array.isArray(value.models) ? value.models.filter(m => m &&
      [m.model, m.id, m.description, m.displayName].every(s => typeof s === 'string') &&
      Array.isArray(m.supportedReasoningEfforts) && m.supportedReasoningEfforts.every(e => typeof e?.reasoningEffort === 'string')) : undefined,
    selectedThreadId: value.selectedThreadId && seen.has(value.selectedThreadId) ? value.selectedThreadId : null,
    projectIndexFormat: incomplete ? undefined : value.projectIndexFormat,
    syncVersion: incomplete ? undefined : value.syncVersion, syncCursor: incomplete ? 0 : value.syncCursor };
}

export async function loadRemoteCache(scope: string): Promise<RemoteCacheSnapshot | null> {
  let primary: RemoteCacheSnapshot | null = null;
  try {
    const db = await openDatabase();
    if (db) try {
      const row = await readLocal(db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(scope));
      primary = restoreSnapshot(row);
    } finally { db.close?.(); }
  } catch { /* The fallback can be the only readable copy. */ }
  try {
    const raw = globalThis.localStorage?.getItem(FALLBACK_PREFIX + scope);
    if (raw) {
      const fallback = restoreSnapshot(JSON.parse(raw));
      if (fallback && (!primary || fallback.savedAt >= primary.savedAt)) return fallback;
    }
  } catch { /* Unavailable storage or invalid fallback. */ }
  return primary;
}

export async function clearRemoteCache(scope?: string): Promise<void> {
  const failures: string[] = [];
  try {
    const database = await openDatabase();
    if (database) try {
      await writeLocal(database, STORE_NAME, store => scope ? store.delete(scope) : store.clear());
    } finally { database.close?.(); }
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
    if (database) try {
      await writeLocal(database, STORE_NAME, store => store.put(compacted, scope));
      try { globalThis.localStorage?.removeItem(FALLBACK_PREFIX + scope); } catch { /* Newest wins. */ }
      return;
    } finally { database.close?.(); }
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
  return typeof indexedDB === 'undefined' ? Promise.resolve(null) : openLocalDatabase(DB_NAME, STORE_NAME);
}

function validSnapshot(value: unknown): value is RemoteCacheSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const snapshot = value as Partial<RemoteCacheSnapshot>;
  return snapshot.schema === 4
    && Number.isFinite(snapshot.savedAt)
    && Number.isSafeInteger(snapshot.syncCursor)
    && Number.isSafeInteger(snapshot.threadIndexVersion)
    && Array.isArray(snapshot.threads)
    && Boolean(snapshot.messagesByThread && typeof snapshot.messagesByThread === 'object')
    && Boolean(snapshot.historyByThread && typeof snapshot.historyByThread === 'object');
}
