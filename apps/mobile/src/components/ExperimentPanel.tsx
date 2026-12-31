import { useCallback, useEffect, useRef, useState } from 'react';
import type { ExperimentInventory, ExperimentReceipt, ExperimentSource } from '@codex-mobile/protocol';
import type { RemoteConfig } from '../lib/configStore';
import { deviceRequest } from '../lib/deviceTools';
import { canSelect, confirmedExperiment, effects, labels, origins, submissionStatus, type Selection, type Submitted } from '../lib/experimentControl';
import { ConfirmationDialog } from './ConfirmationDialog';
import { ExperimentIcon } from './Icons';
import './experiments.css';

const intervals = { local: 15, remote: 30, fleet: 60 };
const sources = Object.keys(origins) as ExperimentSource[];
const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function ExperimentPanel({ config, connected }: { config: RemoteConfig; connected: boolean }) {
  const [source, setSource] = useState<ExperimentSource>('local');
  return <>
    <div role="group" aria-label="实验来源" className="experiment-tabs">
      {sources.map(value => <button type="button" key={value} aria-pressed={value === source}
        onClick={() => setSource(value)}>{origins[value]}</button>)}
    </div>
    {connected ? <ExperimentList key={source} source={source} config={config} />
      : <p className="computer-feedback" role="status">电脑未连接，实验状态未知。连接后请核对上次操作。</p>}
  </>;
}

