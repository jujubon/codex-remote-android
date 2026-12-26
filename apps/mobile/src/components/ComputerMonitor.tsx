import { useEffect, useId, useRef, useState } from 'react';
import type { RemoteConfig } from '../lib/configStore';
import { deviceRequest } from '../lib/deviceTools';
import { cacheScope } from '../lib/remoteCache';
import { addMonitorSample, capacityPercent, monitorBytes, monitorSample, processDuration, processNames, type MonitorSample } from '../lib/computerMonitor';
import { ComputerCardHeading } from './ComputerCardHeading';
import { ChevronDownIcon, GaugeIcon, UpdateIcon } from './Icons';
import './computer-monitor.css';

export function ComputerMonitor({ config, connected }: { config: RemoteConfig; connected: boolean }) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  return <section className="computer-utility computer-monitor">
    <ComputerCardHeading title="电脑监控" icon={<GaugeIcon />}>
      <button type="button" className="secondary-button inbox-disclosure" aria-expanded={open} aria-controls={panel}
        aria-label={open ? '收起电脑监控' : '查看电脑监控'} onClick={() => setOpen(!open)}>
        {open ? '收起' : '查看'}<ChevronDownIcon aria-hidden="true" />
      </button>
    </ComputerCardHeading>
    <div id={panel}>
      {!connected ? <p role="status">电脑已离线，连接恢复后可查看本机状态。</p>
        : <MonitorSession key={cacheScope(config.serverUrl, config.pairingToken)} config={config} open={open} />}
    </div>
  </section>;
}

