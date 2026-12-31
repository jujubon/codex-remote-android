import { useId, useRef, useState } from 'react';
import type { ExperimentItem, ExperimentInventory } from '@codex-mobile/protocol';
import type { RemoteConfig } from '../lib/configStore';
import { canSelect, effects, labels, origins, submissionStatus, type Selection } from '../lib/experimentControl';
import { useExperimentSource, type ExperimentFeed } from '../hooks/useExperimentSource';
import { useInitialSectionWait } from './usePersonalRead';
import { ConfirmationDialog } from './ConfirmationDialog';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { ChevronRightIcon, ExperimentIcon, MoreIcon } from './Icons';
import './experiments.css';

const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function ExperimentPanel({ config, connected }: { config: RemoteConfig; connected: boolean }) {
  return connected ? <ExperimentList config={config} />
    : <p className="computer-feedback" role="status">电脑未连接，实验状态未知。连接后请核对上次操作。</p>;
}

function FeedNotice({ feed }: { feed: ExperimentFeed }) {
  const { source, data, warning, loading, sent } = feed;
  const message = warning || data?.message;
  return <>
    {message && <p className="computer-feedback" role="status">
      {origins[source]} · {message}{warning && data && ' 正在显示上次记录，状态待核实。'}
    </p>}
    {sent && <p className="computer-feedback" role="status">
      {origins[source]} · {submissionStatus(loading || warning ? undefined : data, sent)}
    </p>}
  </>;
}

function FeedTime({ feed }: { feed: ExperimentFeed }) {
  const { source, data, slow, warning } = feed;
  return <small>{origins[source]} · {slow ? '仍在核对…' : data ? time(data.checkedAt) : warning ? '状态未知' : '正在核对…'}</small>;
}

function ExperimentList({ config }: { config: RemoteConfig }) {
  const moreRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [more, setMore] = useState<'menu' | 'fleet'>();
  const [pick, setPick] = useState<Selection>();
  const [typed, setTyped] = useState('');
  const frozen = !!pick || !!more;
  const local = useExperimentSource(config, 'local', frozen);
  const remote = useExperimentSource(config, 'remote', frozen);
  const feeds = [local, remote];
  const sources = feeds.flatMap(feed => feed.data ? [{ data: feed.data, loading: feed.loading, stale: !!feed.warning }] : []);
  const selected = feeds.find(feed => feed.source === pick?.row.source);
  const canConfirm = !!pick && selected?.data && !selected.warning && !selected.loading && canSelect(selected.data, pick.row);
  const waiting = feeds.some(feed => !feed.data && feed.loading);
  const defer = useInitialSectionWait(waiting && feeds.every(feed => !feed.warning && !feed.data?.incomplete));
  const showRows = sources.some(view => view.data.rows.length) || (!waiting && feeds.every(feed => !feed.warning));
  return <>
    <div className="experiment-head">
      <div><FeedTime feed={local} /><FeedTime feed={remote} /></div>
      <button type="button" disabled={local.loading && remote.loading}
        onClick={() => { void local.refresh(); void remote.refresh(); }}>刷新</button>
      <button type="button" className="nav-icon-button" aria-label="更多" aria-haspopup="dialog"
        onClick={() => { setMore('menu'); moreRef.current?.showModal(); }}><MoreIcon /></button>
    </div>
    {feeds.map(feed => <FeedNotice key={feed.source} feed={feed} />)}
    {!defer && showRows && <ExperimentRows sources={sources} choose={choice => {
      setTyped('');
      setPick(choice);
    }} />}
    <AssistantSettingsSheet dialogRef={moreRef} titleId={titleId} title={more === 'fleet' ? '科研调度记录' : '更多'}
      closeLabel="关闭" className={more === 'fleet' ? 'experiment-schedule' : undefined} onClosed={() => setMore(undefined)}>
      {more === 'menu' && <>
        <button type="button" className="experiment-more" onClick={() => setMore('fleet')}>
          科研调度记录<ChevronRightIcon aria-hidden="true" />
        </button>
        <p className="experiment-note">上方时间是最近核对时间。卡片内的时间来自实验记录。只有实验写入进度时才显示计数。</p>
        <p className="experiment-note">自动识别的实验只读。进程仍在场时也可能正在等待，挂起期间进度通常不变。</p>
      </>}
      {more === 'fleet' && <Schedule config={config} />}
    </AssistantSettingsSheet>
    {pick && <ConfirmationDialog title={labels[pick.op]} icon={<ExperimentIcon />} confirmLabel={labels[pick.op]}
      pendingLabel="正在提交…" tone={pick.op === 'end' ? 'danger' : 'normal'}
      disabled={!canConfirm || (pick.op === 'end' && typed !== '结束')}
      onConfirm={() => selected!.submit(pick, typed)} onClose={() => setPick(undefined)}>
      <strong>{origins[pick.row.source]} · {pick.row.project} · {pick.row.title}</strong>
      <p>{pick.row.displayTitle && pick.row.displayTitle + ' · '}编号 {pick.row.id.slice(0, 8)}</p>
      <p>{effects[pick.op]}</p>
      {pick.op === 'end' && <label className="experiment-challenge">输入「结束」确认
        <input value={typed} maxLength={12} autoComplete="off" onChange={e => setTyped(e.target.value)} />
      </label>}
    </ConfirmationDialog>}
  </>;
}

