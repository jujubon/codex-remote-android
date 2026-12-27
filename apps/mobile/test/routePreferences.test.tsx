import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { EmqxDiagnostics } from '../src/components/EmqxDiagnostics';
import { loadRemoteConfig } from '../src/lib/configStore';
import { modes, type Mode } from '../src/lib/routePolicy';

const { read, write, secure } = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn(), secure: vi.fn() }));
vi.mock('@capacitor/preferences', () => ({ Preferences: { get: read, set: write } }));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => true }, registerPlugin: () => ({ get: secure }) }));

beforeEach(async () => {
  const token = 'test-token';
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  const binding = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
  secure.mockImplementation(async ({ key }) => ({ value: key === 'codex.remote.pairing-token' ? token
    : JSON.stringify({ binding, host: 'mock.emqxsl.cn' }) }));
  write.mockReset();
});

it('migrates a saved relay-only preference without changing pairing, normal modes or backup', async () => {
  for (const mode of ['mqtt', 'normal', 'save', 'fast', 'smart']) {
    const prefs = new Map([['codex.remote.server-url', 'https://main.example'], ['codex.remote.backup-url', 'https://backup.example'],
      ['codex.remote.routing', mode], ['codex.remote.emqx-revision','1']]);
    read.mockImplementation(async ({key}) => ({ value: prefs.get(key) ?? null }));
    write.mockClear();
    expect(await loadRemoteConfig()).toMatchObject({ routeMode: mode === 'mqtt' ? 'smart' : mode,
      serverUrl: 'https://main.example', backupUrl: 'https://backup.example', emqxHost: 'mock.emqxsl.cn' });
    if (mode === 'mqtt') {
      expect(write).toHaveBeenCalledExactlyOnceWith({ key: 'codex.remote.routing', value: 'smart' });
      write.mockRejectedValueOnce(new Error('storage unavailable'));
      expect((await loadRemoteConfig())?.routeMode).toBe('smart');
    } else expect(write).not.toHaveBeenCalled();
  }
});

it('keeps the current line and usage warning visible, with detailed tests collapsed', () => {
  const now = new Date();
  const month = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
  const render = (mode: Mode) => renderToStaticMarkup(<EmqxDiagnostics mode={mode} backup connected
    stats={{ active: 'local', rtt:{ local:24 }, traffic:{ month, day:1, bytes:950000000, today:10 } }}
    onMode={async () => {}} onOptimize={() => {}} />);
  const [main, diagnostics] = render('smart').split('</summary>');
  expect(Object.keys(modes)).toEqual(['smart','fast','save','normal']);
  expect(main).toContain('<details class="route-diagnostics">');
  expect(main).toContain('局域网直连 · 24 ms');
  expect(main).toContain('应急保留');
  expect(main).not.toMatch(/独立测速|备用入口|仅 EMQX/);
  expect(diagnostics).toContain('独立测速');
  expect(diagnostics).toContain('备用入口');
  expect(render('normal')).not.toContain('独立测速');
});
