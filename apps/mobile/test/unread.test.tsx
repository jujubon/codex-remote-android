import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { applyCenterCommand, emptyCenter, type NotificationSnapshot } from '../src/lib/notificationCenter';
import { withUnread } from '../src/lib/unread';
import { UnreadBadge } from '../src/components/UnreadBadge';
import { hubItems } from '../src/lib/conversationHub';
import type { RemoteThread } from '../src/types/protocol';

const threads = ['a', 'b'].map(id => ({ id, unread: 0, title: id, cwd: '', preview: '', updatedAt: 1 })) as RemoteThread[];
describe('conversation counters', () => {
  it('counts silent replies once across replays and keeps unread updates past the read receipt', () => {
    let log: NotificationSnapshot = applyCenterCommand(emptyCenter, { action: 'set', threadId: 'a', mode: 'mute' }, 1);
    for (const [threadId, id, at] of [['a', 1, 10], ['a', 1, 11], ['a', 2, 12], ['b', 1, 13], ['global', 3, 14]] as const) {
      log = applyCenterCommand(log, { action: 'record', threadId, id, kind: 'completed' }, at);
    }
    const rows = withUnread(threads, log.events);
    expect(rows.map(row => row.unread)).toEqual([2, 1]);
    expect(hubItems(rows, {}, undefined, true).find(t => t.id === 'a')?.unread).toBe(2);
    log = applyCenterCommand(log, { action: 'read', threadId: 'a', through: 11 }, 17);
    expect(withUnread(rows, log.events).map(t => t.unread)).toEqual([1, 1]);
    log = applyCenterCommand(log, { action: 'read', threadId: 'a', through: 17 }, 18);
    expect(withUnread(rows, log.events).map(t => t.unread)).toEqual([0, 1]);
    expect(withUnread(rows, []).map(t => t.unread)).toEqual([0, 0]);
    expect(threads[0].unread).toBe(0);
  });
  it('hides zero and keeps an exact accessible count above the cap', () => {
    expect(renderToStaticMarkup(<UnreadBadge count={0} />)).toBe('');
    expect(renderToStaticMarkup(<UnreadBadge count={1} />)).toContain('1 条未读');
    const html = renderToStaticMarkup(<UnreadBadge count={117} />);
    expect(html).toContain('99+');
    expect(html).toContain('117 条未读');
  });
});