function MonitorSession({ config: { serverUrl, pairingToken }, open }: { config: RemoteConfig; open: boolean }) {
  const [samples, setSamples] = useState<MonitorSample[]>([]);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const refresh = useRef<() => void>(undefined);
  useEffect(() => {
    if (!open) return;
    let active = true;
    let pending = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      if (!active || pending || document.hidden) return;
      clearTimeout(timer);
      pending = true;
      setBusy(true);
      try {
        const raw = await deviceRequest<unknown>({ serverUrl, pairingToken }, 'monitor');
        if (!active || document.hidden) return;
        const sample = monitorSample(raw);
        if (!sample) throw new Error();
        failures = 0;
        setNotice('');
        setSamples(current => addMonitorSample(current, sample));
      } catch (error) {
        if (!active || document.hidden) return;
        const message = error instanceof Error ? error.message : '';
        const unsupported = message.includes('未提供这项功能');
        const invalidLogin = message.includes('配对令牌失效');
        failures = unsupported || invalidLogin ? 3 : failures + 1;
        setNotice(unsupported ? '电脑端尚未提供监控，请更新配套服务。'
          : invalidLogin ? '配对已失效，请检查连接设置。'
          : failures >= 3 ? '连续采样失败，已暂停。请检查连接后手动刷新。' : '采样失败，稍后重试。');
      } finally {
        pending = false;
        if (active) {
          setBusy(false);
          if (!document.hidden && failures < 3) timer = setTimeout(read, 15_000);
        }
      }
    }
    function visibility() {
      clearTimeout(timer);
      if (!document.hidden && failures < 3) void read();
    }
    refresh.current = () => { failures = 0; void read(); };
    document.addEventListener('visibilitychange', visibility);
    timer = setTimeout(read, 0);
    return () => {
      active = false;
      refresh.current = undefined;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [serverUrl, pairingToken, open]);

  const latest = samples.at(-1);
  if (!open) return latest ? <MonitorSummary samples={samples} /> : <p>查看这台电脑的资源占用和科研进程。仅展开时采样。</p>;
  return <div className="monitor-session">
    <div className="monitor-toolbar">
      <div><strong>本机 · 只读</strong>
        <p>{latest ? `上次采样 ${new Date(latest.sampledAt).toLocaleTimeString('zh-CN', { hour12: false })}` : notice ? '暂无采样' : '正在读取电脑状态…'}
          {!notice && ' · 约 15 秒刷新'}</p>
      </div>
      <button type="button" className="nav-icon-button" aria-label="刷新电脑监控" disabled={busy} onClick={() => refresh.current?.()}>
        <UpdateIcon aria-hidden="true" />
      </button>
    </div>
    {notice && <p className="computer-feedback" data-tone="error" role="status">{notice}{latest && ' 以下为上次记录。'}</p>}
    {latest && <MonitorDetails samples={samples} />}
  </div>;
}

const percent = (value: number | null) => value == null ? '—' : `${Math.round(value)}%`;
const rate = (value?: number | null) => value == null ? '—' : monitorBytes(value) + '/s';

function trend(values: (number | null)[]) {
  const [before, current] = values.slice(-2);
  if (before == null || current == null) return '';
  const delta = Math.round(current) - Math.round(before);
  return delta === 0 ? ' →' : delta > 0 ? ' ↑' : ' ↓';
}

export function MonitorSummary({ samples }: { samples: MonitorSample[] }) {
  const latest = samples.at(-1);
  if (!latest) return null;
  const metrics = [
    { label: 'CPU', values: samples.map(sample => sample.cpuPercent) },
    { label: '内存', values: samples.map(sample => capacityPercent(sample.memory)) },
    { label: 'GPU 峰值', values: samples.map(sample => {
      const values = sample.gpus?.flatMap(gpu => gpu.usagePercent == null ? [] : [gpu.usagePercent]);
      return values?.length ? Math.max(...values) : null;
    }) },
  ];
  return <>
    <div className="monitor-summary">{metrics.map(({ label, values }) => <span key={label}>{label}
      <strong>{percent(values.at(-1) ?? null)}{trend(values)}</strong></span>)}</div>
    <p>上次采样 {new Date(latest.sampledAt).toLocaleTimeString('zh-CN', { hour12: false })}
      {latest.processCount != null && ' · 科研进程 ' + latest.processCount} · 已暂停采样</p>
  </>;
}

function Metric({ name, values, memory }: { name: string; values: (number | null)[]; memory?: MonitorSample['memory'] }) {
  const value = values.at(-1) ?? null;
  const previous = values.filter(n => n != null);
  return <div className="monitor-metric">
    <div><span>{name}</span><strong>{percent(value)}{trend(values)}</strong></div>
    <svg viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">
      {values.map((n, index) => n == null ? null : <rect key={index} x={100 - (values.length - index) * 5}
        y={23 - n * .22} width={3.7} height={1 + n * .22} rx={1} />)}
    </svg>
    <small>{memory ? `${monitorBytes(memory.usedBytes)} / ${monitorBytes(memory.totalBytes)}`
      : value == null ? '暂未获取' : previous.length > 1
        ? `范围 ${percent(Math.min(...previous))} – ${percent(Math.max(...previous))}` : '首次采样'}</small>
  </div>;
}

export function MonitorDetails({ samples }: { samples: MonitorSample[] }) {
  const latest = samples.at(-1);
  if (!latest) return null;
  const { gpus, disks, network, processes, processCount } = latest;
  return <>
    <div className="monitor-grid">
      <Metric name="CPU" values={samples.map(s => s.cpuPercent)} />
      <Metric name="内存" values={samples.map(s => capacityPercent(s.memory))} memory={latest.memory} />
      {!gpus?.length ? <p className="monitor-missing">暂未获取 GPU 和显存数据。</p> : gpus.map(gpu => {
        const series = samples.map(s => s.gpus?.find(row => row.index === gpu.index));
        const suffix = gpus.length > 1 ? ` ${gpu.index}` : '';
        return <div key={gpu.index} className="monitor-gpu">
          <Metric name={'GPU' + suffix} values={series.map(g => g?.usagePercent ?? null)} />
          <Metric name={'显存' + suffix} values={series.map(g => capacityPercent(g?.memory ?? null))} memory={gpu.memory} />
        </div>;
      })}
    </div>
    <p>最近 {samples.length} 次采样，右侧最新。“—”表示数据缺失。没有可核实的任务日志，仅显示采样趋势。</p>
    <div className="monitor-block">
      <h3>本机磁盘</h3>
      {!disks?.length ? <p>暂未获取磁盘数据。</p> : disks.map(disk => {
        const used = (1 - disk.freeBytes / disk.totalBytes) * 100;
        return <div className="monitor-disk" key={disk.drive}>
          <strong>{disk.drive}</strong><span>可用 {monitorBytes(disk.freeBytes)} / {monitorBytes(disk.totalBytes)}</span>
          <progress max={100} value={used} aria-label={disk.drive + ' 已用空间'} aria-valuetext={percent(used)} />
        </div>;
      })}
      <h3>网络速率</h3>
      <div className="monitor-grid monitor-network">
        <div>接收 <strong>{rate(network?.rxBytesPerSec)}</strong></div>
        <div>发送 <strong>{rate(network?.txBytesPerSec)}</strong></div>
      </div>
      {network?.rxBytesPerSec == null && network?.txBytesPerSec == null && <p>暂未获取速率，可等待下次采样。</p>}
    </div>
    <div className="monitor-block">
      <h3>科研相关进程{processCount != null && ` · ${processCount} 个`}</h3>
      <p>按本机程序类型识别，无法确认项目归属、远程任务或训练进度。</p>
      {!processes?.length ? <p>{processCount === 0 ? '暂未发现匹配的进程。' : '暂未获取进程信息。'}</p>
        : <ul className="monitor-tasks">
          {processes.map((task, index) => <li key={index}>
            <strong>{processNames[task.kind]}</strong>
            <span data-issue={task.state === 'unresponsive' || undefined}>
              {task.state === 'running' ? '运行中' : task.state === 'unresponsive' ? '无响应' : '状态未知'}</span>
            <small>{processDuration(task.elapsedSeconds)} · 内存 {monitorBytes(task.memoryBytes)}</small>
          </li>)}
        </ul>}
      {processCount != null && processes?.length && processCount > processes.length
        ? <p>仅展示 {processes.length} 个进程，另有 {processCount - processes.length} 个未列出。</p> : null}
    </div>
  </>;
}
