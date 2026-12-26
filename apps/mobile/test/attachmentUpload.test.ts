import { describe, expect, it, vi } from 'vitest';
import { AttachmentUploads, type AttachmentProgress } from '../src/lib/attachmentUpload';

const file = (name = 'same.txt') => ({ name, size: 16, lastModified: 123 }) as File;
const result = (uploadId: string, ttl = 90_000) => ({
  uploadId, fileName: 'item', mimeType: 'text/plain', size: 16, path: '', createdAt: Date.now(), expiresAt: Date.now() + ttl,
});

describe('partial attachment drafts', () => {
  it('retries only missing uploads, preserves order and discards all tickets at dispatch even without a receipt', async () => {
    const cache = new AttachmentUploads();
    const files = [file('one'), file('two'), file('three')];
    const events: AttachmentProgress[] = [];
    let failed = false;
    const uploadFile = vi.fn(async (item: File, progress: (sent: number, total: number) => void) => {
      progress(8, 16);
      if (!failed && item === files[1]) {
        failed = true;
        throw new Error('offline');
      }
      return result(item.name);
    });
    const registerInbox = vi.fn(async () => result('inbox'));
    const options = {
      scope: 'a', files, inboxId: 'x', registerInbox, uploadFile,
      onProgress: (event: AttachmentProgress) => events.push(event),
    };
    await expect(cache.prepare(options)).rejects.toThrow('offline');
    expect(events.at(-1)).toMatchObject({ stage: 'failed', index: 3, count: 4, name: 'two' });
    expect(events).toContainEqual(expect.objectContaining({ index: 2, percent: 50 }));
    const retry = await cache.prepare(options);
    expect(retry.uploads.map(item => item.uploadId)).toEqual(['inbox', 'one', 'two', 'three']);
    expect(uploadFile.mock.calls.map(([item]) => item.name)).toEqual(['one', 'two', 'two', 'three']);
    expect(registerInbox).toHaveBeenCalledTimes(1);
    expect(events.at(-1)).toMatchObject({ stage: 'uploaded', reused: 2 });
    retry.dispatched();
    await cache.prepare(options);
    expect(uploadFile).toHaveBeenCalledTimes(7);
    expect(registerInbox).toHaveBeenCalledTimes(2);
  });

  it('rejects lookalikes, other threads or server generations and expiring tickets', async () => {
    const cache = new AttachmentUploads();
    const original = file();
    const uploadFile = vi.fn(async () => result('fresh'));
    const options = { scope: 'thread:a', files: [original], registerInbox: async () => result('inbox'), uploadFile };
    await cache.prepare(options);
    await cache.prepare({ ...options, files: [file()] });
    await cache.prepare({ ...options, scope: 'thread:b' });
    uploadFile.mockResolvedValueOnce(result('old', 5));
    await cache.prepare(options);
    const retry = await cache.prepare(options);
    expect(uploadFile).toHaveBeenCalledTimes(5);
    expect(retry.uploads[0].uploadId).toBe('fresh');
  });

  it('keeps draft file identity when a failed attachment is removed or replaced', async () => {
    const cache = new AttachmentUploads();
    const preserved = file();
    const bad = file();
    const uploadFile = vi.fn(async (item: File) => {
      if (item === bad) throw new Error('rejected');
      return result(item === preserved ? 'saved' : 'new');
    });
    const options = { scope: 'same', files: [preserved, bad], registerInbox: async () => result('inbox'), uploadFile };
    await expect(cache.prepare(options)).rejects.toThrow();
    const retry = await cache.prepare({ ...options, files: [file(), preserved] });
    expect(retry.uploads.map(item => item.uploadId)).toEqual(['new', 'saved']);
    expect(uploadFile).toHaveBeenCalledTimes(3);
  });
});
