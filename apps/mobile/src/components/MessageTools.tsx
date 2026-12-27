import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { closeDialogForHandoff } from '../lib/dialogMotion';
import { savePersonalTodo } from '../lib/personalTodos';
import type { MessageBookmark } from '../lib/messageBookmarks';
import type { RemoteMessage } from '../types/protocol';
import type { AssistantPage } from './AssistantSwitcher';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { ChevronRightIcon, CloseIcon, MoreIcon, SearchIcon } from './Icons';
import { epochMs } from '../lib/conversationHub';
import { messageAnchors, messageFilters, messageText, reviewDraft, reviewLimit, searchMessages, type MessageFilter } from './messageSearch';
import { customPrompts, reviewPrompts, reviewSelection } from '../lib/promptTemplates';
import { Capacitor } from '@capacitor/core';
import { SearchField } from './SearchField';
import './message-tools.css';

const assistants = { codex: 'Codex', antigravity: 'Antigravity', copilot: 'GitHub Copilot' };
const roles = { user: '你', assistant: '助手', tool: '工具', system: '系统' };
const pageSize = 24;

export interface MessageToolOptions {
  messageScope: string;
  focusMessageId?: string;
  reviewTargets?: AssistantPage[];
  onReviewDraft?: (assistant: AssistantPage, text: string) => void;
}

function useSheet() {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (dialog.current && !dialog.current.open) dialog.current.showModal(); }, []);
  return dialog;
}

export type SearchOptions = { query: string; filter: MessageFilter };

export function MessageMenuButton({ bookmarked, onClick }: { bookmarked?: boolean; onClick: () => void }) {
  return <button type="button" className="nav-icon-button message-more-button" aria-haspopup="dialog"
    aria-label={bookmarked ? '消息操作，已收藏' : '消息操作'} onClick={onClick}>
    {bookmarked ? <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor" className="message-saved-icon">
      <path d="M5 5q0-2 2-2h10q2 0 2 2v17l-7-5-7 5z" />
    </svg> : <MoreIcon />}
  </button>;
}

export function MessageLocation({ found, hasMore, loading, onMore, onReturn, onClose, onSearch }: {
  found: boolean; hasMore: boolean; loading: boolean;
  onMore?: () => void; onReturn: () => void; onClose: () => void; onSearch: () => void;
}) {
  return <div className="message-location">
    {found ? <>
      <button type="button" onClick={onReturn}>返回阅读处</button>
      <button type="button" onClick={onSearch}><SearchIcon />查找消息</button>
    </> : <>
      <span role="status">{loading ? '正在查找原消息…' : hasMore ? '原消息尚未载入' : '暂未找到原消息'}</span>
      {hasMore && <button type="button" disabled={loading || !onMore} onClick={onMore}>继续查找</button>}
    </>}
    <button type="button" aria-label="结束定位" onClick={onClose}><CloseIcon /></button>
  </div>;
}