function Schedule({ config }: { config: RemoteConfig }) {
  const feed = useExperimentSource(config, 'fleet');
  const { data, warning, slow, loading, delay } = feed;
  return <>
    <div className="experiment-head">
      <div>
        <span role="status">{data ? '上次核对 ' + time(data.checkedAt) : loading ? '正在读取调度记录…' : '状态未知'}</span>
        <small>{slow ? '查询较慢，可关闭后再查看' : loading ? '正在查询科研系统' : delay ? '每 60 秒自动核对' : '仅手动刷新'}</small>
      </div>
      <button type="button" disabled={loading} onClick={() => void feed.refresh()}>刷新</button>
    </div>
    <FeedNotice feed={feed} />
    <p className="experiment-note">这里记录科研系统安排的轮次和已收结果。实际运行情况请看实验管理。</p>
    {data && <ExperimentRows sources={[{ data, loading, stale: !!warning }]} choose={() => {}} />}
  </>;
}

function recordTime(at: number) {
  return new Date(at * 1000).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}

type Snapshot = { data: ExperimentInventory; loading: boolean; stale?: boolean };
type Entry = { item: ExperimentItem; view: Snapshot; helpers: ExperimentItem[] };
type Choose = (choice: Selection) => void;

function groupOf({ item }: Entry) {
  // An unavailable source keeps its last snapshot in place, without actions.
  if (item.pending || ['failed', 'lost', 'unverified', 'stale', 'mixed', 'blocked', 'pending'].includes(item.state)) return 0;
  if (['paused', 'externalPaused', 'waiting'].includes(item.state)) return 2;
  if (!item.active || ['completed', 'ended', 'finished', 'closed', 'cancelled'].includes(item.state)) return 3;
  return 1;
}

function projectsFor(sources: Snapshot[]) {
  const projects = new Map<string, Entry[]>();
  const registered: Entry[] = [];
  for (const view of sources) {
    for (const item of view.data.rows) {
      const entry: Entry = { item, view, helpers: [] };
      if (item.kind === 'observed') { registered.push(entry); continue; }
      const title = item.projectTitle || item.project;
      let project = projects.get(title);
      if (!project) { project = []; projects.set(title, project); }
      project.push(entry);
    }
  }
  const groups = [...projects].map(([title, list]) => {
    const main = list.filter(({ item }) => !item.helper || item.kind !== 'detected');
    const extra: Entry[] = [];
    for (const entry of list) {
      const { item } = entry;
      if (!item.helper || item.kind !== 'detected') continue;
      // Never guess an owner across machines, projects, or same-name runs.
      const match = main.filter(({ item: parent }) => parent.source === item.source && parent.project === item.project &&
        item.parentTitle && (parent.title === item.parentTitle || parent.title.startsWith(item.parentTitle + ' · ')));
      if (match.length === 1) match[0].helpers.push(item);
      else extra.push(entry);
    }
    const buckets: Entry[][] = [[], [], [], []];
    for (const entry of main) buckets[groupOf(entry)].push(entry);
    const first = buckets.findIndex(bucket => bucket.length);
    return { title, buckets, extra, priority: first < 0 ? 4 : first };
  });
  groups.sort((a, b) => a.priority - b.priority);
  return { groups, registered };
}

