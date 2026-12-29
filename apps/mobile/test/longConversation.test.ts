import { describe, expect, it } from 'vitest';
import { createConversationView, groupConversationMessages, resolveConversationEntryAgentNames } from '../src/components/ConversationScreen';
import { processPage, PROCESS_PAGE_SIZE } from '../src/components/ProcessWindow';
import { applyPendingMessageDeltas, createSelectedMessagesSelector, orderConversationTurns } from '../src/hooks/remote-message-sync';
import type { RemoteMessage, RemoteThread } from '../src/types/protocol';

const history = (count: number): RemoteMessage[] => Array.from({ length: count }, (_, i) => ({
  id: 'm' + i, threadId: 't', turnId: 'r' + Math.floor(i / 4), createdAt: i,
  role: i % 4 === 0 ? 'user' : i % 4 === 3 ? 'assistant' : 'tool',
  status: i === count - 1 ? 'streaming' : 'complete', content: 'text' + i,
}));
const update = (i: number) => ({ itemId: 'm' + i, threadId: 't', role: 'assistant' as const, turnId: 'r' + Math.floor(i / 4), createdAt: i, delta: '!' });

describe('long conversation projection and streaming', () => {
  it('equals complete ordering through late arrivals, prepends, interleaved replay, question answers, agent changes and switching threads', () => {
    const view = createConversationView();
    const full = (rows: RemoteMessage[], agents: RemoteThread[] = []) =>
      resolveConversationEntryAgentNames(groupConversationMessages(orderConversationTurns(rows), 'r39'), agents);
    const rows = history(160);
    rows[2] = { ...rows[2]!, itemType: 'collabAgentToolCall', detail: { receiverThreadIds: ['child'] } };
    const agents = [{ id: 'child', agentNickname: 'One', state: 'running' }] as RemoteThread[];
    const a = view(rows, 'r39', agents);
    expect(a).toEqual(full(rows, agents));
    const next = applyPendingMessageDeltas({ t: rows }, [update(159)]).t!;
    const b = view(next, 'r39', agents);
    expect(b).toEqual(full(next, agents));
    expect(b[0]).toBe(a[0]);
    expect(b.at(-1)).not.toBe(a.at(-1));
    const prepend = { ...rows[0]!, id: 'old', turnId: 'r-old' };
    const answer = { ...next[0]!, id: 'answer', turnId: 'r39', asyncAnswerIds: ['q'] };
    const edited = next.map((row, i) => i === 22 ? { ...row, content: 'revised' } : row);
    const other = next.map(m => ({ ...m, threadId: 'other' }));
    for (const sample of [[prepend, ...next], edited, [...edited, answer], [...next, { ...next[0]!, id: 'late' }],
        other, next.slice(0, 32), next, [...next, { ...answer, turnId: undefined }]]) {
      expect(view(sample, 'r39', agents)).toEqual(full(sample, agents));
    }
    const renamed = [{ ...agents[0]!, agentNickname: 'Two', state: 'idle' as const }];
    expect(view(next, 'r39', renamed)).toEqual(full(next, renamed));
  });
  it('preserves the last duplicate index for small and large batches and ignores stale deltas', () => {
    const rows = history(120);
    const before = { t: [rows.at(-1)!, ...rows] };
    expect(applyPendingMessageDeltas(before, [update(1)])).toBe(before);
    for (const count of [1, 3, 4, 12]) {
      const result = applyPendingMessageDeltas(before, Array.from({ length: count }, () => update(119)));
      expect(result.t![0]).toBe(before.t[0]);
      expect(result.t!.at(-1)!.content).toBe('text119' + '!'.repeat(count));
    }
    expect(before.t.at(-1)!.content).toBe('text119');
    const clean = applyPendingMessageDeltas({ t: [...rows, { ...rows[1]!, threadId: 'x' }] }, [update(1)]);
    expect(clean.t).toEqual(rows);
  });
  it('uses the full selector for ownership changes and correlations, including same-length replacements', () => {
    const select = createSelectedMessagesSelector();
    const rows = history(120);
    const source = select('t', { t: rows }, {});
    const fresh = [...rows];
    fresh[119] = { ...fresh[119]!, timestampSource: 'turn' };
    const updated = select('t', { t: fresh }, {});
    expect(updated[0]).toBe(source[0]);
    expect(updated[119]!.timestampSource).toBe('turn');
    const duplicate = [...fresh];
    duplicate[2] = { ...duplicate[1]!, content: 'merged' };
    for (const next of [duplicate, fresh, fresh.map((m, i) => i === 8 ? { ...m, threadId: 'foreign' } : m),
        rows.map((m, i) => (i === 0 || i === 4) ? { ...m, detail: { clientId: 'same' } } : m)]) {
      expect(select('t', { t: next }, {})).toEqual(createSelectedMessagesSelector()('t', { t: next }, {}));
    }
  });
});

describe('process record window', () => {
  it('bounds very long process groups, reveals explicit targets and keeps the old page when earlier records arrive', () => {
    const rows = history(401);
    expect(processPage(rows)).toEqual({ start: 361, end: 401 });
    const saved = rows[361]!.id;
    const target = processPage(rows, saved, rows[9]!.id);
    expect(target.start).toBeLessThanOrEqual(9);
    expect(target.end).toBeGreaterThan(9);
    expect(target.end - target.start).toBe(PROCESS_PAGE_SIZE);
    expect(processPage([{ ...rows[0]!, id: 'older' }, ...rows], saved)).toEqual({ start: 362, end: 402 });
    expect(processPage(rows.slice(0, 40), 'm4')).toEqual({ start: 0, end: 40 });
  });
  it('covers each earlier page once even when there is only one past record', () => {
    for (const n of [41, 79, 80, 81, 345]) {
      const rows = history(n);
      let page = processPage(rows);
      const visited: RemoteMessage[] = [];
      for (let i = 0; i < n; i++) {
        visited.unshift(...rows.slice(page.start, page.end));
        if (!page.start) break;
        page = processPage(rows, rows[Math.max(0, page.start - PROCESS_PAGE_SIZE)]!.id, undefined, rows[page.start]!.id);
      }
      expect(visited).toEqual(rows);
    }
  });
});
