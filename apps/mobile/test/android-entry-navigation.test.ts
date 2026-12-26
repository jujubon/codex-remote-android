import { afterEach, describe, expect, it, vi } from 'vitest';
import { AndroidEntryGate } from '../src/hooks/useAndroidEntryNavigation';

afterEach(() => vi.useRealTimers());

describe('Android notification entry during startup', () => {
  it('retains a thread tap before pairing loads and navigates with the hydrated callback only once', () => {
    const gate = new AndroidEntryGate();
    const before = vi.fn(), after = vi.fn();
    gate.update(false, before, '');
    gate.notification({ threadId: 'notification-A', action: 'openInput:question' });
    gate.update(false, before, 'pair');
    expect(before).not.toHaveBeenCalled();
    gate.update(true, after, 'pair');
    gate.update(true, after, 'pair');
    expect(after).toHaveBeenCalledExactlyOnceWith({
      kind: 'thread', id: 'notification-A', target: { kind: 'input', id: 'question' },
    });
  });

  it('waits for readiness on native pending actions and keeps only the latest destination', () => {
    const gate = new AndroidEntryGate();
    const open = vi.fn();
    gate.update(false, open, '');
    const pending = gate.pendingReceiver();
    gate.update(false, open, 'pair');
    pending({ threadId: 'older', nonce: 'one' });
    const mail = 'a'.repeat(64);
    gate.notification({ threadId: 'global', action: 'openMail:' + mail, nonce: 'two' });
    gate.notification({ threadId: 'older', nonce: 'one' });
    expect(open).not.toHaveBeenCalled();
    gate.update(true, open, 'pair');
    expect(open).toHaveBeenCalledExactlyOnceWith({ kind: 'mail', id: mail });
  });

  it('drops previous binding, in-flight and unpaired destinations when pairing changes', () => {
    const gate = new AndroidEntryGate();
    const open = vi.fn();
    gate.update(false, open, 'A');
    gate.notification({ threadId: 'queued-A', nonce: 'first' });
    const delayed = gate.pendingReceiver();
    gate.update(true, open, 'B');
    delayed({ threadId: 'late-A', nonce: 'late' });
    gate.notification({ threadId: 'queued-A', nonce: 'first' });
    gate.update(false, open, null);
    gate.notification({ threadId: 'unpaired' });
    gate.update(true, open, 'C');
    expect(open).not.toHaveBeenCalled();
    gate.notification({ threadId: 'new-C' });
    expect(open).toHaveBeenCalledExactlyOnceWith({ kind: 'thread', id: 'new-C', target: undefined });
  });

  it('explicitly unpaired startup discards tentative taps instead of opening them on the next pairing', () => {
    const gate = new AndroidEntryGate();
    const open = vi.fn();
    gate.update(false, open, '');
    gate.notification({ threadId: 'before-unpaired' });
    const delayed = gate.pendingReceiver();
    gate.update(false, open, null);
    gate.update(true, open, 'B');
    delayed({ threadId: 'pending-before-unpaired' });
    expect(open).not.toHaveBeenCalled();
  });

  it('opens training and todos immediately and never lets old remote taps overwrite them', () => {
    const gate = new AndroidEntryGate();
    const open = vi.fn();
    gate.update(false, open, 'pair');
    gate.notification({ threadId: 'queued' });
    const previous = gate.pendingReceiver();
    gate.notification({ personalTodoId: -1_000_000_012 });
    gate.notification({ trainingRest: true });
    gate.local({ kind: 'todos' });
    expect(open.mock.calls).toEqual([[{ kind: 'todos', id: -1_000_000_012 }], [{ kind: 'training' }], [{ kind: 'todos' }]]);
    gate.update(true, open, 'pair');
    previous({ threadId: 'stale' });
    expect(open).toHaveBeenCalledTimes(3);
  });

  it('coalesces legacy duplicate deliveries without dropping another target or a later intentional reopen', () => {
    vi.useFakeTimers();
    const gate = new AndroidEntryGate();
    const open = vi.fn();
    gate.update(true, open);
    const late = gate.pendingReceiver();
    const action = { threadId: 'one', action: 'openApproval:item' };
    gate.notification(action);
    gate.notification({ ...action, nonce: 'also-native' });
    late({ threadId: 'stale', nonce: 'previous' });
    gate.notification({ ...action, action: 'openApproval:other' });
    gate.notification({ ...action, nonce: 'also-native' });
    expect(open).toHaveBeenCalledTimes(2);
    expect(open.mock.lastCall?.[0].target.id).toBe('other');
    vi.advanceTimersByTime(1001);
    gate.notification({ ...action, action: 'openApproval:other' });
    expect(open).toHaveBeenCalledTimes(3);
  });
});