export function ExperimentRows({ sources, choose }: { sources: Snapshot[]; choose: Choose }) {
  const { groups, registered } = projectsFor(sources);
  const fleet = sources[0]?.data.source === 'fleet';
  if (!groups.length && !registered.length) {
    if (!sources.length || sources.some(({ data, stale }) => stale || !data.available || data.incomplete || data.discovery === 'unavailable')) return null;
    return <p className="experiment-empty">{fleet ? '暂无调度记录' : sources.some(({ data }) => data.discovery)
      ? '暂未识别到实验' : '暂无实验登记'}</p>;
  }
  const render = (entry: Entry) => <ExperimentCard key={entry.item.source + entry.item.id} entry={entry} choose={choose} />;
  const fold = (title: string, entries: Entry[]) => entries.length > 0 && <details className="experiment-fold">
    <summary>{title} · {entries.length}{entries.some(entry => entry.view.stale) ? ' · 待核实' : ''}</summary>
    {entries.map(render)}
  </details>;
  return <>
    {groups.map(({ title, buckets: [issues, running, paused, finished], extra }) => <section className="experiment-project" key={title}>
      <h2>{title}</h2>
      <div className="experiment-rows">
        {issues.map(render)}
        {running.map(render)}
        {fleet ? [...paused, ...finished].map(render) : <>
          {fold('已暂停', paused)}
          {fold('已结束', finished)}
          {fold('辅助程序', extra)}
        </>}
      </div>
    </section>)}
    {!!registered.length && <details className="experiment-fold experiment-original">
      <summary><h2>原登记进程 · 核验详情</h2></summary>
      <p className="experiment-note">这里按进程核对，可能包含上方实验的子进程，不计入实验数量。</p>
      <div className="experiment-rows">{registered.map(render)}</div>
    </details>}
  </>;
}

function percentage(current: number, total: number) {
  if (current === 0 || current === total) return current ? '100%' : '0%';
  const ratio = current / total * 100;
  if (ratio < 0.1) return '< 0.1%';
  return Math.min(ratio, 99.9).toFixed(1) + '%';
}

function ExperimentCard({ entry: { view, item: row, helpers }, choose }: { entry: Entry; choose: Choose }) {
  const { data, loading, stale } = view;
  const detected = row.kind === 'detected';
  const measured = detected && row.progressUnit;
  const bar = row.total > 0 && row.current >= 0 && row.current <= row.total && (row.kind === 'cooperative' || measured);
  const detail = measured ? row.progressUnit === '%' ? row.current + '%'
    : row.current + (row.total ? ' / ' + row.total : '') + ' ' + row.progressUnit : row.detail;
  const title = row.displayTitle || row.title;
  const meta = row.at ? '记录于 ' + recordTime(row.at) : '进程详情';
  const fleet = row.kind === 'fleet';
  return <section className="experiment-entry" aria-label={origins[row.source] + ' · ' + title}>
    <div className="experiment-label"><h3>{title}</h3>
      <strong data-state={stale ? 'unverified' : row.state}>
        {!fleet && origins[row.source] + ' · '}{stale ? '待核实' : row.badge}
      </strong>
    </div>
    {row.kind !== 'observed' && !fleet && <p>{row.purpose || '用途待识别'}</p>}
    <div className="experiment-figures">
      <span>{detail}</span>
      {bar && row.progressUnit !== '%' && <span className="experiment-percent">{percentage(row.current, row.total)}</span>}
      {row.progressNote && <small>{row.progressNote}</small>}
    </div>
    {bar && <progress aria-label="实验进度" aria-valuetext={detail} value={row.current} max={row.total} />}
    {row.checkpointAt && <small>最近核验文件检查点 {recordTime(row.checkpointAt)}</small>}
    {!detected && !fleet && <p>{row.advice}</p>}
    {fleet ? row.at && <small>{meta}</small> : <details className="experiment-metrics">
      <summary>{meta}{helpers.length > 0 ? ' · 辅助 ' + helpers.length : ''}</summary>
      <small>{row.project} · {row.title} · {row.id.slice(0, 8)}</small>
      {row.resources && <small>{row.resources}</small>}
      {helpers.map(helper => <div className="experiment-helper" key={helper.id}>
        <p>{helper.displayTitle || helper.title} · {stale ? '待核实' : helper.badge}</p>
        {helper.displayTitle && <small>{helper.title}</small>}
        <small>{helper.purpose || '用途待识别'} · {helper.detail}</small>
        {helper.at && <small>记录于 {recordTime(helper.at)}</small>}
        {helper.resources && <small>{helper.resources}</small>}
      </div>)}
    </details>}
    {!stale && canSelect(data, row) && !!row.actions.length && <div className="experiment-actions">
      {row.actions.map(op => <button type="button" key={op} className="secondary-button" disabled={loading}
        data-end={op === 'end'} aria-haspopup="dialog" onClick={() => choose({ row, op })}>{labels[op]}</button>)}
    </div>}
  </section>;
}
