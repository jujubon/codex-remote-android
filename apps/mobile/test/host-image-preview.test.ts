import { afterEach, expect, it, vi } from 'vitest';
import { HostImagePreviews, imageAccessProblem } from '../src/lib/hostImagePreview';

const link = { serverUrl: 'https://preview.invalid', token: 'test' };
function setup() {
  const cache = new HostImagePreviews();
  const ticket = { id: 'preview', fileName: 'view.png', size: 3, mimeType: 'image/png', modifiedAt: 4 as number | undefined };
  let tickets = 0, transfers = 0;
  const fetch = vi.fn(async (url: string) => {
    if (url.endsWith('/ticket')) {
      tickets++;
      return Response.json(ticket);
    }
    transfers++;
    return new Response(new Uint8Array(ticket.size), { headers: {
      'Content-Type': ticket.mimeType, 'Content-Disposition': 'attachment; filename="view.png"',
    } });
  });
  vi.stubGlobal('fetch', fetch);
  const load = (path = '/view.png', retry = false) => cache.load(link, path, retry ? 'retry' : 'preview', cache.signal);
  return { cache, ticket, load, fetch, counts: () => [tickets, transfers] };
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it('checks access before reusing bytes, reloads replacements and retries, skips unversioned files', async () => {
  const { load, counts, ticket } = setup();
  const first = await load();
  expect((await load()).blob).toBe(first.blob);
  expect(counts()).toEqual([2, 1]);
  ticket.modifiedAt = 5;
  expect((await load()).blob).not.toBe(first.blob);
  await load(undefined, true);
  ticket.modifiedAt = undefined;
  await load();
  await load();
  expect(counts()).toEqual([6, 5]);
});

it('never returns cached bytes after revocation or a connection change', async () => {
  const { load, cache, fetch, counts } = setup();
  await load();
  fetch.mockResolvedValueOnce(Response.json({ error:'file is outside the allowed roots' }, { status: 403 }));
  await expect(load()).rejects.toThrow('outside the allowed roots');
  await load();
  const pending = load();
  cache.clear();
  await expect(pending).rejects.toMatchObject({ name:'AbortError' });
  await load();
  expect(counts()).toEqual([4, 3]);
});

it('bounds the cache by recency, time and total bytes', async () => {
  vi.useFakeTimers();
  const { load, ticket, counts } = setup();
  for (let i = 0; i < 9; i++) await load('/' + i);
  await load('/8');
  await load('/0');
  expect(counts()).toEqual([11, 10]);
  vi.advanceTimersByTime(61_000);
  await load('/0');
  expect(counts()).toEqual([12, 11]);
  ticket.size = 7 * 1024 * 1024;
  await load('/a');
  await load('/b');
  await load('/a');
  expect(counts()).toEqual([15, 14]);
});

it('distinguishes expired references, missing files, device restrictions and transport errors', () => {
  expect(imageAccessProblem(new Error('file is outside the allowed roots'))).toContain('共享');
  expect(imageAccessProblem(new Error('file does not exist'))).toContain('移除');
  expect(imageAccessProblem(new Error('这台设备没有执行此操作的权限。'))).toContain('权限');
  expect(imageAccessProblem(new Error('Failed to fetch'))).toBeUndefined();
});
