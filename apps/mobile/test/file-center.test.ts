import { expect, it, vi } from 'vitest';
import { AttachmentUploads } from '../src/lib/attachmentUpload';
import { attachmentLimit, directoryKey, findInbox, inboxDirectory, inboxItems, mergeInbox, readFolders,
  runTransfers, saveFolders, startTransfers } from '../src/lib/fileCenter';
import { downloadInboxFile } from '../src/lib/inboxDownload';
import type { InboxFile } from '../src/lib/deviceTools';

const first: InboxFile = { id: '1', fileName: 'Photo.JPG', path: 'D:/PhoneDrop/Photo.JPG', source: 'share', receivedAt: 2, size: 60 };
const second: InboxFile = { ...first, id: '2', source: 'chat', fileName: 'Draft.md', path: 'D:/Docs/' + 'a'.repeat(32) + '/Draft.md' };

it('finds by name, extension, folder or origin and scopes directory preferences without saving raw paths', () => {
  const files = [first, second];
  const favorite = directoryKey('D:/Docs');
  expect(inboxDirectory(second)).toBe('D:/Docs');
  expect(findInbox(files, 'dRaFt .MD', 'chat', 'favorites', [favorite])).toEqual([second]);
  expect(findInbox(files, 'D:\\phone', 'image', '', [])).toEqual([first]);
  expect(findInbox(files, '', 'share', favorite, [favorite])).toEqual([]);
  const data = new Map<string, string>();
  const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) };
  saveFolders('one', [favorite], storage);
  expect(readFolders('one', storage)).toEqual([favorite]);
  expect(readFolders('two', storage)).toEqual([]);
  expect([...data.values()].join('')).not.toContain('Docs');
});

it('upgrades a legacy single inbox draft, appends without duplication, and respects CLI limits', () => {
  expect(mergeInbox(inboxItems(first), [second, first])).toEqual([first, second]);
  expect(attachmentLimit(Array(11).fill(first), true)).toContain('10');
  expect(attachmentLimit([{ size: 12 * 1024 * 1024 + 1 }], true)).toContain('12 MB');
  expect(attachmentLimit([first, second], true)).toBe('');
});

it('registers multiple inbox ids in order and retries only missing registrations', async () => {
  const cache = new AttachmentUploads();
  let failed = false;
  const registerInbox = vi.fn(async (id: string) => {
    if (id === '2' && !failed) { failed = true; throw new Error('offline'); }
    return { uploadId: id, fileName: id, path: '', createdAt: Date.now(), expiresAt: Date.now() + 90_000, mimeType: '', size: 6 };
  });
  const args = { files: [], inboxId: ['1', '2', '1'], scope: 'a', registerInbox, uploadFile: vi.fn() };
  await expect(cache.prepare(args)).rejects.toThrow('offline');
  const recovered = await cache.prepare(args);
  expect(recovered.uploads.map(row => row.uploadId)).toEqual(['1', '2']);
  expect(registerInbox.mock.calls.flat()).toEqual(['1', '2', '2']);
  recovered.dispatched();
  await cache.prepare(args);
  expect(registerInbox.mock.calls.flat()).toEqual(['1', '2', '2', '1', '2']);
});

it('stops between files and retries only unconfirmed uploads with the original request id', async () => {
  const batch = startTransfers([first, second, first]);
  let stop = false;
  const send = vi.fn(async (file: InboxFile, _requestId: string) => {
    if (file === second) { stop = true; throw new Error('offline'); }
    return file.fileName;
  });
  const partial = await runTransfers(batch, send, vi.fn(), () => stop);
  expect(partial.map(row => row.state)).toEqual(['saved', 'failed', 'ready']);
  const retry = vi.fn(async (file: InboxFile, _requestId: string) => file.fileName);
  const result = await runTransfers(partial, retry, vi.fn(), () => false);
  expect(retry.mock.calls.map(row => row[1])).toEqual([batch[1].requestId, batch[2].requestId]);
  expect(result.every(item => item.state === 'saved')).toBe(true);
});

it('never falls back to a path on an expired inbox receipt', async () => {
  const request = vi.fn(async (_url: string, _opts: RequestInit) => new Response(JSON.stringify({ error: 'changed' }), { status: 409 }));
  vi.stubGlobal('fetch', request);
  try {
    await expect(downloadInboxFile({ serverUrl: 'https://mock.invalid', pairingToken: 'mock' }, first)).rejects.toThrow('changed');
    expect(request).toHaveBeenCalledTimes(1);
    expect(new URL(request.mock.calls[0][0]).pathname).toBe('/api/device/inbox/ticket');
    expect(JSON.parse(String(request.mock.calls[0][1].body))).toEqual({ id: first.id });
  } finally { vi.unstubAllGlobals(); }
});
