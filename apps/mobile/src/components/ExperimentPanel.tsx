import { useCallback, useEffect, useRef, useState } from 'react';
import type { ExperimentItem, ExperimentInventory, ExperimentReceipt, ExperimentSource } from '@codex-mobile/protocol';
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
  const live = source !== 'fleet' && data?.rows.some(row =>
    (row.kind === 'detected' && row.state === 'observed') || (row.kind === 'cooperative' && row.state === 'running'));
  const delay = warning || (data && !data.available) ? 60 : live ? (source === 'local' ? 5 : 10) : intervals[source];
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

  const count = data?.rows.filter(row => row.kind !== 'observed').length ?? 0;
  const paused = data?.rows.some(row => ['externalPaused', 'paused'].includes(row.state));
  return <>
    <div className="experiment-head">
      <div>
        <span role="status">{submitting.current ? '正在提交…' : data?.available
          ? (count ? count + ' 项 · ' : '') + '上次核对 ' + time(data.checkedAt)
          : loading ? '正在核对' + origins[source] + '…' : '状态未知'}</span>
        <small>{pick ? '确认操作期间暂停刷新' : '前台每 ' + delay + ' 秒自动核对'}</small>
      </div>
      <button type="button" disabled={loading} onClick={() => void refresh()}>{loading ? '刷新中' : '刷新'}</button>
    </div>
    {(warning || data?.message) && <p className="computer-feedback" role="status">{warning || data?.message}</p>}
    {sent && <p className="computer-feedback" role="status">{submissionStatus(loading ? undefined : data, sent)}</p>}
    {data?.available && <ExperimentRows data={data} loading={loading} choose={choice => {
      setTyped('');
      setPick(choice);
    }} />}
    {data?.available && <p className="experiment-note">{source === 'fleet'
      ? '这里显示调度记录。查看实际进程请切换到本机或远端。'
      : data.discovery ? '自动识别的实验仅可查看。' + (paused ? '暂停期间进度通常不变。' : '') +
        '未写入可核实进度的实验只显示进程状态。'
        : '当前电脑仅提供已登记的实验。更新电脑后可自动识别。'}</p>}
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

function recordTime(at: number) {
  const date = new Date(at * 1000);
  return date.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}

type RowProps = { data: ExperimentInventory; loading: boolean; choose: (selection: Selection) => void };

export function ExperimentRows({ data, loading, choose }: RowProps) {
  const groups = new Map<string, ExperimentItem[]>();
  const registered: ExperimentItem[] = [];
  for (const row of data.rows) {
    if (row.kind === 'observed') { registered.push(row); continue; }
    const group = groups.get(row.project);
    if (group) group.push(row);
    else groups.set(row.project, [row]);
  }
  return <>
    {!data.incomplete && !groups.size && !registered.length && data.discovery !== 'unavailable' &&
      <p className="experiment-empty">{data.source === 'fleet' ? '暂无调度记录' : data.discovery
        ? '暂未识别到实验' : '暂无实验登记'}</p>}
    {[...groups].map(([project, rows]) => <section className="experiment-project" key={project}>
      <h2>{project}</h2>
      <div className="experiment-rows">{rows.map(row => {
        const detected = row.kind === 'detected';
        const measured = detected && row.progressUnit;
        const bar = row.total > 0 && (row.kind === 'cooperative' || measured);
        const detail = measured ? row.progressUnit === '%' ? row.current + '%'
          : row.current + (row.total ? ' / ' + row.total : '') + ' ' + row.progressUnit : row.detail;
        return <section key={row.id} className="experiment-entry" aria-label={row.title}>
          <div className="experiment-label"><h3>{row.title}</h3><strong data-state={row.state}>{row.badge}</strong></div>
          <div className="experiment-figures"><span>{detail}</span>{row.progressNote && <small>{row.progressNote}</small>}</div>
          {bar && <progress aria-label="实验进度" aria-valuetext={detail} value={row.current} max={row.total} />}
          {row.checkpointAt && <small>最近核验文件检查点 {recordTime(row.checkpointAt)}</small>}
          {!detected && row.kind !== 'fleet' && <p>{row.advice}</p>}
          {row.resources ? <details className="experiment-metrics">
            <summary>{row.at ? '记录于 ' + recordTime(row.at) : '进程详情'}</summary>
            <small>{row.resources}</small>
          </details> : row.at ? <small>记录于 {recordTime(row.at)}</small> : null}
          {canSelect(data, row) && !!row.actions.length && <div className="experiment-actions">
            {row.actions.map(op => <button type="button" key={op} className="secondary-button" disabled={loading}
              data-end={op === 'end'} aria-haspopup="dialog" onClick={() => choose({ row, op })}>{labels[op]}</button>)}
          </div>}
        </section>;
      })}</div>
    </section>)}
    {!!registered.length && <section className="experiment-project">
      <h2>原登记进程</h2>
      <div className="experiment-rows">{registered.map(row =>
        <section className="experiment-entry" key={row.id} aria-label={row.title}>
          <div className="experiment-label"><h3>{row.title}</h3><strong data-state={row.state}>{row.badge}</strong></div>
          <div>{row.detail}</div>
          {row.resources && <small>{row.resources}</small>}
          <p>{row.advice}</p>
        </section>)}</div>
    </section>}
  </>;
}
