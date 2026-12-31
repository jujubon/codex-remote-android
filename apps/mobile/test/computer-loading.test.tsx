import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { ClashControlsPanel } from '../src/components/ClashControlsPanel';
import { UpdatePanel } from '../src/components/ComputerUtilities';
import { ComputerScreen } from '../src/components/ComputerScreen';
import { NotificationSettingsSheet } from '../src/components/NotificationSettingsSheet';

const config = { serverUrl: 'https://example.invalid', pairingToken: 'fixture' };

test('unknown Clash status does not imply the service is stopped', () => {
  const html = renderToStaticMarkup(<ClashControlsPanel config={config} connected />);
  expect(html).not.toContain('启动 Clash Verge');
  expect(html).toContain('待确认');
  expect(html).toContain('系统代理');
  expect(html).toContain('TUN');
});

test('reserve room for the first rollback offer without rendering an actionable rollback', () => {
  const panel = (support?: boolean) => renderToStaticMarkup(<UpdatePanel config={config} hostVersion="2.17.0"
    open connected onUpdateStarted={vi.fn()} hostUpdateSupported={support} />);
  expect(panel()).toContain('visibility:hidden');
  expect(panel(true)).toContain('visibility:hidden');
  expect(panel(false)).not.toContain('visibility:hidden');
  expect(panel()).toContain('检查更新');
  expect(panel()).not.toContain('回退电脑服务至');
});

test('a missing version during reconnect does not claim the experiment host is outdated', () => {
  const display = (connected: boolean) => renderToStaticMarkup(<ComputerScreen config={config} section="experiments"
    phase={connected ? 'connected' : 'reconnecting'} detail="" hostVersion={connected ? '2.16.0' : ''}
    onSection={vi.fn()} backLabel="返回" returningToOverview={false} checkSync={vi.fn()} onReconnect={vi.fn()}
    onSettings={vi.fn()} updatesExpanded={false} onToggleUpdates={vi.fn()} onUpdateStarted={vi.fn()}
    onChangeAttachmentCleanup={vi.fn()} />);
  expect(display(false)).toContain('实验状态未知');
  expect(display(false)).not.toContain('配套服务更新到');
  expect(display(true)).toContain('配套服务更新到');
});

test('notification settings retain their rows while permission is being read', () => {
  const html = renderToStaticMarkup(<NotificationSettingsSheet paired onClose={vi.fn()} />);
  expect(html).toContain('正在读取系统通知设置');
  expect(html).not.toContain('开启系统通知');
  expect(html.match(/notification-settings-row/g)).toHaveLength(10);
});
