import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { filterClashNodes } from '../src/components/ClashControlsPanel';
import { ComputerScreen } from '../src/components/ComputerScreen';
import { pairingRetryDelay } from '../src/components/DevicePairingDialog';
import { MonitorSummary } from '../src/components/ComputerMonitor';
import { BatchProgress } from '../src/components/FileBatch';
import { monitorSample } from '../src/lib/computerMonitor';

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

test('monitor summary shows direction and distinguishes zero from absent data', () => {
  const samples = [32, 0].map((cpuPercent, i) => monitorSample({ cpuPercent, sampledAt: 100000 + i })!);
  const html = renderToStaticMarkup(<MonitorSummary samples={samples} />);
  expect(html).toContain('0% ↓');
  expect(html).toContain('—');
  expect(html).toContain('已暂停采样');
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
  expect(view(true, true)).toContain('文件中心与剪贴板');
});
