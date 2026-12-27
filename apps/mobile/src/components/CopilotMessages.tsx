import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { RemoteMessage } from '../types/protocol';
import { readMessageBookmarks, setMessageBookmark } from '../lib/messageBookmarks';
import { Markdown } from './Markdown';
import { MessageCopyButton } from './MessageCopyButton';
import { useMenuSource } from './chatMotion';
import { MessageActionsSheet, MessageLocation, MessageMenuButton, MessageSearchSheet,
  type MessageToolOptions, type SearchOptions } from './MessageTools';

export interface CopilotTurn {
  id: string;
  text: string;
  files?: string[];
  createdAt?: number;
  response: string;
  state: 'running' | 'completed' | 'stopped' | 'failed';
  error?: string;
  saveFailed?: boolean;
}

// The two sides of a turn share an ID on the server. Keep their positions distinct on the phone.
export function copilotMessages(threadId: string, turn: CopilotTurn): RemoteMessage[] {
  const base = { threadId, turnId: turn.id, createdAt: turn.createdAt ?? 0 };
  const user: RemoteMessage = { ...base, id: 'user:' + turn.id, role: 'user', content: turn.text, status: 'complete',
    attachments: turn.files?.map(name => ({ name, type: 'file', path: '' })) };
  const response = turn.response || (turn.state === 'failed' ? turn.error || '回复失败' : turn.state === 'stopped' ? turn.error || '已停止回复' : '');
  if (!response) return [user];
  return [user, { ...base, id: 'assistant:' + turn.id, role: 'assistant', content: response,
    ...(turn.state === 'stopped' && { itemType: 'stopped' }),
    status: turn.state === 'running' ? 'streaming' : turn.state === 'failed' || turn.saveFailed ? 'failed' : 'complete' }];
}

