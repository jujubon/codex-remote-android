import { afterEach, describe, expect, it, vi } from 'vitest';
import { HistoryRequests } from '../src/lib/historyRequests';
import { checkUpload, cancelUpload, observeUpload, startUpload, untilCancelled, uploading } from '../src/lib/activeUploads';
import { uploadRemoteFile } from '../src/lib/fileTransfer';
import { composerDraftKey, forgetComposerDrafts, readComposerDraft, saveComposerDraft, temporaryDraft, textDraftKeys } from '../src/lib/composerDraft';
import { loadRemoteCache, saveRemoteCache } from '../src/lib/remoteCache';
import { openLocalDatabase, writeLocal } from '../src/lib/localDatabase';
import { threadScrollHost, threadWindow } from '../src/components/ThreadWindow';
import { projectOwners } from '../src/lib/hiddenProjects';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('delivery ownership', () => {
  it('expires only missing history pages and leaves retries and later chats alone', () => {
    vi.useFakeTimers();
    const pages = new HistoryRequests();
    const expired = vi.fn();
    pages.start('a', 'long', expired);
    pages.start('b', 'other', expired);
    expect(pages.hasThread('long')).toBe(true);
    vi.advanceTimersByTime(29000);
    expect(pages.delete('b')).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(expired).toHaveBeenCalledOnce();
    pages.start('c', 'long', expired);
    expect(pages.delete('a')).toBe(false);
    expect(pages.get('c')).toBe('long');
    pages.clear();
    vi.advanceTimersByTime(30000);
    expect(expired).toHaveBeenCalledOnce();
  });

  it('allows cancelling a reopened draft but never a submitted turn or another draft', async () => {
    const observer = vi.fn();
    const stop = observeUpload('a', observer);
    const first = startUpload('a', 2, vi.fn());
    const other = startUpload('b', 1, vi.fn());
    expect(uploading('a')?.count).toBe(2);
    const waiting = untilCancelled(new Promise<void>(() => {}), first.report.signal);
    cancelUpload('a');
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    expect(() => checkUpload(first.report.signal)).toThrow('未发送');
    first.finish();
    expect(observer).toHaveBeenCalledTimes(2);
    stop();
    expect(other.report.signal?.aborted).toBe(false);
    other.report({ stage: 'uploaded', index: 1, count: 1, reused: 0, name: '' });
    expect(uploading('b')).toBeUndefined();
    cancelUpload('b');
    expect(other.report.signal?.aborted).toBe(false);
    other.finish();
  });

  it('resets the stall deadline only when uploaded bytes increase', async () => {
    vi.useFakeTimers();
    const request = { open: vi.fn(), setRequestHeader: vi.fn(), send: vi.fn(), abort: vi.fn(),
      upload: {} as { onprogress(event: { loaded: number }): void } };
    vi.stubGlobal('XMLHttpRequest', class { constructor() { return request; } });
    const sent = uploadRemoteFile({ serverUrl: 'https://test.invalid', token: 'test', fileName: 'a.txt', file: new File(['data'], 'a.txt') });
    vi.advanceTimersByTime(59000);
    request.upload.onprogress({ loaded: 1 });
    vi.advanceTimersByTime(59000);
    request.upload.onprogress({ loaded: 1 });
    expect(request.abort).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    await expect(sent).rejects.toThrow('草稿已保留');
    expect(request.abort).toHaveBeenCalledOnce();
  });
});