function ExperimentList({ config, source }: { config: RemoteConfig; source: ExperimentSource }) {
  const [data, setData] = useState<ExperimentInventory>();
  const [loading, setLoading] = useState(true);
  const [warning, setWarning] = useState('');
  const [pick, setPick] = useState<Selection>();
  const [typed, setTyped] = useState('');
  const [sent, setSent] = useState<Submitted>();
  const generation = useRef(0);
  const submitting = useRef(false);
  const reading = useRef(false);
  const delay = warning || (data && !data.available) ? 60 : intervals[source];
  const refresh = useCallback(async () => {
    if (reading.current) return;
    reading.current = true;
    const ticket = ++generation.current;
    setLoading(true);
    setWarning('');
    try {
      const reply = await deviceRequest<ExperimentInventory>(config, 'experiments', { source, op: 'list' });
      if (ticket !== generation.current) return;
      if (!reply.ok || reply.source !== source || !Array.isArray(reply.rows)) throw new Error();
      setData(reply);
    } catch {
      if (ticket !== generation.current) return;
      setData(undefined);
      setWarning('未能核实实验状态，请检查电脑连接后刷新。');
    } finally {
      if (ticket === generation.current) {
        reading.current = false;
        setLoading(false);
      }
    }
  }, [config, source]);
  useEffect(() => {
    const timer = window.setTimeout(() => { if (!document.hidden) void refresh(); }, 0);
    return () => {
      ++generation.current;
      reading.current = false;
      clearTimeout(timer);
    };
  }, [refresh]);

  // Poll only the open source. No operation is replayed on focus or retry.
  useEffect(() => {
    if (pick) return;
    const check = () => {
      if (!document.hidden && !submitting.current) void refresh();
    };
    document.addEventListener('visibilitychange', check);
    const timer = !loading && !document.hidden ? window.setTimeout(check, delay * 1000) : undefined;
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [refresh, loading, pick, delay, data]);

  async function confirm() {
    if (loading || reading.current || submitting.current || !pick || !data) return;
    const req = confirmedExperiment(data, source, pick, typed);
    if (!req || req.op === 'list') throw new Error('目标已变化，请重新选择。');
    submitting.current = true;
    const ticket = ++generation.current;
    setSent(undefined);
    setLoading(true);
    try {
      const reply = await deviceRequest<ExperimentReceipt>(config, 'experiments', req);
      if (ticket !== generation.current) return;
      if (!reply.ok || !reply.receipt) {
        setWarning(reply.message || '没有收到操作回执，请刷新后核对。');
        setData(undefined);
        return;
      }
      setSent({ id: req.id, op: req.op, receipt: reply.receipt, message: reply.message });
      void refresh();
    } catch {
      if (ticket !== generation.current) return;
      setData(undefined);
      setWarning('未收到提交回执。请刷新原实验核实，不会自动重试。');
    } finally {
      submitting.current = false;
      if (ticket === generation.current) setLoading(false);
    }
  }

  return <>
    <p className="experiment-note">{source === 'fleet'
      ? '这里列出科研计划的安排。想知道训练是否还在跑，请查看本机或远端。'
      : '这里只显示已登记的实验。停止对话后，独立训练仍可能继续。'}</p>
    <div className="experiment-head">
      <div><span role="status">{loading ? (submitting.current ? '正在提交…' : '正在核对' + origins[source] + '…')
        : data?.available ? data.rows.length + ' 项 · 上次核对 ' + time(data.checkedAt) : '状态未知'}</span>
        <small>{pick ? '确认操作期间暂停刷新' : '前台每 ' + delay + ' 秒自动核对'}</small>
      </div>
      <button type="button" className="secondary-button" disabled={loading} onClick={() => void refresh()}>刷新</button>
    </div>
    {(warning || data?.message) && <p className="computer-feedback" role="status">{warning || data?.message}</p>}
    {sent && <p className="computer-feedback" role="status">{submissionStatus(loading ? undefined : data, sent)}</p>}
    {data?.available && !data.incomplete && !data.rows.length && <section className="computer-utility experiment-entry">
      <h2>暂无{origins[source]}登记</h2>
      <p>{source === 'fleet' ? '科研调度有记录时会在这里显示。' : '只显示已接入安全点或在电脑上单独登记的实验。'}</p>
    </section>}
    {data?.rows.map(row => <section key={row.id} className="computer-utility experiment-entry" aria-label={row.title}>
      <div className="experiment-label"><span>{row.project}</span><strong data-state={row.state}>{row.badge}</strong></div>
      <h2>{row.title}</h2>
      <div>{row.detail}</div>
      {row.resources && <small>{row.resources}</small>}
      {row.checkpointAt && <small>最近核验的文件检查点 {new Date(row.checkpointAt * 1000).toLocaleString()}</small>}
      {row.kind === 'cooperative' && row.total > 0 && <progress aria-label="实验进度" value={row.current} max={row.total} />}
      {['externalPaused', 'paused'].includes(row.state) && <div>实验已暂停，训练进度和 CPU 时间通常不会变化。</div>}
      <p>{row.advice}</p>
      {row.at && <small>实验记录时间 {new Date(row.at * 1000).toLocaleString()}</small>}
      {canSelect(data, row) && !!row.actions.length && <div className="experiment-actions">
        {row.actions.map(op => <button type="button" key={op} className="secondary-button" disabled={loading}
          data-end={op === 'end'} aria-haspopup="dialog" onClick={() => { setTyped(''); setPick({ row, op }); }}>{labels[op]}</button>)}
      </div>}
    </section>)}
    {pick && <ConfirmationDialog title={labels[pick.op]} icon={<ExperimentIcon />} confirmLabel={labels[pick.op]}
      pendingLabel="正在提交…" tone={pick.op === 'end' ? 'danger' : 'normal'}
      disabled={loading || (pick.op === 'end' && typed !== '结束')} onConfirm={confirm} onClose={() => setPick(undefined)}>
      <strong>{origins[source]} · {pick.row.project} · {pick.row.title}</strong>
      <p>{effects[pick.op]}</p>
      {pick.op === 'end' && <label className="experiment-challenge">输入「结束」确认
        <input value={typed} maxLength={12} autoComplete="off" onChange={e => setTyped(e.target.value)} />
      </label>}
    </ConfirmationDialog>}
  </>;
}
