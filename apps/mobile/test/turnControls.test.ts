import { describe, expect, it } from 'vitest';
import { conversationControl, deliveryLabel, turnControls } from '../src/lib/threadControl';
import { normalizeThreadPayload } from '../src/hooks/remote-thread-state';
import type { RemoteMessage } from '../src/types/protocol';

const current = (owner?: string | null, status = 'inProgress') => normalizeThreadPayload({
  id: 'chat', desktopControlTurnId: owner, turns: [{ id: 'live', status, items: [] }],
}).thread!;
const both = { canSteer: true, canInterrupt: true };
const neither = { canSteer: false, canInterrupt: false };
const state = { ...both, running: true, connected: true, readOnly: false };
const detached = { sharedDetached: true, sharedTurnId: 'live' };
describe('turn-scoped controls', () => {
  it('requires a matching live IPC owner on new hosts, even on a healthy connection', () => {
    const exact = current('live');
    expect(turnControls(exact, 'live', true, true, true, false)).toEqual(both);
    expect(conversationControl(exact, 'live', state).label).toContain('桌面直连');
    for (const th of [current('other'), current('live', 'completed'), current(null)]) {
      expect(th.desktopControlTurnId).toBeNull();
      expect(turnControls(th, 'live', true, true, true, true)).toEqual(neither);
    }
    expect(turnControls(exact, 'next', true, true, true, true)).toEqual(neither);
    expect(turnControls(exact, undefined, true, true, true, true)).toEqual(neither);
    expect(turnControls(exact, 'live', true, true, false, true)).toEqual(neither);
    expect(turnControls(current(), 'live', true, true, true, true)).toEqual(both);
  });
  it('keeps the original detached stop and never borrows a later turn', () => {
    expect(turnControls(detached, 'live', true, true, false, false)).toEqual({ canSteer: false, canInterrupt: true });
    expect(turnControls(detached, 'new', true, true, true, true)).toEqual(neither);
    expect(turnControls(detached, 'live', false, true, true, true)).toEqual(neither);
    expect(conversationControl(detached, 'live', { ...state, loginPending: true, canSteer: false })).toMatchObject({
      label: '原窗口已断开 · 仅可停止', blocked: true,
    });
    expect(conversationControl(detached, 'live', { ...state, connected: false }).label).toContain('仅查看历史');
  });
  it('does not need the old IPC for a confirmed shared or mobile turn', () => {
    const shared = { sharedTurnId: 'live' };
    expect(turnControls(shared, 'live', true, true, false, false)).toEqual(both);
    expect(conversationControl(shared, 'live', state)).toMatchObject({ label: '桌面共享 · 可引导、停止', blocked: false });
    expect(turnControls({ mobileManaged: true, mobileRuntimeActive: true }, 'live', true, true, false, true)).toEqual(both);
    expect(turnControls({ mobileManaged: true }, 'live', true, true, true, true)).toEqual(neither);
  });
  it('preserves queueing when only steering is unavailable, blocks changes while checking login or offline', () => {
    expect(conversationControl({}, 'live', { ...state, ...neither })).toMatchObject({ label: '本轮仅查看 · 可排队', blocked: false });
    expect(conversationControl({}, 'live', { ...state, ...neither, unavailable: true })).toMatchObject({ blocked: true, tone: 'error' });
    expect(conversationControl({}, 'live', { ...state, loginPending: true })).toMatchObject({ blocked: true, label: '核对新账号 · 可停止本轮' });
    expect(conversationControl({ mobileManaged: true, mobileRuntimeActive: true }, 'live', { ...state, loginPending: true }))
      .toMatchObject({ blocked: true, steerOnly: true });
    expect(conversationControl({}, 'live', { ...state, readOnly: true }).blocked).toBe(true);
    expect(conversationControl({ assistant: 'antigravity' }, 'live', { ...state, loginPending: true }).blocked).toBe(false);
  });
});

it('distinguishes upload, dispatch, actual receipt, live execution and ambiguity without marking old messages', () => {
  const msg: RemoteMessage = { id: 'local_1', role: 'user', threadId: 'chat', turnId: 'a', status: 'complete', createdAt: 1, content: 'go' };
  expect(deliveryLabel({ ...msg, deliveryState: 'uploading' })).toBe('上传附件中');
  expect(deliveryLabel({ ...msg, deliveryState: 'sending' }, true)).toBe('发送中');
  expect(deliveryLabel({ ...msg, deliveryState: 'unconfirmed' }, true)).toBe('送达待确认');
  expect(deliveryLabel(msg, true)).toBeUndefined();
  expect(deliveryLabel({ ...msg, deliveryAcknowledged: true })).toBe('电脑已接收');
  expect(deliveryLabel({ ...msg, deliveryAcknowledged: true }, true)).toBe('执行中');
  expect(deliveryLabel({ ...msg, id: 'host' }, true)).toBe('执行中');
  expect(deliveryLabel({ ...msg, id: 'host' })).toBeUndefined();
  expect(deliveryLabel({ ...msg, status: 'failed', deliveryAcknowledged: true }, true)).toBeUndefined();
});