describe('storage failures', () => {
  it('keeps edited and cleared drafts in this session until storage recovers, scoped per pairing', () => {
    const storage = { setItem: vi.fn(() => { throw new Error('full'); }), removeItem: vi.fn(() => { throw Error(); }), getItem: () => 'old' };
    vi.stubGlobal('localStorage', storage);
    const a = composerDraftKey('one', 'x'), b = composerDraftKey('two', 'x');
    expect(saveComposerDraft(a, 'new')).toBe(false);
    expect(saveComposerDraft(b, 'keep')).toBe(false);
    expect(temporaryDraft(a)).toBe(true);
    expect(textDraftKeys(composerDraftKey('one', ''))).toEqual(new Set([a]));
    expect(readComposerDraft(a)).toBe('new');
    saveComposerDraft(a, '');
    expect(readComposerDraft(a)).toBe('');
    expect(textDraftKeys(composerDraftKey('one', ''))).toEqual(new Set());
    vi.stubGlobal('localStorage', { removeItem: vi.fn(), setItem: vi.fn() });
    forgetComposerDrafts('one');
    expect(temporaryDraft(a)).toBe(false);
    expect(readComposerDraft(b)).toBe('keep');
    expect(saveComposerDraft(b, 'keep')).toBe(true);
    expect(temporaryDraft(b)).toBe(false);
  });

  it('restores the newer catalog even if IndexedDB returns an older valid snapshot', async () => {
    const base = { schema: 4, savedAt: 5, syncCursor: 3, threadIndexVersion: 1, threads: [], messagesByThread: {}, historyByThread: {} };
    const row = { result: base, onsuccess: () => {} };
    const db = { close: vi.fn(), transaction: () => ({ objectStore: () => ({ get: () => {
      queueMicrotask(() => row.onsuccess()); return row;
    } }) }) };
    const open = { result: db, onsuccess: () => {} };
    vi.stubGlobal('indexedDB', { open() { queueMicrotask(() => open.onsuccess()); return open; } });
    const desktopProjectMap = [{ id: 'a', name: 'A', rootPaths: ['C:/a', 'D:/b'] }];
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ ...base, savedAt: 10, desktopProjectMap }) });
    expect((await loadRemoteCache('host'))?.desktopProjectMap).toEqual(desktopProjectMap);
    expect(db.close).toHaveBeenCalledOnce();
    vi.stubGlobal('localStorage', { getItem: () => '{"broken"' });
    expect((await loadRemoteCache('host'))?.savedAt).toBe(5);
  });

  it('keeps good threads, drops corrupted messages, invalidates an incomplete cursor and retries the list', async () => {
    const t = { id: 'ok', title: 'one', updatedAt: 1, cwd: '', preview: '' };
    const message = { threadId: t.id, role: 'user', id: 'm', content: 'text', createdAt: 1 };
    const data = { schema: 4, savedAt: 2, selectedThreadId: 'bad', syncCursor: 42, syncVersion: 'prior',
      projectIndexFormat: 1, threadIndexVersion: 55, threads: [null, t, t, { ...t, id: 'bad', title: [] }],
      models: [{ model: 'x', supportedReasoningEfforts: {} }], historyByThread: { ok: null },
      messagesByThread: { ok: [false, message, { ...message, attachments: [{}] }], bad: {} } };
    vi.stubGlobal('indexedDB', undefined);
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(data) });
    expect(await loadRemoteCache('a')).toMatchObject({ threads: [t], messagesByThread: { ok: [message] },
      historyByThread: {}, selectedThreadId: null, models: [], syncCursor: 0, syncVersion: undefined, projectIndexFormat: undefined });
  });

  it('closes a late database handle and aborts a hung write', async () => {
    vi.useFakeTimers();
    const open = { result: { close: vi.fn() }, onsuccess: () => {} };
    vi.stubGlobal('indexedDB', { open: () => open });
    const db = openLocalDatabase('fixture', 'items');
    vi.advanceTimersByTime(3000);
    await expect(db).rejects.toThrow();
    open.onsuccess();
    expect(open.result.close).toHaveBeenCalledOnce();
    const tx = { abort: vi.fn(), objectStore: () => ({}) };
    const pending = writeLocal({ transaction: () => tx } as unknown as IDBDatabase, 'x', () => {});
    vi.advanceTimersByTime(12000);
    await expect(pending).rejects.toThrow('超时');
    expect(tx.abort).toHaveBeenCalledOnce();
  });

  it('falls back to local storage on database errors without breaking a later save', async () => {
    const saved = new Map<string,string>();
    vi.stubGlobal('indexedDB', { open: () => { throw Error('offline'); } });
    vi.stubGlobal('localStorage', { setItem: (key: string, v: string) => saved.set(key, v), getItem: (key: string) => saved.get(key) });
    const data = { schema: 4 as const, savedAt: 14, selectedThreadId: null, syncCursor: 1, threadIndexVersion: 2,
      threads: [], messagesByThread: {}, historyByThread: {} };
    await saveRemoteCache('host', data);
    await saveRemoteCache('host', { ...data, savedAt: 15 });
    expect((await loadRemoteCache('host'))?.savedAt).toBe(15);
  });
});

it('maps all uniquely owned roots to the same stable project, never ambiguously shared paths', () => {
  const roots = ['D:/main', 'E:/other'];
  const project = { id: 'one', name: 'Project', rootPaths: roots };
  for (const rootPaths of [roots, [...roots].reverse()]) {
    const identify = projectOwners([{ ...project, rootPaths }]);
    expect(identify('d:\\MAIN\\')).toBe('desktop:one');
    expect(identify('E:/other')).toBe('desktop:one');
    expect(identify('desktop:one')).toBe('desktop:one');
  }
  expect(projectOwners([project, { ...project, id: 'two' }])('E:/other')).toBe('E:/other');
});

it('binds a preloaded virtual list before its parent ref is attached and honors an explicit host', () => {
  const owner = {} as HTMLElement;
  const closest = vi.fn().mockReturnValue(owner);
  const list = { closest } as unknown as HTMLElement;
  expect(threadScrollHost({ current: null }, list)).toBe(owner);
  expect(closest).toHaveBeenCalledWith('.thread-list');
  const explicit = {} as HTMLElement;
  expect(threadScrollHost({ current: explicit }, list)).toBe(explicit);
  expect(closest).toHaveBeenCalledTimes(1);
});

it('measures a bounded set of variable-height rows at the start, middle and end', () => {
  const offsets = Array.from({ length: 651 }, (_, i) => 80*i + 25*Math.floor(i/3));
  for (const index of [0, 150, 456, 649]) {
    const { start, end } = threadWindow(offsets, offsets[index]!, 680);
    expect(start).toBeLessThanOrEqual(index);
    expect(end).toBeGreaterThan(index);
    expect(end).toBeLessThanOrEqual(650);
    expect(end - start).toBeLessThan(28);
  }
});
