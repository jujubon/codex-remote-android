import { UnreadBadge } from './UnreadBadge';
import { useDeferredValue, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { RemoteMessage, RemoteThread } from '../types/protocol';
import type { CopilotOverview } from './CopilotScreen';
import type { AttentionTarget } from '../lib/attention';
import { copilotBookmarkScope, readMessageBookmarks } from '../lib/messageBookmarks';
import { assistantNames, emptyHub, filterHub, hubItems, type HubPosition, type HubResult } from '../lib/conversationHub';
import { ChatIcon, SearchIcon, CloseIcon, ChevronRightIcon, ArrowLeftIcon } from './Icons';
import './conversationHub.css';

const when = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const filters = [['all','全部'], ['running','进行中'], ['attention','待处理'], ['saved','收藏']] as const;

export function ConversationHub({ indexPending, copilotPending, scope, threads, messages, attention, connected, copilot, login, position, onOpen, onClose }: {
  indexPending?: boolean; copilotPending?: boolean;
  scope: string; threads: RemoteThread[]; messages: Record<string, RemoteMessage[]>; attention: Record<string, AttentionTarget>;
  connected: boolean; login?: string; copilot?: CopilotOverview['threads']; position: RefObject<HubPosition>;
  onOpen: (row: HubResult) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const restore = useRef(position.current.scroll);
  const [options, setOptions] = useState(() => position.current);
  const query = useDeferredValue(options.query);
  const items = useMemo(() => hubItems(threads, attention, copilot, connected), [threads, attention, copilot, connected]);
  const bookmarks = useMemo(() => [
    ...readMessageBookmarks(scope).filter(b => b.assistant !== 'copilot'),
    ...(login ? readMessageBookmarks(copilotBookmarkScope(scope, login)).filter(b => b.assistant === 'copilot') : []),
  ], [scope, login]);
  const projects = useMemo(() => {
    const result = new Map<string, string>();
    for (const t of items) {
      if (options.assistant === 'all' || options.assistant === t.assistant) result.set(t.projectKey, assistantNames[t.assistant] + ' · ' + t.project);
    }
    return result;
  }, [items, options.assistant]);
  // A keystroke, a new streamed token outside search, or expanding the visible window
  // must not synchronously re-scan all loaded messages.
  const { assistant, filter, period, project } = options;
  const reading = (assistant !== 'copilot' && indexPending) || ((assistant === 'all' || assistant === 'copilot') && copilotPending);
  const searchable = query.trim() || filter === 'saved' ? messages : undefined;
  const results = useMemo(() => filterHub(items, { assistant, filter, period, project, query },
    searchable ?? {}, bookmarks, Date.now()), [items, assistant, filter, period, project, query, searchable, bookmarks]);
  useLayoutEffect(() => {
    dialog.current?.showModal();
  }, [position]);
  useLayoutEffect(() => {
    const el = list.current;
    if (el && restore.current) {
      el.scrollTop = restore.current;
      if (Math.abs(el.scrollTop - restore.current) < 1 || copilot) restore.current = 0;
    }
  }, [copilot, results]);

  function change(next: Partial<HubPosition>) {
    restore.current = 0;
    const value = { ...options, scroll: 0, visible: 40, ...next };
    position.current = value;
    setOptions(value);
    if (list.current && !next.visible) list.current.scrollTop = 0;
  }
  return <dialog ref={dialog} className="conversation-hub" aria-label="全部对话" onClose={onClose}>
    <div className="hub-layout">
      <header className="top-bar">
        <button type="button" className="nav-icon-button" aria-label="返回助手列表" onClick={() => dialog.current?.close()}><ArrowLeftIcon /></button>
        <h1>全部对话</h1>
        <button type="button" className="dock-link" onClick={() => change(emptyHub())}>重置</button>
      </header>
      <div className="hub-filters">
        <label className="hub-query"><SearchIcon />
          <input value={options.query} onChange={e => change({ query: e.target.value })} maxLength={128}
            aria-label="搜索对话" placeholder="搜索对话、项目和已载入的消息" enterKeyHint="search" />
          {options.query && <button className="nav-icon-button" type="button" aria-label="清空搜索" onClick={() => change({ query: '' })}><CloseIcon /></button>}
        </label>
        <div className="hub-choice" role="group" aria-label="助手">
          {(['all','codex','antigravity','copilot'] as const).map(key => <button key={key} type="button"
            onClick={() => change({ assistant: key, project: '' })} aria-pressed={key === options.assistant}>
            {key === 'all' ? '全部' : assistantNames[key]}</button>)}
        </div>
        <div className="hub-selects">
          <select value={options.project} aria-label="按项目筛选" onChange={e => change({ project: e.target.value })}>
            <option value="">全部项目</option>
            {options.project && !projects.has(options.project) && <option value={options.project}>{reading ? '正在读取项目…' : '项目暂不可用'}</option>}
            {[...projects].map(([key, title]) => <option key={key} value={key}>{title}</option>)}
          </select>
          <select value={options.period} aria-label="按时间筛选" onChange={e => change({ period: Number(e.target.value) })}>
            <option value={0}>全部时间</option><option value={1}>今天</option><option value={7}>近 7 天</option><option value={30}>近 30 天</option>
          </select>
        </div>
        <div className="hub-facets" role="group" aria-label="对话状态">
          {filters.map(([id, label]) => <button key={id} type="button" aria-pressed={options.filter === id}
            onClick={() => change({ filter: id })}>{label}</button>)}
        </div>
      </div>
      <div ref={list} className="hub-scroll" onPointerDown={() => { restore.current = 0; }} onScroll={event => { position.current = { ...position.current, scroll: event.currentTarget.scrollTop }; }}>
        <p role="status" className="hub-summary">
          {reading && !results.length ? '正在读取对话…' : results.length + (options.filter === 'saved' ? ' 条收藏' : ' 个对话')} · {options.filter === 'saved'
          ? '仅本机收藏，按收藏时间排列' : query ? '当前索引与已载入正文，Copilot 仅标题和项目' : connected ? '按最近更新排列' : '离线记录'}</p>
        {results.length ? <div className="dock-list">{results.slice(0, options.visible).map(t => (
          <button key={JSON.stringify([t.assistant,t.id,t.messageId])} type="button" className="dock-list-row hub-row"
            onClick={() => { position.current = { ...options, scroll: list.current?.scrollTop ?? 0 }; onOpen(t); }}>
            <span className="dock-row-icon"><ChatIcon /></span>
            <span className="dock-row-copy"><span className="dock-unread-title"><strong>{t.title}</strong><UnreadBadge count={t.unread} /></span>
              <small>{assistantNames[t.assistant]} · {t.project}</small>
              {t.excerpt && <small className="hub-excerpt">{t.excerpt}</small>}
              <small>{when.format(t.at)}{t.status && <b> · {t.status}</b>}</small>
            </span><ChevronRightIcon />
          </button>))}</div> :
          !reading && query === options.query && <p className="dock-empty">{options.filter === 'saved' ? '当前范围暂无收藏。可在对话中收藏消息。' : '当前范围没有匹配结果，可切换助手或重置筛选。'}</p>}
        {results.length > options.visible && <button type="button" className="secondary-button"
          onClick={() => change({ visible: options.visible + 40, scroll: list.current?.scrollTop ?? 0 })}>显示更多</button>}
      </div>
    </div>
  </dialog>;
}
