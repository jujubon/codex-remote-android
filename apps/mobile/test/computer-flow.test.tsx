import { renderToStaticMarkup } from 'react-dom/server';
import { Capacitor } from '@capacitor/core';
import { expect, test, vi } from 'vitest';
import { filterClashNodes } from '../src/components/ClashControlsPanel';
import { ComputerScreen } from '../src/components/ComputerScreen';
import { NotificationSettingsSheet } from '../src/components/NotificationSettingsSheet';
import { pairingRetryDelay } from '../src/components/DevicePairingDialog';
import { BatchProgress } from '../src/components/FileBatch';
import { ConnectionStatus } from '../src/components/ConnectionStatus';
import { REVOKED_CONNECTION } from '../src/lib/RemoteSocket';
import { inboxClearBody } from '../src/lib/inboxListing';

test('a phone never sends an unscoped clear to a legacy host or accepts incomplete counts', () => {
  const snapshot = 'a'.repeat(64);
  const files = [{ id: '1', path: 'test', size: 42, receivedAt: 5, fileName: 'test', source: 'share' as const }];
  expect(inboxClearBody({ files, snapshot, total: 73 })).toEqual({ confirm: 'snapshot', snapshot });
  expect(inboxClearBody({ files })).toBeUndefined();
  expect(inboxClearBody({ files, snapshot })).toBeUndefined();
  expect(inboxClearBody({ files, snapshot, total: 0 })).toBeUndefined();
  expect(inboxClearBody({ files, snapshot: 'bad', total: 1 })).toBeUndefined();
});

test('node search and latency ordering preserve unmeasured nodes and never mutate the original order', () => {
  const nodes = ['HK-1', 'HK-2', 'Tokyo', 'hk3', 'HK4'];
  const delays = new Map([['HK-1', null], ['hk3', 72], ['HK-2', 120]]);
  expect(filterClashNodes(nodes, ' HK ', delays, true)).toEqual(['hk3', 'HK-2', 'HK-1', 'HK4']);
  expect(filterClashNodes(nodes, '', delays, false)).toEqual(['HK-1', 'HK-2', 'Tokyo', 'hk3', 'HK4']);
  expect(filterClashNodes(nodes, 'x', delays, true)).toEqual([]);
});

test('only a bounded number of status retries are scheduled', () => {
  expect([1, 2, 3, 4, 5].map(pairingRetryDelay)).toEqual([1500, 3000, 6000, null, null]);
});

test('offline recovery and connection details remain separate actions', () => {
  const view = (detail: string) => renderToStaticMarkup(<ConnectionStatus phase="offline" detail={detail}
    onReconnect={vi.fn()} onDetails={vi.fn()} compact showReconnect />);
  const offline = view('离线');
  expect(offline).toContain('aria-label="重新连接"');
  expect(offline).toContain('aria-label="连接详情"');
  expect(offline.match(/<button\b/g)).toHaveLength(2);
  const revoked = view(REVOKED_CONNECTION);
  expect(revoked).not.toContain('重新连接');
  expect(revoked).toContain('查看连接详情');
  expect(revoked.match(/<button\b/g)).toHaveLength(1);
  const readOnly = renderToStaticMarkup(<ConnectionStatus phase="connected" onReconnect={vi.fn()} compact />);
  expect(readOnly).toContain('role="status"');
  expect(readOnly).not.toContain('<button');
});

test('one explicit retry per failed file, with completed progress retained across a route change', () => {
  const html = renderToStaticMarkup(<BatchProgress<string> name={name => name} upload disabled={false}
    batch={{ rows: [{file:'a',requestId:'a',state:'saved'}, {file:'b',requestId:'b',state:'failed'}],
      setRows: vi.fn(), start: vi.fn(), stop: vi.fn(), busy:false, stopping:false, routeChanged:true }} />);
  expect(html).toContain('已接收 1/2');
  expect(html).toContain('剩余项已暂停');
  expect(html).toContain('aria-label="重试 b"');
  expect(html).not.toContain('aria-label="重试 a"');
});

