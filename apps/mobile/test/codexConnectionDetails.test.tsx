import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CodexConnectionDetails } from '../src/components/CodexConnectionDetails';
import { connectionReport } from '../src/lib/connectionReport';
import type { CodexCompatibility } from '../src/types/protocol';

const legacy = { appServer: 'ready', desktopIpc: 'offline', desktopReadMode: 'standby', cliVersion: '1.2', desktopIpcIssue: 'missing' } as const;

describe('Codex connection details', () => {
  it('exports only allowlisted fields and values, even from a malformed reply', () => {
    const secret = 'private@example.test';
    const status = { ...legacy, token: secret, desktopVersion: '26.1201.1.0', cliVersion: '0.99.0-' + secret,
      desktopIpcIssue: secret, desktopReadMode: { secret }, streamVersion: 123456789,
      diagnostics: { sharedControl: 'available', sharedReconnect: 'legacy', loginPending: secret,
        launcher: { shortcut: true, path: secret, cli: secret, newerDesktop: true },
        nativeTools: { send: false, open: secret, list: [secret] }, archiveCheck: { state: secret } } };
    const data = connectionReport(status as unknown as CodexCompatibility, '2.18.0', secret);
    expect(JSON.parse(data)).toEqual({ format: 'RoveDock-Connection-1', host: '2.18.0', desktop: '26.1201.1.0',
      appServer: 'ready', desktopIpc: 'offline', sharedControl: 'available', sharedReconnect: 'legacy',
      cockpit: { shortcut: true, newerDesktop: true }, nativeTools: { send: false } });
    expect(data).not.toContain(secret);
  });

  it('keeps read, shared control, legacy reconnect and launch checks distinct', () => {
    const html = renderToStaticMarkup(<CodexConnectionDetails status={{ ...legacy, diagnostics: {
      sharedControl: 'available', loginPending: false, sharedReconnect: 'legacy',
      nativeTools: { send: false, create: false, open: true }, launcher: { shortcut: true, cli: false, newerDesktop: true },
    } }} />);
    for (const label of ['读取 · 打开', '共享已连接', '旧版启动器', '指定应用已配置', '桌面 CLI 待核实', '检测到新的 Codex']) expect(html).toContain(label);
    expect(html).not.toContain('导出脱敏诊断');
  });
  it('does not guess control or archive status for an older server', () => {
    const [main, advanced] = renderToStaticMarkup(<CodexConnectionDetails status={legacy} />).split('<details>');
    expect(main).toContain('跟随就绪');
    expect(main).not.toMatch(/推送|CLI|桌面对话控制|归档核对/);
    expect(advanced).toContain('CLI 1.2');
    expect(advanced).toContain('未检测到旧版推送接口');
  });

  it('separates verified control from pending login and archive retry', () => {
    const [main] = renderToStaticMarkup(<CodexConnectionDetails status={{ ...legacy, diagnostics: {
      sharedControl: 'available', loginPending: true, archiveCheck: { state: 'unavailable', at: Date.now() },
    } }} />).split('<details>');
    expect(main).toContain('共享已连接');
    expect(main).toContain('等待账号确认');
    expect(main).toContain('等待重试');
    expect(main).toContain('当前轮次');
  });
});