export function MessageSearchSheet({ messages, bookmarks, beforeId, options, onChange, hasMore, loading, onMore, onSelect,
  onRemove, onClose }: {
  messages: RemoteMessage[];
  bookmarks: MessageBookmark[];
  beforeId?: string;
  options: SearchOptions;
  onChange: (options: SearchOptions) => void;
  hasMore: boolean;
  loading: boolean;
  onMore?: () => void;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
  onClose: () => void;
}) {
  const dialog = useSheet();
  const [limit, setLimit] = useState(pageSize);
  const [error, setError] = useState('');
  const { filter, query } = options;
  const anchors = useMemo(() => messageAnchors(messages, beforeId), [messages, beforeId]);
  const locate = (id?: string) => {
    if (id) { closeDialogForHandoff(dialog.current); onSelect(id); }
  };
  const term = useDeferredValue(query);
  const saved = useMemo(() => new Set(bookmarks.map(item => item.messageId)), [bookmarks]);
  const results = useMemo(() => searchMessages(messages, term, filter, saved), [messages, term, filter, saved]);
  const missing = useMemo(() => {
    if (filter !== 'saved') return [];
    const loaded = new Set(messages.map(item => item.id));
    return bookmarks.filter(item => !loaded.has(item.messageId));
  }, [bookmarks, filter, messages]);
  const change = (next: SearchOptions) => { setLimit(pageSize); onChange(next); };
  return <AssistantSettingsSheet dialogRef={dialog} titleId={useId()} title="查找消息" closeLabel="关闭查找"
    onClosed={onClose} className="message-find-sheet">
    <div className="message-find-controls">
      <SearchField label="搜索已载入消息" placeholder="搜索正文或附件名称" value={query}
        onChange={value => change({ query: value, filter })} />
      <div role="group" aria-label="消息筛选">
        {Object.entries(messageFilters).map(([key, label]) => <button type="button" key={key} aria-pressed={filter === key}
          onClick={() => change({ query, filter: key as MessageFilter })}>{label}</button>)}
      </div>
      <div className="turn-links">
        <button type="button" disabled={!anchors.user} onClick={() => locate(anchors.user)}>上一条提问</button>
        <button type="button" disabled={!anchors.reply} onClick={() => locate(anchors.reply)}>上一次回答</button>
      </div>
      <div className="message-find-scope">
        <span role="status">在已载入的 {messages.length} 条中找到 {results.length} 条</span>
        {(hasMore || loading) && <button type="button" disabled={!onMore || loading} onClick={onMore}>
          {loading ? '正在载入…' : onMore ? '载入更早记录' : '联网后载入更多'}</button>}
      </div>
    </div>
    {error && <p role="alert">{error}</p>}
    {missing.length > 0 && <details className="message-find-missing">
      <summary>{missing.length} 条收藏尚未载入或原文已不可用</summary>
      {missing.map(item => <div key={item.messageId}>
        <span>{new Date(item.savedAt).toLocaleString()} 收藏</span>
        <button type="button" onClick={() => {
          try { onRemove(item.messageId); } catch { setError('取消收藏失败，请重试。'); }
        }}>取消收藏</button>
      </div>)}
    </details>}
    {results.length === 0 && <p className="message-find-empty">{filter === 'saved' && !query && !bookmarks.length
      ? '在消息下方点「…」即可收藏。' : '已载入的记录中没有匹配的消息。'}</p>}
    <div className="message-find-list">
      {results.slice(0, limit).map(({ message, preview, match }) => {
        const pos = preview.indexOf(match);
        return <button type="button" key={message.id} data-point={filter === 'timeline' ? message.role : undefined} onClick={() => locate(message.id)}>
          <span><small>{filter === 'timeline' && message.createdAt > 0 &&
            <time>{new Date(epochMs(message.createdAt)).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · </time>}
            {roles[message.role]}{message.status === 'failed' && ' · 失败'}{saved.has(message.id) && ' · 已收藏'}</small>
            <span>{!match || pos < 0 ? preview || '查看这条消息' : <>{preview.slice(0, pos)}<mark>{match}</mark>{preview.slice(pos + match.length)}</>}</span>
          </span>
          <ChevronRightIcon aria-hidden="true" />
        </button>;
      })}
    </div>
    {limit < results.length && <button className="secondary-button" type="button"
      onClick={() => setLimit(limit + pageSize)}>更多结果 · 还有 {results.length - limit} 条</button>}
  </AssistantSettingsSheet>;
}

export function MessageActionsSheet({ messageScope, message, assistant, bookmarked, onBookmark, onClose,
  reviewTargets, onReviewDraft }: MessageToolOptions & {
  message: RemoteMessage;
  assistant: AssistantPage;
  bookmarked: boolean;
  onBookmark: (id: string, save: boolean) => void;
  onClose: () => void;
}) {
  const dialog = useSheet();
  const [mode, setMode] = useState<'menu' | 'todo' | 'review' | 'note'>('menu');
  const [title, setTitle] = useState('跟进 ' + assistants[assistant] + ' 对话');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const source = useMemo(() => messageText(message).trim(), [message]);
  const [excerpt, setExcerpt] = useState('');
  const original = useRef<HTMLTextAreaElement>(null);
  const targets = reviewTargets?.filter(id => id !== assistant) ?? [];
  const [choice, setChoice] = useState(targets[0]);
  const target = targets.includes(choice) ? choice : targets[0];
  const templates = useMemo(() => [...reviewPrompts, ...customPrompts()], []);
  const [instruction, setInstruction] = useState(templates[0]!.text);
  const available = 4000 - instruction.trim().length - 2;
  const draft = reviewDraft(excerpt, instruction);
  const [noteText, setNoteText] = useState('');
  const [done, setDone] = useState(false);
  function chooseText() {
    const field = original.current;
    const selection = field?.value.slice(field.selectionStart, field.selectionEnd).trim();
    if (!selection) { setFeedback('请先长按原文，选中要复核的部分。'); return; }
    setExcerpt(reviewSelection(selection));
    setFeedback('');
  }
  async function saveNote() {
    if (busy || done || !noteText.trim() || noteText.length > 8000 || !title.trim()) return;
    setBusy(true);
    try {
      const { privateJournal } = await import('../lib/privateNotes');
      const { trainingDateKey } = await import('../lib/training');
      await privateJournal.save({ note: { id: crypto.randomUUID(), kind: 'note', title: title.trim(), text: noteText,
        date: trainingDateKey(new Date()), editedAt: Date.now(), pinned: false, photos: [] }, images: [], insertOnly: true });
      setDone(true);
      setFeedback('已保存到本机备忘录');
    } catch { setFeedback('备忘录未保存，请检查本机存储后重试。'); }
    finally { setBusy(false); }
  }
  async function saveTodo() {
    if (!title.trim() || busy || done) return;
    setBusy(true);
    try {
      const source = { scope: messageScope, assistant, threadId: message.threadId, messageId: message.id };
      await savePersonalTodo({ title: title.trim(), done: false, source });
      setDone(true);
      setFeedback('已加入个人待办');
    } catch { setFeedback('待办未保存，请重试。'); }
    finally { setBusy(false); }
  }
  return <AssistantSettingsSheet className="message-actions-sheet" dialogRef={dialog} titleId={useId()} locked={busy} onClosed={onClose} closeLabel="关闭消息操作"
    title={mode === 'note' ? '存入备忘录' : mode === 'todo' ? '建立待办' : mode === 'review' ? '交给其他助手复核' : '消息操作'}>
    <div className="message-tools">
      {mode === 'menu' && <>
        <button type="button" className="secondary-button" onClick={() => {
          try { onBookmark(message.id, !bookmarked); dialog.current?.close(); }
          catch { setFeedback('收藏未更新，请检查手机存储后重试。'); }
        }}>{bookmarked ? '取消收藏' : '收藏消息'}</button>
        <button type="button" className="secondary-button" onClick={() => { setFeedback(''); setMode('todo'); }}>建立待办</button>
        {source && Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('PrivateJournal') && <button type="button" className="secondary-button" onClick={() => {
          setFeedback(''); setNoteText(source); setTitle(assistants[assistant] + ' 对话摘录'); setMode('note');
        }}>存入备忘录</button>}
        {onReviewDraft && target && source && <button type="button" className="secondary-button"
          onClick={() => { setFeedback(''); setMode('review'); }}>选段交给其他助手复核</button>}
      </>}
      {mode === 'note' && <>
        <label>标题<input value={title} maxLength={120} disabled={busy || done} onChange={e => setTitle(e.target.value)} /></label>
        <label>正文 · {noteText.length} / 8000<textarea rows={6} value={noteText} disabled={busy || done}
          onChange={e => setNoteText(e.target.value)} /></label>
        <p>{noteText.length > 8000 ? '请缩短至 8000 字以内。' : '仅保存此处的文字，不包含附件。'}</p>
        <button type="button" className="primary-button" disabled={busy || !title.trim() || !noteText.trim() || noteText.length > 8000}
          onClick={() => done ? dialog.current?.close() : void saveNote()}>{done ? '完成' : busy ? '保存中…' : '保存到本机'}</button>
      </>}
      {mode === 'todo' && <>
        <label>待办标题<input value={title} maxLength={160} disabled={busy || done} enterKeyHint="done"
          onChange={event => setTitle(event.target.value)} /></label>
        <p>保存到手机。待办可跳回原消息，不会复制消息正文。</p>
        <button type="button" className="primary-button" disabled={busy || !title.trim()}
          onClick={() => done ? dialog.current?.close() : void saveTodo()}>{done ? '完成' : busy ? '保存中…' : '加入个人待办'}</button>
      </>}
      {mode === 'review' && target && onReviewDraft && <>
        <label>选择接收助手<select value={target} onChange={event => setChoice(event.target.value as AssistantPage)}>
          {targets.map(id => <option value={id} key={id}>{assistants[id]}</option>)}
        </select></label>
        <label>复核指令<select value={templates.find(t => t.text === instruction)?.id ?? ''} onChange={e => {
          const prompt = templates.find(t => t.id === e.target.value);
          if (prompt) setInstruction(prompt.text);
        }}>
          <option value="" disabled>已自定义</option>
          {templates.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
        </select></label>
        <label>编辑指令<textarea rows={2} maxLength={3000} value={instruction} onChange={e => setInstruction(e.target.value)} /></label>
        <label>长按原文选择片段<textarea ref={original} readOnly rows={4} value={source} /></label>
        <div className="message-review-pick">
          <button className="secondary-button" type="button" onClick={chooseText}>使用选段</button>
          {source.length <= reviewLimit && <button className="secondary-button" type="button"
            onClick={() => { setFeedback(''); setExcerpt(reviewSelection(source)); }}>使用全文</button>}
        </div>
        <label>检查选段 · {excerpt.length} / {available}<textarea rows={3} placeholder="选段后可在这里编辑" value={excerpt}
          onChange={event => { setFeedback(''); setExcerpt(event.target.value); }} /></label>
        <p>{excerpt.length > available ? '请缩短选段。' : ''}已尝试隐藏常见本地路径，请再核对隐私信息。只将选段和复核提示放入 {assistants[target]} 新草稿，附件不会带入，需你确认发送。</p>
        <button type="button" className="primary-button" disabled={!draft} onClick={() => {
          closeDialogForHandoff(dialog.current);
          onReviewDraft(target, draft);
        }}>放入 {assistants[target]} 新草稿</button>
      </>}
      {feedback && <p role="status">{feedback}</p>}
    </div>
  </AssistantSettingsSheet>;
}
