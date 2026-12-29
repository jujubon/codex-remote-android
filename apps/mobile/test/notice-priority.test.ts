import { expect, it } from 'vitest';
import { noticeCategory, prioritizedNotices } from '../src/lib/noticeGroups';
import type { AlertEvent, EventKind } from '../src/lib/notificationCenter';

const item = (threadId: string, kind: EventKind, at: number, read = false): AlertEvent => ({ threadId, kind, id: at, at, read });
const visible = new Map([['live', {}], ['done', {}], ['issue', {}]]);

it('ranks an actual pending item before unread issues and normal results without discarding newer events', () => {
  const rows = [item('done', 'completed', 800), item('live', 'completed', 900), item('issue', 'completed', 801),
    item('issue', 'failed', 400), item('live', 'approval', 300), item('gone', 'approval', 500)];
  const groups = prioritizedNotices(rows, false, {
    live: { kind: 'approval', handling: 'desktop' }, gone: { kind: 'approval' },
  }, visible);
  expect(groups.map(g => g.id)).toEqual(['live', 'issue', 'done', 'gone']);
  expect(groups[0]).toMatchObject({ desktop: true, heading: '待处理对话', preview: { kind: 'approval' } });
  expect(groups[1]).toMatchObject({ priority: 1, preview: { kind: 'failed' } });
  expect(groups.at(-1)?.priority).toBe(2);
  expect(groups[0]!.entries.map(e => e.id)).toEqual([900, 300]);
  expect(groups.flatMap(g => g.entries)).toHaveLength(rows.length);
});

it('never promotes a resolved, filtered or unrelated request solely from history', () => {
  const events = [item('live', 'approval', 10, true), item('live', 'completed', 20), item('live', 'failed', 1, true)];
  expect(prioritizedNotices(events, false, {}, visible)[0]?.priority).toBe(2);
  expect(prioritizedNotices(events, true, { live: { kind: 'approval' } }, visible)[0]?.priority).toBe(2);
  expect(prioritizedNotices(events, false, { live: { kind: 'input' } }, visible)[0]?.priority).toBe(2);
});

it('summarizes only consecutive recent successes of one read state and keeps the individual journal', () => {
  const events = [item('done', 'completed', 800_000), item('done', 'completed', 799_000), item('done', 'completed', 798_000, true),
    item('done', 'completed', 300_000), item('issue', 'completed', 799_999)];
  const groups = prioritizedNotices(events, false, {}, visible);
  expect(groups.map(g => g.streak)).toEqual([2, 1]);
  expect(groups[0]!.entries).toHaveLength(4);
  expect(prioritizedNotices(events, true, {}, visible)[0]?.streak).toBe(2);
  expect(prioritizedNotices([...events, item('done', 'interrupted', 799_500, true)], false, {}, visible)[0]?.streak).toBe(1);
});

it('classifies all notification types without hiding interruptions', () => {
  for (const kind of ['approval', 'input', 'queue'] as const) expect(noticeCategory(kind)).toBe('action');
  for (const kind of ['quota', 'compaction', 'failed', 'interrupted'] as const) expect(noticeCategory(kind)).toBe('issue');
  expect(noticeCategory('completed')).toBe('result');
});
