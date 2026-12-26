import { afterEach, describe, expect, it, vi } from 'vitest';
import { arrivalKind, bubbleOffset, chatMotionEnabled, chatTail, composerOrigin, copilotTail } from '../src/components/chatMotion';
import type { RemoteMessage } from '../src/types/protocol';

const now = 1700000000000;
const start = { x: 200, y: 600, time: now - 80 };
const user: RemoteMessage = {
  id: 'local_a', threadId: 'abc', turnId: 't1', role: 'user', content: 'sample', status: 'complete',
  deliveryState: 'sending', timestampSource: 'live', createdAt: now,
};
const assistant: RemoteMessage = {
  id: 'answer', threadId: 'abc', turnId: 't1', role: 'assistant', content: 'reply', status: 'streaming',
  timestampSource: 'live', createdAt: now,
};

describe('conversation feedback', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('uses a fresh submission origin, never a restored pending or unconfirmed item', () => {
    const current = chatTail(user);
    expect(arrivalKind(current, undefined, start, undefined, now)).toBe('outgoing');
    expect(arrivalKind(current, undefined, undefined, undefined, now)).toBeUndefined();
    expect(arrivalKind(current, undefined, start, undefined, now + 2000)).toBeUndefined();
    expect(arrivalKind(current, undefined, { ...start, time: now + 1 }, undefined, now + 2)).toBeUndefined();
    expect(arrivalKind(current, current, start, undefined, now)).toBeUndefined();
    for (const change of [{ id: 'remote' }, { deliveryState: 'unconfirmed' }, { timestampSource: 'item' },
      { status: 'failed' }, { asyncAnswerIds: ['q1'] }] as const) {
      expect(arrivalKind(chatTail({ ...user, ...change } as RemoteMessage), undefined, start, undefined, now)).toBeUndefined();
    }
  });

  it('reveals only the first live answer in a turn, excluding history, tools, commentary, and streaming edits', () => {
    const previous = chatTail(user);
    const first = chatTail(assistant);
    expect(arrivalKind(first, previous, undefined, undefined, now)).toBe('reply');
    expect(arrivalKind(first, undefined, undefined, undefined, now)).toBeUndefined();
    expect(arrivalKind(first, previous, undefined, undefined, now + 60000)).toBeUndefined();
    expect(arrivalKind(first, previous, undefined, 't1', now)).toBeUndefined();
    expect(arrivalKind(chatTail({ ...assistant, content: 'reply continued' }), first, undefined, undefined, now)).toBeUndefined();
    for (const change of [{ timestampSource: 'turn' }, { timestampSource: 'item' }, { content: '' }, { role: 'tool' },
      { status: 'failed' }, { assistantPhase: 'commentary' }] as const) {
      expect(arrivalKind(chatTail({ ...assistant, ...change }), previous, undefined, undefined, now)).toBeUndefined();
    }
  });

  it('requires a matching Copilot submission and its matching turn before the first response', () => {
    const turn = { id: 'one', response: '', state: 'running' };
    const sent = copilotTail(turn);
    const reply = copilotTail({ ...turn, response: 'first' });
    expect(arrivalKind(sent, undefined, { ...start, target: 'user:two' }, undefined, now)).toBeUndefined();
    expect(arrivalKind(sent, undefined, { ...start, target: 'user:one' }, undefined, now)).toBe('outgoing');
    expect(arrivalKind(reply, sent, undefined, undefined, now)).toBe('reply');
    expect(arrivalKind(reply, copilotTail({ ...turn, id: 'two' }), undefined, undefined, now)).toBeUndefined();
    expect(arrivalKind(reply, reply, undefined, undefined, now)).toBeUndefined();
  });

  it('caps travel for long messages and keyboard changes', () => {
    expect(bubbleOffset(start, { right: 700, bottom: -1200 })).toEqual({ x: -22, y: 24 });
    expect(bubbleOffset(start, { right: 100, bottom: 610 })).toEqual({ x: 0, y: 5 });
  });

  it('skips measurements with either motion limit', () => {
    const dataset = { motion: 'off' };
    const closest = vi.fn();
    vi.stubGlobal('document', { documentElement: { dataset } });
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
    expect(composerOrigin({ closest } as unknown as HTMLElement)).toBeUndefined();
    dataset.motion = 'on';
    expect(chatMotionEnabled()).toBe(true);
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
    expect(composerOrigin({ closest } as unknown as HTMLElement)).toBeUndefined();
    expect(closest).not.toHaveBeenCalled();
  });
});