export function CopilotMessages({ messageScope, threadId, turns, before, loading, loadMore, feed, follow, searchOpen,
  setSearchOpen, focusMessageId, reviewTargets, onReviewDraft }: MessageToolOptions & {
  threadId: string; turns: CopilotTurn[]; before?: string | null; loading: boolean; loadMore?: () => Promise<void>;
  feed: RefObject<HTMLDivElement | null>; follow: RefObject<boolean>;
  searchOpen: boolean; setSearchOpen: (open: boolean) => void;
}) {
  const pairs = useMemo(() => turns.map(turn => copilotMessages(threadId, turn)), [turns, threadId]);
  const messages = useMemo(() => pairs.flat(), [pairs]);
  const [options, setOptions] = useState<SearchOptions>({ filter: 'all', query: '' });
  const [menu, setMenu] = useState<RemoteMessage>();
  useMenuSource(feed, menu?.id, 'message');
  const [saved, setSaved] = useState(() => readMessageBookmarks(messageScope));
  const bookmarks = useMemo(() => saved.filter(item => item.assistant === 'copilot' && item.threadId === threadId), [threadId, saved]);
  const ids = useMemo(() => new Set(bookmarks.map(item => item.messageId)), [bookmarks]);
  const [target, setTarget] = useState<string>();
  const origin = useRef<{ row?: HTMLElement; offset: number; top: number } | null>(null);
  const lookups = useRef(new Set<string>());
  const found = !!target && messages.some(item => item.id === target);
  function locate(id: string) {
    lookups.current.clear();
    setSearchOpen(false);
    setTarget(id);
  }
  useEffect(() => { if (focusMessageId) locate(focusMessageId); }, [focusMessageId]);
  useEffect(() => {
    if (!target || found || !before || !loadMore || loading || lookups.current.size >= 3 || lookups.current.has(before)) return;
    lookups.current.add(before);
    void loadMore();
  }, [target, found, before, loading, loadMore]);
  useLayoutEffect(() => {
    const node = feed.current;
    if (!node) return;
    if (!target && origin.current) {
      const { top, row, offset } = origin.current;
      origin.current = null;
      node.scrollTop = row?.isConnected ? node.scrollTop + row.getBoundingClientRect().top - node.getBoundingClientRect().top - offset : top;
      follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 100;
      return;
    }
    if (!target || !found) return;
    const rows = Array.from(node.querySelectorAll<HTMLElement>('[data-message-id]'));
    if (!origin.current) {
      const top = node.getBoundingClientRect().top;
      const row = rows.find(item => item.getBoundingClientRect().bottom > top);
      origin.current = { top: node.scrollTop, row, offset: row ? row.getBoundingClientRect().top - top : 0 };
    }
    follow.current = false;
    const row = rows.find(item => item.dataset.messageId === target);
    const frame = requestAnimationFrame(() => row?.scrollIntoView({ block: 'start', inline: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  }, [target, found, feed, follow]);

  function bookmark(messageId: string, save: boolean) {
    setSaved(setMessageBookmark(messageScope, { assistant: 'copilot', threadId, messageId }, save));
  }
  function actions(message: RemoteMessage) {
    return <MessageCopyButton text={message.content}>
      {messageScope && message.status !== 'streaming' && <MessageMenuButton bookmarked={ids.has(message.id)} onClick={() => setMenu(message)} />}
    </MessageCopyButton>;
  }
  return <>
    {target && <MessageLocation found={found} hasMore={!!before} loading={loading} onMore={loadMore}
      onSearch={() => setSearchOpen(true)} onReturn={() => setTarget(undefined)}
      onClose={() => { origin.current = null; setTarget(undefined); }} />}
    {searchOpen && <MessageSearchSheet beforeId={target} messages={messages} bookmarks={bookmarks} options={options}
      onChange={setOptions} hasMore={!!before} loading={loading} onMore={loadMore}
      onSelect={locate} onRemove={id => bookmark(id, false)} onClose={() => setSearchOpen(false)} />}
    {menu && <MessageActionsSheet messageScope={messageScope} message={menu} assistant="copilot"
      bookmarked={ids.has(menu.id)} onBookmark={bookmark} onClose={() => setMenu(undefined)}
      reviewTargets={reviewTargets} onReviewDraft={onReviewDraft} />}
    <div className="message-stream copilot-feed" ref={feed} onScroll={event => {
      const node = event.currentTarget;
      follow.current = !target && node.scrollHeight - node.scrollTop - node.clientHeight < 100;
    }}>
      {before && <button type="button" className="secondary-button copilot-earlier"
        disabled={!loadMore || loading} onClick={loadMore}>{loading ? '正在加载…' : '加载更早的对话'}</button>}
      {turns.map((turn, index) => {
        const [user, reply] = pairs[index];
        return <div className="copilot-turn" key={turn.id}>
          <article className="message-row role-user" data-message-id={user.id} data-located={target === user.id || undefined}>
            <div className="message-column">
              <div className="message-bubble copilot-user-message">{turn.text}
                {turn.files?.map((name, i) => <div key={i}>附件 · {name}</div>)}
              </div>
              {actions(user)}
            </div>
          </article>
          {reply && <article className="message-row role-assistant" data-message-id={reply.id} data-located={target === reply.id || undefined}>
            <div className="message-column">
              {turn.response && <div className="message-bubble"><Markdown content={turn.response} /></div>}
              {turn.state === 'stopped' && <small>{turn.error || '已停止回复'}</small>}
              {turn.state === 'failed' && <small role="alert">{turn.error || '回复失败'}</small>}
              {actions(reply)}
            </div>
          </article>}
          {turn.state === 'running' && <small role="status">Copilot 正在回复…</small>}
          {(turn.saveFailed || (turn.state === 'completed' && turn.error)) && <small className="copilot-save-warning" role="alert">
            {turn.saveFailed ? '电脑未能保存本轮回复，请先复制需要保留的内容。' : turn.error}</small>}
        </div>;
      })}
    </div>
  </>;
}
