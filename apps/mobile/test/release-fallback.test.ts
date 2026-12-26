import { afterEach, expect, it, vi } from 'vitest';
import { checkLatestRelease } from '../src/lib/updates';

afterEach(() => vi.unstubAllGlobals());
const manifest = { tag_name: 'v1.34.0', body: '<!-- codex-remote:min-host=1.34.0 -->', assets: [
  { name: 'Codex-Remote-1.34.0.apk', state: 'uploaded', size: 345, digest: 'sha256:' + 'a'.repeat(64) },
  { name: 'Codex-Remote-Windows-1.34.0.zip', state: 'uploaded' },
] };
it('uses the fixed release manifest on rate limit and constructs pinned download URLs', async () => {
  const get = vi.fn().mockResolvedValueOnce(Response.json({}, { status: 403 })).mockResolvedValueOnce(Response.json(manifest));
  vi.stubGlobal('fetch', get);
  const result = await checkLatestRelease();
  expect(get.mock.calls[1]?.[0]).toBe('https://github.com/jujubon/codex-remote-android/releases/latest/download/RoveDock-release.json');
  expect(result).toMatchObject({ version: '1.34.0', minimumHost: '1.34.0', androidSha256: 'a'.repeat(64), androidBytes: 345,
    android: 'https://github.com/jujubon/codex-remote-android/releases/download/v1.34.0/Codex-Remote-1.34.0.apk' });
});
it('rejects invalid tags and incomplete fallback packages', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ ...manifest, tag_name: 'v1/2/3' }))
    .mockResolvedValueOnce(Response.json({ ...manifest, assets: [] })));
  await expect(checkLatestRelease()).rejects.toThrow();
});
