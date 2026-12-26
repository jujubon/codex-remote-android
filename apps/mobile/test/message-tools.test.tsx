import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MessageActionsSheet, MessageSearchSheet } from '../src/components/MessageTools';
import { messageBubblePropsEqual } from '../src/components/MessageBubble';
import { copilotMessages } from '../src/components/CopilotMessages';
import { reviewDraft, reviewLimit, searchMessages } from '../src/components/messageSearch';
import { clearMessageBookmarks, copilotBookmarkScope, readMessageBookmarks, setMessageBookmark } from '../src/lib/messageBookmarks';
import type { RemoteMessage } from '../src/types/protocol';

function memory(): Storage {
  const data = new Map<string, string>();
  return {
    get length() { return data.size; },
    clear: () => data.clear(),
    key: index => [...data.keys()][index] ?? null,
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
    removeItem: key => { data.delete(key); },
  };
}

const source = { assistant: 'codex' as const, threadId: 'a', messageId: 'q', content: 'private words', detail: { private: true } };
const sample: RemoteMessage = { id: 'q', role: 'user', threadId: 'a', content: 'How to review?', createdAt: 1, status: 'complete' };
const messages: RemoteMessage[] = [
  { ...sample, attachments: [{ path: '/private', name: 'A.PDF', type: 'file' }] },
  { ...sample, id: 'm', role: 'tool', itemType: 'fileChange', content: 'edit report', status: 'failed' },
  { ...sample, id: 'a', role: 'assistant', content: 'a'.repeat(180) + 'Review item' },
  { ...sample, id: 'b', role: 'assistant', content: 'See [file](/tmp/a.txt)' },
];

describe('bookmarks', () => {
  it('whitelists only identifiers and timestamp, scoped by account, pairing and assistant', () => {
    const store = memory();
    const account = copilotBookmarkScope('one', 'Alice');
    expect(account).not.toContain('Alice');
    expect(copilotBookmarkScope('one', '')).toBe('');
    setMessageBookmark('one', source, true, store);
    setMessageBookmark('one', source, true, store);
    expect(readMessageBookmarks('one', store)).toEqual([{ assistant: 'codex', threadId: 'a', messageId: 'q', savedAt: expect.any(Number) }]);
    expect(store.getItem(store.key(0)!)).not.toContain('private');
    setMessageBookmark('one', { ...source, assistant: 'antigravity' }, true, store);
    setMessageBookmark('one', source, false, store);
    expect(readMessageBookmarks('one', store).map(row => row.assistant)).toEqual(['antigravity']);
    setMessageBookmark(account, { ...source, assistant: 'copilot' }, true, store);
    expect(readMessageBookmarks(copilotBookmarkScope('one', 'ALICE'), store)).toHaveLength(1);
    expect(readMessageBookmarks(copilotBookmarkScope('one', 'bob'), store)).toEqual([]);
    expect(readMessageBookmarks(copilotBookmarkScope('two', 'Alice'), store)).toEqual([]);
    setMessageBookmark('one2', source, true, store);
    store.setItem('unrelated', 'ok');
    clearMessageBookmarks('one', store);
    expect(readMessageBookmarks('one', store)).toEqual([]);
    expect(readMessageBookmarks(account, store)).toEqual([]);
    expect(readMessageBookmarks('one2', store)).toHaveLength(1);
    expect(store.getItem('unrelated')).toBe('ok');
  });

  it('fails closed on unavailable storage rather than reporting a successful save', () => {
    const store = memory();
    expect(() => setMessageBookmark('', source, true, store)).toThrow();
    store.setItem = () => { throw new Error('storage blocked'); };
    expect(() => setMessageBookmark('host', source, true, store)).toThrow('storage blocked');
    expect(readMessageBookmarks('host', store)).toEqual([]);
  });
});

describe('conversation actions', () => {
  it('searches all loaded messages, including filenames, failed tools and local links', () => {
    const saved = new Set(['a']);
    expect(searchMessages(messages, 'a.pdf', 'user', saved).map(item => item.message.id)).toEqual(['q']);
    expect(searchMessages(messages, '/private', 'file', saved)).toEqual([]);
    expect(searchMessages(messages, '', 'file', saved).map(item => item.message.id)).toEqual(['b', 'm', 'q']);
    expect(searchMessages(messages, 'edit', 'failed', saved).map(item => item.message.id)).toEqual(['m']);
    expect(searchMessages(messages, 'review', 'saved', saved)[0].preview).toContain('Review item');
    expect(searchMessages(messages, 'review', 'assistant', saved)).toHaveLength(1);
    expect(searchMessages(messages, 'review', 'all', saved)).toHaveLength(2);
  });

  it('distinguishes both sides of one Copilot turn and keeps a failed reply without output findable', () => {
    const rows = copilotMessages('a', { id: 'r1', text: 'check', files: ['Notes.csv'], response: '', state: 'failed', error: 'stalled' });
    expect(rows.map(row => row.id)).toEqual(['user:r1', 'assistant:r1']);
    expect(searchMessages(rows, 'notes', 'file', new Set())).toHaveLength(1);
    expect(searchMessages(rows, 'stalled', 'failed', new Set())).toHaveLength(1);
  });

  it('only creates a review prompt from the submitted selection, and never truncates it silently', () => {
    expect(reviewDraft('  ')).toBe('');
    expect(reviewDraft('b'.repeat(reviewLimit))).toHaveLength(4000);
    expect(reviewDraft('b'.repeat(reviewLimit + 1))).toBe('');
    expect(reviewDraft('check this')).toMatch(/check this$/);
  });

  it('updates memoized bubbles for bookmark and focused state changes', () => {
    expect(messageBubblePropsEqual({ message: sample }, { message: sample, bookmarked: true })).toBe(false);
    expect(messageBubblePropsEqual({ message: sample }, { message: sample, focused: true })).toBe(false);
  });

  it('labels the search scope, reports missing bookmarks, and restricts review to a different assistant', () => {
    const nothing = () => undefined;
    const markup = renderToStaticMarkup(<MessageSearchSheet messages={messages} options={{ filter: 'saved', query: '' }}
      bookmarks={[{ ...source, messageId: 'older', savedAt: 2 }]} onSelect={nothing} onChange={nothing} onRemove={nothing}
      hasMore loading={false} onMore={nothing} onClose={nothing} />);
    expect(markup).toContain('已载入的 4 条');
    expect(markup).toContain('载入更早记录');
    expect(markup).toContain('1 条收藏尚未载入');
    const actions = renderToStaticMarkup(<MessageActionsSheet messageScope="one" assistant="codex" bookmarked
      message={sample} onClose={nothing} onBookmark={nothing} onReviewDraft={nothing} reviewTargets={['codex']} />);
    expect(actions).toContain('取消收藏');
    expect(actions).toContain('建立待办');
    expect(actions).not.toContain('选段交给其他助手复核');
  });
});
