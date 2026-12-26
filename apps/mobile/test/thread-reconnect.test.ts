import { describe, expect, it } from 'vitest';
import { ThreadReconnect, deltaAction } from '../src/hooks/thread-reconnect';
import { approvalResponse, normalizeApproval, staleApprovalWireIds } from '../src/hooks/remote-approval-state';
import { approvalKey } from '../src/lib/attention';

describe('desktop reconnection', () => {
  it('waits for one reset and one confirmed list before opening a selected thread', () => {
    const state = new ThreadReconnect();
    const start = state.begin('A');
    expect(start.type).toBe('sync.resume');
    const list = state.afterReset('A');
    expect(state.replayed(start.requestId)).toBeUndefined();
    expect(state.finish('other', 'A')).toBeNull();
    expect(state.finish(list.requestId, 'A')).toBe('A');
    expect(state.finish(list.requestId, 'A')).toBeNull();
  });

  it('does not reopen a removed or manually switched conversation', () => {
    const state = new ThreadReconnect();
    const start = state.begin('A', 'epoch', 10);
    state.remove('A');
    const list = state.replayed(start.requestId, 11)!;
    expect(list).toMatchObject({ type: 'threads.sync', knownVersion: 11 });
    expect(state.finish(list.requestId, 'A')).toBeNull();
    expect(state.wasRemoved('A')).toBe(true);
    state.observe([{id:'A'}]);
    expect(state.wasRemoved('A')).toBe(false);
    const legacy = state.list('A', undefined, true);
    expect(legacy.type).toBe('threads.list');
    state.cancelOpen();
    expect(state.finish(legacy.requestId, 'A')).toBeNull();
  });

  it('coalesces version gaps during replay and never overrides newer navigation', () => {
    const state = new ThreadReconnect();
    const resume = state.begin('A', 'version', 1);
    expect(state.recoverGap()).toBeUndefined();
    const first = state.replayed(resume.requestId, 2)!;
    expect(state.recoverGap()).toBeUndefined();
    const next = state.recoverGap(first.requestId)!;
    expect(state.finish(first.requestId, 'A')).toBeNull();
    expect(state.finish(next.requestId, 'A')).toBe('A');
    state.begin('A');
    state.cancelOpen();
    const reset = state.afterReset('B');
    expect(state.finish(reset.requestId, 'B')).toBeNull();
  });

  it('accepts a live delta once, ignores its duplicate ack, and recovers version gaps', () => {
    expect(deltaAction(10, 10, 11)).toBe('apply');
    expect(deltaAction(11, 10, 11)).toBe('duplicate');
    expect(deltaAction(11, 12, 13)).toBe('resync');
    expect(deltaAction(undefined, 12, 13)).toBe('ignore');
  });
});

describe('approval identity', () => {
  it('scopes decisions to a single conversation and turn even when wire IDs look identical', () => {
    const card = { method: 'item/commandExecution/requestApproval', title: 'Review', availableDecisions: [] };
    const a = normalizeApproval({ ...card, requestId: 7, threadId: 'A' });
    const b = normalizeApproval({ ...card, requestId: '7', threadId: 'B', turnId: 'old' });
    const newer = normalizeApproval({ ...card, requestId: '7', threadId: 'B', turnId: 'new' });
    expect(a.id).not.toBe(b.id);
    expect(staleApprovalWireIds([a, b], [a])).toEqual(['7']);
    expect(approvalResponse([a, b], b.id, 'decline', 'respond')).toMatchObject({
      approvalRequestId:'7', scope:{ method: card.method, threadId:'B', turnId:'old' },
    });
    expect(approvalResponse([a, newer], b.id, 'decline', 'late')).toBeUndefined();
    expect([7,'7','~7','desktop:thread:7'].map(approvalKey)).toEqual(['7','~7','~~7','desktop:thread:7']);
  });
});
