import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ComputerMonitor, MonitorDetails } from '../src/components/ComputerMonitor';
import { addMonitorSample, monitorSample, monitorBytes, processDuration, type MonitorSample } from '../src/lib/computerMonitor';
import { deviceRequest } from '../src/lib/deviceTools';

const sampledAt = Date.UTC(2026, 11, 26, 12);
const memory = { usedBytes: 3 * 1024 ** 3, totalBytes: 4 * 1024 ** 3 };
const config = { serverUrl: 'https://example.test', pairingToken: 'fixture' };
const raw = {
  sampledAt, cpuPercent: 0, memory, gpus: [{ index: 0, usagePercent: 89, memory }],
  disks: [{ drive: 'c:', freeBytes: 256 * 1024 ** 3, totalBytes: 1024 ** 4 }],
  network: { rxBytesPerSec: 1024 ** 2, txBytesPerSec: 0 },
  processes: [{ kind: 'python', elapsedSeconds: 3660, state: 'unresponsive', memoryBytes: 1024 ** 2 }],
  processCount: 2,
};

afterEach(() => vi.unstubAllGlobals());

describe('computer resource monitor', () => {
  it('stays folded by default and labels offline status without starting requests', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const closed = renderToStaticMarkup(<ComputerMonitor config={config} connected />);
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).toContain('仅展开时采样');
    expect(renderToStaticMarkup(<ComputerMonitor config={config} connected={false} />)).toContain('电脑已离线');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('uses a read-only monitor request', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(raw), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    expect(await deviceRequest(config, 'monitor')).toEqual(raw);
    expect(fetch).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/api/device/monitor' }),
      expect.objectContaining({ method: 'GET', body: undefined, cache: 'no-store' }));
  });

  it('renders only non-identifying fields and treats zero as a measurement', () => {
    const sample = monitorSample({
      ...raw, command: 'PRIVATE', network: { ...raw.network, ip: 'PRIVATE' },
      disks: [...raw.disks, { ...raw.disks[0], drive: 'PRIVATE' }],
      processes: [{ ...raw.processes[0], arguments: 'PRIVATE' }, { kind: 'PRIVATE' }],
    })!;
    expect(JSON.stringify(sample)).not.toContain('PRIVATE');
    const html = renderToStaticMarkup(<MonitorDetails samples={[sample]} />);
    for (const text of ['0%', '75%', '89%', '3 GiB / 4 GiB', 'C:', '256 GiB', '1 MiB/s', '0 B/s',
      'Python', '无响应', '1 小时 1 分', '另有 1 个未列出', '仅显示采样趋势']) expect(html).toContain(text);
    expect(html).not.toContain('PRIVATE');
  });

  it('does not claim zero or idle when fields are missing or invalid', () => {
    expect(monitorSample({ sampledAt: Infinity })).toBeUndefined();
    const sample = monitorSample({ sampledAt, memory: { ...memory, totalBytes: 1 }, cpuPercent: 101, processCount: 0 })!;
    expect(sample).toMatchObject({ cpuPercent: null, memory: null, processCount: null });
    const html = renderToStaticMarkup(<MonitorDetails samples={[sample]} />);
    expect(html).toContain('暂未获取 GPU 和显存数据');
    expect(html).toContain('暂未获取进程信息');
    expect(html).not.toMatch(/0%|暂未发现匹配|运行中/);
  });

  it('bounds trends, ignores old samples and starts over after a gap', () => {
    let values: MonitorSample[] = [];
    for (let i = 0; i < 25; i++) values = addMonitorSample(values, monitorSample({ ...raw, sampledAt: sampledAt + i * 15_000 })!);
    expect(values).toHaveLength(20);
    expect(addMonitorSample(values, values[0])).toBe(values);
    expect(addMonitorSample(values, values[19])).toBe(values);
    expect(addMonitorSample(values, { ...values[0], sampledAt: sampledAt + 800_000 })).toHaveLength(1);
    expect(monitorBytes(null)).toBe('—');
    expect(processDuration(null)).toBe('时长未知');
    expect(processDuration(187200)).toBe('2 天 4 小时');
  });
});