test('transfer status identifies the active item independently of previous failures', () => {
  const html = renderToStaticMarkup(<BatchProgress<string> name={name => name} upload disabled={false}
    batch={{ rows: [{file:'a',requestId:'a',state:'failed'}, {file:'b',requestId:'b',state:'active'}],
      setRows: vi.fn(), start: vi.fn(), stop: vi.fn(), busy:true, stopping:false, routeChanged:false }} />);
  expect(html).toContain('已接收 0/2');
  expect(html).toContain('正在上传第 2 项');
  expect(html).toContain('当前项完成后停止');
  expect(html).not.toContain('aria-label="重试 a"');
});

test('computer overview obeys independent file and control permissions', () => {
  function view(canControl: boolean, canTransfer: boolean) {
    return renderToStaticMarkup(<ComputerScreen canControl={canControl} canTransfer={canTransfer}
      config={{ serverUrl: 'https://example.invalid', pairingToken: 'test' }} phase="connected" detail=""
      onSection={vi.fn()} backLabel="返回" returningToOverview={false} checkSync={vi.fn()} onReconnect={vi.fn()}
      onSettings={vi.fn()} hostVersion="" updatesExpanded={false} onToggleUpdates={vi.fn()} onUpdateStarted={vi.fn()}
      onChangeAttachmentCleanup={vi.fn()} />);
  }
  expect(view(false, true)).toContain('<strong>文件中心</strong>');
  expect(view(false, true)).not.toContain('代理控制');
  expect(view(true, false)).toContain('<strong>剪贴板</strong>');
  expect(view(false, false)).not.toContain('文件中心');
  const owner = view(true, true);
  expect(owner).toContain('文件中心与剪贴板');
  expect(owner).toContain('电脑控制');
  expect(owner).not.toContain('电脑监控');
  const actions = owner.match(/<div class="computer-connection-actions">(.*?)<\/div>/)?.[1] ?? '';
  expect(actions.match(/<button\b/g)).toHaveLength(1);
  expect(actions).toContain('aria-label="已连接，查看连接详情"');
  expect(actions.replace(/<[^>]*>/g, '')).toBe('已连接');
  expect(actions.match(/<svg\b/g)).toHaveLength(1);
});

test('connection links open shared notification settings with diagnostics collapsed on Android', () => {
  const platform = vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
  const details = () => renderToStaticMarkup(<ComputerScreen section="connection"
    config={{ serverUrl: 'https://example.invalid', pairingToken: 'test' }} phase="connected" detail=""
    onSection={vi.fn()} backLabel="返回" returningToOverview={false} checkSync={vi.fn()} onReconnect={vi.fn()}
    onSettings={vi.fn()} hostVersion="" updatesExpanded={false} onToggleUpdates={vi.fn()} onUpdateStarted={vi.fn()}
    routeLog={[{ at: 1, name: '局域网直连', rtt: 24 }]} onChangeAttachmentCleanup={vi.fn()} />);
  try {
    const page = details();
    expect(page).toContain('连接自检');
    expect(page).toContain('连接设置');
    expect(page).toContain('通知设置');
    expect(page).not.toContain('通知自检');
    expect(page).toMatch(/<details class="session-tools"><summary>线路记录<svg/);
    expect(page).toContain('局域网直连');
    expect(page).toContain('24 ms');
    expect(page).not.toContain('近期线路变化');
    const sheet = renderToStaticMarkup(<NotificationSettingsSheet paired onClose={vi.fn()} />);
    expect(sheet).toMatch(/class="notification-checks"><button[^>]+aria-expanded="false"/);
    expect(sheet).toContain('通知自检');
    expect(sheet).toContain('试发待办提醒');
    expect(sheet).toContain('20 秒');
    expect(sheet).toContain('个人待办');
    platform.mockReturnValue('web');
    expect(details()).not.toContain('通知设置');
  } finally {
    platform.mockRestore();
  }
});
