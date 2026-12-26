import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { useQuestionFeedback } from '../src/hooks/useQuestionFeedback';
import { AsyncQuestionCard } from '../src/components/ApprovalCard';
import type { RemoteMessage } from '../src/types/protocol';
import { questionGroups, questionKey } from '../src/lib/asyncQuestions';
import { inspectQuestions, latestQuestionTurn, openQuestionGroups, QuestionReplies, type QuestionOutcomes } from '../src/lib/questionReplies';

const ask: RemoteMessage = { id: 'ask', role: 'assistant', threadId: 'thread', turnId: 'original', content: 'Choose',
  detail: { id: 'call', questions: [{ title: 'Choice', options: ['A', 'B'] }, { title: 'Other', options: ['X', 'Y'] }] },
  status: 'complete', createdAt: 1 };
const group = questionGroups([ask])[0]!;
const answers = { [group[0].id]: 'B', [group[1].id]: 'custom' };
const custom = { [group[1].id]: true };
const reply: RemoteMessage = { id: 'reply', role: 'user', content: 'B', threadId: 'thread', turnId: 'later',
  asyncAnswerIds: [group[0].id], status: 'complete', createdAt: 2 };

function setup() {
  let state: QuestionOutcomes = new Map();
  const reload = vi.fn((_thread: string, _id: string) => true);
  const book = new QuestionReplies(value => { state = value; }, reload);
  const start = (onlyCheck = false) => book.begin('thread', group, answers, custom, [ask], 'original', onlyCheck);
  const states = () => group.map(q => state.get(questionKey(q))?.state);
  const html = () => renderToStaticMarkup(<AsyncQuestionCard questions={group} disabled={false} outcomes={state} onAnswer={() => undefined} />);
  const latestRead = () => reload.mock.calls.at(-1)![1];
  return { book, bookState: () => state, reload, start, states, html, latestRead, open: () => openQuestionGroups([ask], state) };
}

