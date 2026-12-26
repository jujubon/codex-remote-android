import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CodexConnectionDetails } from '../src/components/CodexConnectionDetails';

const legacy = { appServer: 'ready', desktopIpc: 'offline', desktopReadMode: 'standby', cliVersion: '1.2', desktopIpcIssue: 'missing' } as const;

describe('Codex connection details', () => {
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
