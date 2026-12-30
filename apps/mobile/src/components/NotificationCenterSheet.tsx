import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { NotificationCenter } from '../hooks/useNotificationCenter';
import { useThreadMarks } from '../lib/threadMarks';
import { NoticeSwipe } from './NoticeSwipe';
import { categories, noticeCategory, prioritizedNotices, type NoticeCategory } from '../lib/noticeGroups';
import { hubProject } from '../lib/conversationHub';
import { eventLabels, noticeKey, type AlertMode } from '../lib/notificationCenter';
import type { RemoteThread } from '../types/protocol';
import type { AttentionTarget } from '../lib/attention';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { ArrowLeftIcon, BellIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon } from './Icons';
import './notification-center.css';

const modes = [
  ['default', '按默认方式提醒', '沿用系统通知分类和提醒方式'],
  ['pending', '仅待处理', '只提醒审批、补充输入和队列问题'],
  ['turn', '仅本轮结束', '完成、中断或失败后恢复默认，最长 24 小时'],
  ['mute', '静音一小时', '一小时后恢复默认，期间仍保留记录'],
] as const;
const stamp = (at: number) => new Date(at).toLocaleString('zh-CN',
  { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const name = (thread?: RemoteThread) => thread ? thread.title.trim() || '未命名对话' : '对话暂不可用';

export function NotificationCenterSheet({ center, scope, threads, attention, initialThreadId, onOpenThread, onClose }: {
  center: NotificationCenter;
  scope?: string;
  threads: RemoteThread[];
  attention: Record<string, AttentionTarget>;
  initialThreadId?: string;
  onOpenThread: (id: string, target?: AttentionTarget) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [settings, select] = useState(initialThreadId);
  const [expanded, expand] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, report] = useState('');
  const openAfterClose = useRef<string | undefined>(undefined);
  const visible = useMemo(() => new Map(threads.map(thread => [thread.id, thread])), [threads]);
  const [project, setProject] = useState('');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<NoticeCategory>('all');
  const [selected, setSelected] = useState<string[]>();
  const sources = useMemo(() => new Map(threads.map(t => [t.id, hubProject(t)])), [threads]);
  const [unreadOnly, onlyUnread] = useState(false);
  const marks = useThreadMarks(scope);
  // Capture the snapshot's read function. Its "through" boundary excludes arrivals during undo.
  const [pending, setPending] = useState<{ ids: Set<string>; send: () => Promise<unknown> }>();
  const events = useMemo(() => pending ? center.events.map(e => pending.ids.has(noticeKey(e))
    ? { ...e, read: true } : e) : center.events, [pending, center.events]);
  const projects = new Map(events.flatMap(e => {
    const row = sources.get(e.threadId);
    return row ? [[row.projectKey, row.project] as const] : [];
  }));
  const filtered = events.filter(e => {
    const row = sources.get(e.threadId);
    if (project && project !== row?.projectKey) return false;
    if (category !== 'all' && noticeCategory(e.kind) !== category) return false;
    return [name(visible.get(e.threadId)), row?.project, eventLabels[e.kind], stamp(e.at)].join(' ')
      .toLowerCase().includes(query.trim().toLowerCase());
  });
  const remaining = filtered.filter(e => !e.read).length;
  const groups = prioritizedNotices(filtered, unreadOnly, attention, visible);
  const filtering = !!(query.trim() || project || category !== 'all');
  const checked = filtered.filter(e => !e.read && selected?.includes(e.threadId)).length;
  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(() => {
      void pending.send();
      setPending(undefined);
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [pending]);
  function openThread(id: string) {
    openAfterClose.current = id;
    dialog.current?.close();
  }
  const preference = center.preferences.find(p => p.threadId === settings);

  useEffect(() => {
    dialog.current?.showModal();
    center.store.refresh();
  }, [center.store]);

  async function save(mode: AlertMode) {
    if (!settings || busy) return;
    report('');
    setBusy(true);
    try { await center.set(settings, mode); }
    catch { report('提醒设置未保存，请重新打开后再试。'); }
    finally { setBusy(false); }
  }
  const read = (id?: string) => {
    report('');
    if (pending) void pending.send();
    const targets = filtered.filter(e => !e.read && (id ? e.threadId === id : !selected || selected.includes(e.threadId)));
    const ids = new Set(targets.map(noticeKey));
    if (!ids.size) return;
    const command = { action: 'read' as const, through: Math.max(...targets.map(e => e.at)),
      selected: targets.map(({ id, threadId, at, kind }) => ({ id, threadId, at, kind })) };
    let sent: Promise<unknown> | undefined;
    setPending({ ids, send: () => sent ??= center.store.send(command).catch(() => report('未能标记已读，请重试。')) });
    setSelected(undefined);
  };
  const close = () => {
    if (pending) void pending.send();
    const id = openAfterClose.current;
    onClose();
    if (id && visible.has(id)) onOpenThread(id, attention[id]);
  };

  return <AssistantSettingsSheet dialogRef={dialog} titleId={titleId} title={settings ? '此对话通知' : '通知中心'}
    closeLabel="关闭通知中心" onClosed={close} className="thread-notifications" locked={busy}
    footer={pending && <div className="notice-undo" role="status"><span>已标为已读</span>
      <button type="button" className="dock-link" onClick={() => setPending(undefined)}>撤销</button></div>}>
    {settings ? <>
      <button type="button" className="notice-link" disabled={busy}
        onClick={() => { select(undefined); report(''); }}><ArrowLeftIcon />{initialThreadId ? '查看全部提醒' : '返回通知中心'}</button>
      <h3 className="notice-thread">{name(visible.get(settings))}</h3>
      <div className="notice-modes" role="group" aria-label="提醒方式">
        {modes.map(([mode, label, description]) => {
          const selected = mode === (preference?.mode ?? 'default');
          const unavailable = mode === 'turn' && !center.turnIds[settings];
          return <button type="button" key={mode} aria-pressed={selected} disabled={busy || (unavailable && !selected)}
            onClick={() => void save(mode)}>
            <span><strong>{label}</strong><small>{selected && mode === 'mute' && preference?.until
              ? '静音至 ' + stamp(preference.until) : unavailable && !selected ? '有明确的运行轮次时可用' : description}</small></span>
            {selected && <CheckIcon aria-hidden="true" />}
          </button>;
        })}
      </div>
      <p className="notice-hint">只影响此手机的系统提醒。静音后仍会显示未读数字。</p>
    </> : <>
      <div className="route-filters">
        <input type="search" aria-label="搜索通知" placeholder="对话、状态或日期" value={query}
          onChange={e => { setQuery(e.target.value); setSelected(undefined); }} />
      </div>
      <div className="notice-filters">
        <select aria-label="通知所属项目" value={project} onChange={e => { setProject(e.target.value); setSelected(undefined); }}>
          <option value="">全部项目</option>
          {project && !projects.has(project) && <option value={project}>项目暂不可用</option>}
          {[...projects].map(([key, title]) => <option key={key} value={key}>{title}</option>)}
        </select>
        <select aria-label="通知类型" value={category} onChange={e => { setCategory(e.target.value as NoticeCategory); setSelected(undefined); }}>
          {Object.entries(categories).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </div>
      <div className="notice-summary">
        <div role="group" aria-label="按已读状态筛选">
          <button type="button" aria-pressed={!unreadOnly} onClick={() => onlyUnread(false)}>全部</button>
          <button type="button" aria-pressed={unreadOnly} onClick={() => onlyUnread(true)}>{remaining} 条未读</button>
        </div>
        <button type="button" className="notice-link" disabled={selected ? !checked : !remaining} onClick={() => read()}>
          {selected ? '已选 ' + checked + ' 条设为已读' : filtering ? '结果设为已读' : '全部标为已读'}</button>
      </div>
      {(!!remaining || !!selected) && <div className="notice-summary">
        <span className="notice-tip">{selected ? '按对话勾选，5 秒内可撤销' : '左滑标为已读，5 秒内可撤销'}</span>
        <button type="button" className="notice-link" onClick={() => setSelected(selected ? undefined : [])}>{selected ? '取消多选' : '多选'}</button>
      </div>}
      {!groups.length && <div className="notice-empty"><BellIcon /><strong>{filtering ? '未找到匹配通知' : unreadOnly ? '未读通知已清空' : '暂无通知'}</strong>
        {unreadOnly ? <button type="button" className="notice-link" onClick={() => onlyUnread(false)}>查看全部通知</button>
          : <span>任务结束或需要处理时，会按对话记录在这里。</span>}</div>}
      {groups.map(({ id, entries, heading, preview, priority, streak, desktop }, position) => {
        const unread = entries.filter(event => !event.read).length;
        const thread = visible.get(id);
        const active = expanded === id;
        return <section className="notice-group" key={id}>
          {groups[position - 1]?.heading !== heading && <h3 className="notice-day" data-priority={priority}>{heading}</h3>}
          {selected && !!unread && <label className="notice-check"><input type="checkbox" checked={selected.includes(id)}
            onChange={e => setSelected(e.target.checked ? [...selected, id] : selected.filter(value => value !== id))} />
            选择这组的 {unread} 条未读</label>}
          <NoticeSwipe enabled={!selected && !!unread} onRead={() => read(id)}>
          <div className="notice-line">
          <button type="button" className="notice-heading" aria-expanded={active} onClick={() => expand(active ? undefined : id)}>
            <span><strong>{name(thread)}</strong><small>{streak > 1 ? '连续完成 ' + streak + ' 轮' : eventLabels[preview.kind]}
              {desktop && ' · 请在电脑处理'} · {stamp(preview.at)}</small></span>
            {!!unread && <b aria-label={unread + ' 条未读'}>{unread}</b>}<ChevronDownIcon aria-hidden="true" />
          </button>
          {thread && <button type="button" className="notice-open" aria-label={'打开对话 ' + name(thread)}
            onClick={() => openThread(id)}><ChevronRightIcon aria-hidden="true" /></button>}
          </div>
          </NoticeSwipe>
          {active && <>
            <div className="notice-actions">
              {thread && <button type="button" className="notice-link" onClick={() => openThread(id)}>{attention[id] ? '查看待处理' : '打开对话'}</button>}
              {thread && scope && <button type="button" className="notice-link" aria-pressed={marks.has(id, 'later')}
                onClick={() => marks.toggle(id, 'later', marks.has(id, 'later') ? undefined : Date.now() + 3600000)}>
                {marks.has(id, 'later') ? '移出稍后' : '一小时后查看'}</button>}
              {!!unread && <button type="button" className="notice-link" onClick={() => read(id)}>标为已读</button>}
              {thread && <button type="button" className="notice-link" onClick={() => { select(id); report(''); }}>提醒设置</button>}
            </div>
            <ol>{entries.map((event, index) => <li key={index} data-unread={!event.read || undefined}>
              <span>{eventLabels[event.kind]}</span><time>{stamp(event.at)}</time>
            </li>)}</ol>
          </>}
        </section>;
      })}
      <p className="notice-hint">仅在本机保留最近 14 天内的 150 条事件。标记已读不会处理审批或改变任务状态。</p>
    </>}
    {(error || marks.error) && <p role="alert">{error || marks.error}</p>}
  </AssistantSettingsSheet>;
}