describe('asynchronous option answer confirmation', () => {
  it('sends only once while pending and does not accept a late reply from a previous request', () => {
    const { book, start, states, reload, latestRead } = setup();
    const first = start()!;
    expect(start()).toBeUndefined();
    expect(book.matches(first, 'other')).toBe(false);
    book.reject(first, 'thread', 'question_unverified');
    book.finish(first, false);
    expect(start()).toBeUndefined();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(book.checked(latestRead(), 'other', [ask])).toBe(false);
    expect(states()).toEqual(['checking', 'checking']);
    expect(book.checked(latestRead(), 'thread', [ask], 'original')).toBe(true);
    expect(states()).toEqual(['retry', 'retry']);
    const second = start()!;
    expect(second).not.toBe(first);
    book.finish(first, true);
    expect(states()).toEqual(['sending', 'sending']);
    book.finish(second, true);
    expect(states()).toEqual(['answered', 'answered']);
    expect(start()).toBeUndefined();
  });

  it.each([['question_expired', 'expired'], ['question_already_answered', 'answered']])(
    'closes the original group only on %s, even when the refresh misses its history', (code, status) => {
      const { book, start, states, latestRead, open } = setup();
      const id = start()!;
      book.reject(id, 'thread', code);
      book.finish(id, false);
      expect(open()).toEqual([]);
      book.checked(latestRead(), 'thread', []);
      expect(states()).toEqual([status, status]);
    });

  it('preserves choices and manual text through older-server errors, reconnect and a partial answer', () => {
    const { book, start, states, latestRead, html, reload, open } = setup();
    const id = start()!;
    book.reject(id, undefined, 'desktop_send_failed');
    book.finish(id, false);
    book.disconnect();
    expect(states()).toEqual(['unverified', 'unverified']);
    expect(html()).toContain('aria-pressed="true"');
    expect(html()).toContain('value="custom"');
    expect(html()).toContain('重新核对');
    book.resume('another');
    expect(reload).toHaveBeenCalledTimes(1);
    book.resume('thread');
    expect(reload).toHaveBeenCalledTimes(2);
    book.checked(latestRead(), 'thread', [ask, reply], 'original');
    expect(states()).toEqual(['answered', 'retry']);
    expect(open()).toEqual([[group[1]]]);
    expect(html()).toContain('重试提交');
  });

  it('does not send in response to a refresh or treat missing evidence as expiry', () => {
    const { book, start, states, latestRead, reload } = setup();
    expect(start(true)).toBeUndefined();
    book.checked(latestRead(), 'thread', [{ ...ask, threadId: 'other' }], 'later');
    expect(states()).toEqual(['unverified', 'unverified']);
    expect(start(true)).toBeUndefined();
    expect(reload).toHaveBeenCalledTimes(2);
    book.checked(latestRead(), 'thread', [ask], 'original');
    expect(states()).toEqual(['retry', 'retry']);
  });

  it('rejects cross-thread or changed questions and ignores compaction-only maintenance turns', () => {
    const { book } = setup();
    expect(book.begin('other', group, answers, custom, [ask])).toBeUndefined();
    const changed = { ...ask, detail: { id: 'call', questions: [{ title: 'Revised?', options: ['A', 'B'] }] } };
    expect(inspectQuestions(group, [changed])).toEqual(['expired', 'unverified']);
    const turns = [{ id: 'original' }, { id: 'compaction', items: [{ type: 'contextCompaction' }] }];
    expect(latestQuestionTurn('thread', turns)).toBe('original');
    expect(inspectQuestions(group, [ask], latestQuestionTurn('thread', turns))).toEqual(['retry', 'retry']);
    expect(inspectQuestions(group, [ask], latestQuestionTurn('thread', [...turns, { id: 'new' }]))).toEqual(['expired', 'expired']);
  });

  it('does not hide the same ID from a different thread or turn', () => {
    const other = { ...ask, threadId: 'other' };
    const newer = { ...ask, turnId: 'new' };
    const pending = questionGroups([ask, other, { ...reply, turnId: 'original' }, newer]);
    expect(pending.map(items => items.length)).toEqual([1, 2, 2]);
    expect(questionGroups([ask, { ...reply, id: 'local_pending' }])[0]).toHaveLength(2);
  });

  it('retires an old card only when a later user turn is present on the same server page', () => {
    const { book, states, open, reload, bookState } = setup();
    const later: RemoteMessage = { ...reply, itemType: 'userMessage', content: 'Continue', asyncAnswerIds: undefined };
    const newer = { ...ask, turnId: later.turnId, id: 'new-card' };
    for (const page of [
      [], [ask], [later], [later, ask], [ask, reply], [ask, { ...later, turnId: ask.turnId }],
      [ask, { ...later, threadId: 'unrelated' }], [ask, { ...later, id: 'local_pending' }],
      [ask, { ...later, status: 'failed' as const }], [ask, { ...later, turnId: 'turn_1' }],
      [ask, { ...later, role: 'system' as const, itemType: 'contextCompaction' }],
    ]) book.observeHistory('thread', page);
    expect(open()).toEqual([group]);
    book.observeHistory('thread', [ask, later, newer]);
    expect(open()).toEqual([]);
    expect(states()).toEqual(['expired', 'expired']);
    expect(openQuestionGroups([ask, later, newer], bookState())).toEqual(questionGroups([newer]));
    book.disconnect();
    book.resume('thread');
    expect(reload).not.toHaveBeenCalled();
    expect(open()).toEqual([]);
    book.reset();
    expect(open()).toEqual([group]);
  });

  it('does not replace a pending receipt, an incomplete check or a confirmed answer with a history inference', () => {
    const { book, start, states, latestRead } = setup();
    const page: RemoteMessage[] = [ask, { ...reply, itemType: 'userMessage', asyncAnswerIds: undefined }];
    const id = start()!;
    book.observeHistory('thread', page);
    expect(states()).toEqual(['sending', 'sending']);
    book.finish(id, false);
    book.observeHistory('thread', page);
    expect(states()).toEqual(['checking', 'checking']);
    book.checked(latestRead(), 'thread', []);
    book.observeHistory('thread', page);
    expect(states()).toEqual(['unverified', 'unverified']);
    book.reset();
    book.finish(start()!, true);
    book.observeHistory('thread', page);
    expect(states()).toEqual(['answered', 'answered']);
  });

  it('never reconstructs a notice when entering a conversation with expired outcomes', () => {
    const { book, start, bookState } = setup();
    const id = start()!;
    book.reject(id, 'thread', 'question_expired');
    book.finish(id, false);
    book.disconnect();
    function Reopened() {
      const { showExpiry } = useQuestionFeedback('thread', bookState(), () => {});
      return <span>{showExpiry && 'expired'}</span>;
    }
    expect(renderToStaticMarkup(<Reopened />)).toBe('<span></span>');
    expect(renderToStaticMarkup(<Reopened />)).toBe('<span></span>');
  });
});
