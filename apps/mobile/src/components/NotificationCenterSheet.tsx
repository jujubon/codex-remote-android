import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { NotificationCenter } from '../hooks/useNotificationCenter';
import { noticeGroups } from '../lib/noticeGroups';
import { eventLabels, type AlertMode } from '../lib/notificationCenter';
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

export function NotificationCenterSheet({ center, threads, attention, initialThreadId, onOpenThread, onClose }: {
  center: NotificationCenter;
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
  const [unreadOnly, onlyUnread] = useState(false);
  const groups = useMemo(() => noticeGroups(center.events, unreadOnly), [center.events, unreadOnly]);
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
    void center.read(id).catch(() => report('未能标记已读，请重试。'));
  };
  const close = () => {
    const id = openAfterClose.current;
    onClose();
    if (id && visible.has(id)) onOpenThread(id, attention[id]);
  };

  return <AssistantSettingsSheet dialogRef={dialog} titleId={titleId} title={settings ? '此对话通知' : '通知中心'}
    closeLabel="关闭通知中心" onClosed={close} className="thread-notifications" locked={busy}>
    {settings ? <>
      {!initialThreadId && <button type="button" className="notice-link" disabled={busy}
        onClick={() => { select(undefined); report(''); }}><ArrowLeftIcon />返回通知中心</button>}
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
      <p className="notice-hint">只影响此手机的系统提醒。所有事件仍会在通知中心显示。</p>
    </> : <>
      <div className="notice-summary">
        <div role="group" aria-label="按已读状态筛选">
          <button type="button" aria-pressed={!unreadOnly} onClick={() => onlyUnread(false)}>全部</button>
          <button type="button" aria-pressed={unreadOnly} onClick={() => onlyUnread(true)}>{center.unread} 条未读</button>
        </div>
        <button type="button" className="notice-link" disabled={!center.unread} onClick={() => read()}>全部标为已读</button>
      </div>
      {!groups.length && <div className="notice-empty"><BellIcon /><strong>{unreadOnly ? '未读通知已清空' : '暂无通知'}</strong>
        {unreadOnly ? <button type="button" className="notice-link" onClick={() => onlyUnread(false)}>查看全部通知</button>
          : <span>任务结束或需要处理时，会按对话记录在这里。</span>}</div>}
      {groups.map(({ id, entries, day }, position) => {
        const first = entries[0]!;
        const unread = entries.filter(event => !event.read).length;
        const thread = visible.get(id);
        const active = expanded === id;
        return <section className="notice-group" key={id}>
          {groups[position - 1]?.day !== day && <h3 className="notice-day">{day}</h3>}
          <div className="notice-line">
          <button type="button" className="notice-heading" aria-expanded={active} onClick={() => expand(active ? undefined : id)}>
            <span><strong>{name(thread)}</strong><small>{eventLabels[first.kind]} · {stamp(first.at)}</small></span>
            {!!unread && <b aria-label={unread + ' 条未读'}>{unread}</b>}<ChevronDownIcon aria-hidden="true" />
          </button>
          {thread && <button type="button" className="notice-open" aria-label={'打开对话 ' + name(thread)}
            onClick={() => openThread(id)}><ChevronRightIcon aria-hidden="true" /></button>}
          </div>
          {active && <>
            <div className="notice-actions">
              {thread && <button type="button" className="notice-link" onClick={() => openThread(id)}>{attention[id] ? '查看待处理' : '打开对话'}</button>}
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
    {error && <p role="alert">{error}</p>}
  </AssistantSettingsSheet>;
}
