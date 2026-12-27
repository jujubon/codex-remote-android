import { useEffect, useRef, useState } from 'react';
import { measureEmqx } from '../lib/emqx';
import { ChevronDownIcon, GaugeIcon } from './Icons';

import { AssistantSelect } from './AssistantSelect';
import { budget, modes, reserve, type Mode, type Kind, type RouteStats } from '../lib/routePolicy';
import './routeStats.css';

const names = { local: '局域网直连', primary: '远程入口', backup: '备用入口', emqx: 'EMQX' };
const size = (bytes: number) => bytes >= 1e9 ? (bytes / 1e9).toFixed(2) + ' GB'
  : bytes > 0 && bytes < 100000 ? '< 0.1 MB' : (bytes / 1e6).toFixed(1) + ' MB';

export function EmqxDiagnostics({ mode, stats, connected, backup, onMode, onOptimize }: {
  mode: Mode; stats: RouteStats; connected: boolean; backup: boolean;
  onMode: (mode: Mode) => Promise<void>; onOptimize: () => void;
}) {
  const [status, setStatus] = useState('');
  const [testing, setTesting] = useState(false);
  const probe = useRef<AbortController | null>(null);
  const { used, projected, today, tier } = budget(stats.traffic);
  const busy = testing || !!stats.testing;
  const current = connected ? stats.active : undefined;
  const latency = current && stats.rtt[current];
  useEffect(() => () => { probe.current?.abort(); }, [mode]);

  async function run() {
    if (busy || probe.current) return;
    const controller = new AbortController();
    probe.current = controller;
    setTesting(true);
    setStatus('独立测速中，当前连接保持不变…');
    try {
      const text = await measureEmqx(controller.signal);
      if (!controller.signal.aborted) setStatus(text);
    } catch (error) {
      if (!controller.signal.aborted) setStatus(error instanceof Error ? error.message : '测试失败');
    } finally {
      probe.current = null;
      if (!controller.signal.aborted) setTesting(false);
    }
  }
  return <section className="route-stats" aria-label="智能选路">
    <div className="route-heading">
      <strong>连接偏好</strong>
      <AssistantSelect aria-label="连接偏好" value={mode} disabled={testing}
        onValueChange={value => {
          if (value === mode) return;
          setStatus('');
          void onMode(value as Mode).catch(() => setStatus('无法保存偏好，请重试。'));
        }}>
        {Object.entries(modes).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
      </AssistantSelect>
    </div>
    <div className="route-meter" data-tight={tier >= 2}>
      <div><small>EMQX 月用量 · 估算</small>
        <strong>{stats.traffic ? (used*100).toFixed(1) + '% · ' + reserve[tier] : '待同步'}</strong></div>
      <progress value={Math.min(1,used)} max={1} aria-label="本月估算流量" />
    </div>
    <details className="route-diagnostics">
      <summary>线路诊断
        <small>{testing ? '测速中…' : stats.testing ? '正在选路' : current
          ? names[current] + (typeof latency === 'number' ? ' · ' + latency + ' ms' : '')
          : connected ? '已连接' : '未连接'}</small>
        <ChevronDownIcon aria-hidden="true" />
      </summary>
      <div className="route-lines">
        {(Object.keys(names) as Kind[]).filter(k => k !== 'backup' || backup).map(kind => {
          const ms = stats.rtt[kind];
          const skip = (mode === 'normal' && kind === 'emqx') || (kind === 'local' && stats.cellular);
          return <div key={kind} data-active={current === kind}>
            <span>{names[kind]}{current === kind && <small>使用中</small>}</span>
            <span>{typeof ms === 'number' ? ms + ' ms' : skip || ms === 'skipped' ? '已跳过'
              : ms === 'timeout' ? '测速超时' : ms === null ? '不可用'
              : stats.testing ? '检测中' : '未测量'}</span>
          </div>;
        })}
      </div>
      <small>{stats.traffic ? '本月 ' + size(used * 1e9) + ' / 1 GB · 今日 ' + size(today) + ' · 预计全月 ' + size(projected * 1e9)
        : '电脑端启用 EMQX 后显示用量。实际用量以控制台为准。'}</small>
      <div className="route-actions">
        <button type="button" className="connection-check-button" disabled={busy} onClick={onOptimize}>
          <GaugeIcon aria-hidden="true" />{stats.testing ? '正在选路' : connected ? '测速并优化' : '重新连接'}</button>
        {mode !== 'normal' && <button type="button" className="connection-check-button" disabled={busy} onClick={run}>
          {testing ? '测速中…' : '独立测速'}</button>}
      </div>
      <small>{mode === 'save' ? '原线路不可用时才尝试 EMQX。' :
        mode === 'normal' ? '手机停用 EMQX，电脑仍可能产生少量保活流量。' :
        '根据实测延迟和月用量选路。'}
        {mode !== 'normal' && '独立测速只测 EMQX，不切换线路。'}批量历史、附件和投屏仍需原线路。</small>
    </details>
    {status && <p role="status" className="utility-muted">{status}</p>}
  </section>;
}
