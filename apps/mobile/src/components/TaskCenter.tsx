import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { assistantNames, elapsed, epochMs, hubItems, runSummary, type HubPosition, type HubResult } from '../lib/conversationHub';
import { issueReason, runningOrder, lastAlerts, taskFilters, taskState, type TaskKind } from '../lib/taskCenter';
import { eventLabels, type AlertEvent } from '../lib/notificationCenter';
import { useThreadMarks } from '../lib/threadMarks';
import type { RemoteMessage, RemoteThread } from '../types/protocol';
import type { CopilotOverview } from './CopilotScreen';
import type { AttentionTarget } from '../lib/attention';
import { ArrowLeftIcon, ChevronRightIcon } from './Icons';
import { createTaskObservations, TaskGlyph, TaskSignal } from './TaskSignal';
import { conversationCardKey, taskScrollContainer } from '../lib/conversationCard';
import './conversationHub.css';
import './task-center.css';

const stamp = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function TaskCenter({ indexPending, copilotPending, scope, providerScope, threads, attention, messages, connected, copilot, position, events, onOpen, onClose }: {
  indexPending?: boolean; copilotPending?: boolean;
  scope: string; providerScope: string; threads: RemoteThread[]; attention: Record<string, AttentionTarget>;
  messages: Record<string, RemoteMessage[]>; connected: boolean; copilot?: CopilotOverview['threads'];
  events: AlertEvent[]; position: RefObject<HubPosition>; onOpen: (row: HubResult) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [view, setView] = useState(position.current);
  const reading = (view.assistant !== 'copilot' && indexPending) ||
    ((view.assistant === 'all' || view.assistant === 'copilot') && copilotPending);
  const observe = useMemo(() => createTaskObservations(), [scope, providerScope, connected, view.task, view.assistant]);
  const [now, setNow] = useState(Date.now);
  const saved = useThreadMarks(scope);
  const github = useThreadMarks(providerScope);
  const items = useMemo(() => hubItems(threads, attention, copilot, connected), [threads, attention, copilot, connected]);
  const alerts = useMemo(() => lastAlerts(events), [events]);
  const source = useMemo(() => new Map(threads.map(t => [t.id, t])), [threads]);
  const scoped = items.filter(t => view.assistant === 'all' || t.assistant === view.assistant);
  const projects = new Map(scoped.map(t => [t.projectKey, (view.assistant === 'all' ? assistantNames[t.assistant] + ' · ' : '') + t.project]));
  const rows = scoped.filter(t => !view.project || t.projectKey === view.project).map(t => {
    const cp = t.assistant === 'copilot';
    const marks = cp ? github : saved;
    const event = cp ? undefined : alerts.get(t.id);
    const log = cp ? undefined : messages[t.id];
    const state = taskState(t, event, log);
    const summary = log?.at(-1);
    const completion = Math.max(t.completedAt ?? 0, event?.kind === 'completed' ? event.at : 0,
      summary?.role === 'assistant' && summary.assistantPhase === 'final_answer' && summary.status === 'complete'
        ? epochMs(summary.completedAt || summary.createdAt) : 0);
    const text = summary?.role === 'assistant' && (state === 'active' || (state === 'completed' &&
      summary.assistantPhase === 'final_answer' && epochMs(summary.completedAt || summary.createdAt) >= t.at)) ? summary.content : '';
    const later = marks.rows.find(r => r.id === t.id && r.kind === 'later');
    const star = marks.has(t.id, 'star');
    return { t, state, event, marks, star, later, text, completion, pin: marks.has(t.id, 'pin'),
      reason: state === 'issue' ? issueReason(t, event) : undefined, canMark: cp ? !!providerScope : !!scope };
  }).filter(r => !view.pinnedOnly || r.pin);
  type Row = typeof rows[number];
  const matches = (r: Row, kind?: TaskKind) => kind === 'later' ? !!r.later : kind === 'star' ? r.star
    : kind ? r.state === kind : !!r.state || !!r.later || r.star || r.pin;
  const reasons = [...new Set(rows.flatMap(r => r.reason ? [r.reason] : []))];
  const visible = rows.filter(r => matches(r, view.task) && (!view.reason || r.reason === view.reason));
  const due = (r: Row) => !!r.later?.until && r.later.until <= now;
  if (view.sort === 'duration') visible.sort((a,b) => runningOrder(a.t, b.t));
  else if (view.sort === 'recent') visible.sort((a,b) => b.t.at - a.t.at);
  else if (view.task === 'later') visible.sort((a,b) => (a.later?.until ?? Infinity) - (b.later?.until ?? Infinity));
  else if (!view.task) {
    const rank = (r: Row) => r.state === 'pending' ? 0 : r.state === 'issue' || due(r) ? 1 : r.state === 'active' ? 2 : r.pin ? 3 : 4;
    visible.sort((a,b) => rank(a) - rank(b));
  }
  useLayoutEffect(() => {
    dialog.current?.showModal();
    if (list.current) taskScrollContainer(list.current).scrollTop = position.current.scroll;
  }, [position]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);
  function change(next: Partial<HubPosition>) {
    position.current = { ...view, visible: 40, scroll: 0, ...next };
    if (list.current && !next.visible) taskScrollContainer(list.current).scrollTop = 0;
    setView(position.current);
  }
  return <dialog ref={dialog} className="conversation-hub task-center" aria-label="任务中心" onClose={onClose}>
    <div className="hub-layout" onScroll={e => { position.current.scroll = e.currentTarget.scrollTop; }}>
      <header className="top-bar">
        <button className="nav-icon-button" type="button" aria-label="返回工作台" onClick={() => dialog.current?.close()}><ArrowLeftIcon /></button>
        <h1>任务中心</h1>
        <select aria-label="选择助手" value={view.assistant} onChange={e => change({ project: '', reason: '', assistant: e.target.value as HubPosition['assistant'] })}>
          <option value="all">全部助手</option>
          {Object.entries(assistantNames).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </header>
      <div className="hub-filters">
        <div className="route-filters">
          <select aria-label="按项目筛选任务" value={view.project} onChange={e => change({ project: e.target.value, reason: '' })}>
            <option value="">全部项目</option>
            {view.project && !projects.has(view.project) && <option value={view.project}>项目暂不可用</option>}
            {[...projects].map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </select>
          <select aria-label="任务排序" value={view.sort ?? 'priority'} onChange={e => change({ sort: e.target.value as HubPosition['sort'] })}>
            <option value="priority">按优先级</option><option value="duration">运行最久优先</option><option value="recent">最近更新优先</option>
          </select>
        </div>
        <div className="task-filters" role="group" aria-label="按任务状态筛选">
          {taskFilters.map(([id, title]) => <button type="button" key={id} data-kind={id} aria-pressed={view.task === id}
            onClick={() => change({ reason: '', task: view.task === id ? undefined : id })}><TaskGlyph kind={id} />{title}<b>{reading && !rows.length ? '–' : rows.filter(r => matches(r, id)).length}</b></button>)}
        </div>
        {view.task === 'issue' && (reasons.length > 0 || view.reason) && <div className="route-filters">
          <select aria-label="按异常原因筛选" value={view.reason || ''} onChange={e => change({ reason: e.target.value })}>
            <option value="">所有异常原因</option>
            {view.reason && !reasons.includes(view.reason) && <option>{view.reason}</option>}
            {reasons.map(reason => <option key={reason}>{reason}</option>)}
          </select>
        </div>}
        <div className="task-summary"><span role="status">{!connected ? '离线快照 · ' : ''}{view.pinnedOnly ? '固定任务' : view.task || view.project ? '筛选结果' : '全部任务'} · {reading && !visible.length ? '正在读取…' : visible.length}</span>
          <button type="button" className="dock-link" onClick={() => change({ pinnedOnly: false, task: undefined, assistant: 'all', project: '', sort: 'priority', reason: '' })}>查看全部</button>
        </div>
        {(saved.error || github.error) && <small role="alert">{saved.error || github.error}</small>}
      </div>
      <div className="hub-scroll" ref={list} onScroll={e => { position.current.scroll = e.currentTarget.scrollTop; }}>
        <div className="task-deck" key={view.assistant + view.task}>
        {visible.slice(0, view.visible).map(r => {
          const { t, marks, state, event, star, later } = r;
          const thread = t.assistant !== 'copilot' && source.get(t.id);
          const timing = thread && state === 'active' ? runSummary(thread, now, connected).label
            : state === 'active' && connected && t.startedAt ? '已运行 ' + elapsed(t.startedAt, now) : '';
          const status = r.reason || t.status || (state === 'completed' ? '本轮已完成' : state === 'issue' && event ? eventLabels[event.kind] : '');
          return <article key={t.assistant + ':' + t.id} className="task-card" data-state={state}>
            <button className="task-open" data-conversation-card={conversationCardKey(t.assistant, t.id)}
              type="button" onClick={() => onOpen(t)}>
              <span><small>{assistantNames[t.assistant]} · {t.project}</small>{status && <b>
                {state && <TaskSignal observe={observe} id={t.assistant + ':' + t.id} kind={state} online={connected} completion={r.completion}
                  started={Math.max(t.at, thread && thread.currentTurnStartedAt ? epochMs(thread.currentTurnStartedAt) : 0)} />}
                {status}
              </b>}</span>
              <strong>{t.title}</strong>
              {r.text && r.text !== t.title && <span className="task-body">{r.text.slice(0, 180)}</span>}
              <span><small>{timing || (Number.isFinite(t.at) && t.at > 0 ? stamp.format(t.at) : '时间未知')}{later?.until ? due(r) ? ' · 已到提醒时间' : ' · 稍后 ' + stamp.format(later.until) : ''}</small><ChevronRightIcon /></span>
            </button>
            {r.canMark && <div className="task-controls">
              <button type="button" aria-pressed={r.pin} onClick={() => marks.toggle(t.id, 'pin')}>{r.pin ? '取消固定' : '固定到工作台'}</button>
              <button type="button" aria-pressed={star} onClick={() => marks.toggle(t.id, 'star')}>{star ? '已收藏' : '收藏'}</button>
              <button type="button" aria-pressed={!!later} onClick={() => marks.toggle(t.id, 'later')}>{later ? '移出稍后' : '稍后处理'}</button>
              <button type="button" onClick={() => marks.toggle(t.id, 'later', Date.now() + 3600000)}>推迟一小时</button>
            </div>}
          </article>;
        })}
        </div>
        {!reading && !visible.length && <p className="dock-empty">{view.task === 'star' || view.task === 'later'
          ? '长按助手列表中的对话，即可添加到这里。' : '暂无符合条件的任务'}</p>}
        {visible.length > view.visible && <button type="button" className="secondary-button"
          onClick={() => change({ visible: view.visible + 40, scroll: position.current.scroll })}>显示更多</button>}
        <p className="hub-summary">已完成仅显示有完成记录的对话。稍后到点会在本机工作台提示，不影响任务执行和系统通知。</p>
      </div>
    </div>
  </dialog>;
}
