import { describe, expect, it } from 'vitest';
import { applyCenterCommand, emptyCenter, notificationId, notificationScope,
  type EventKind, type NotificationSnapshot } from '../src/lib/notificationCenter';

const event = (state: NotificationSnapshot, kind: EventKind, id = 1, threadId = 'thread', at = 1_000) =>
  applyCenterCommand(state, { action: 'record', threadId, kind, id }, at);

describe('per-conversation notification history', () => {
  it('shares the Android socket binding without saving the token or using a failover route', async () => {
    const config = { serverUrl: ' https://fixture.invalid ', pairingToken: 'test-token' };
    const scope = await notificationScope(config);
    expect(scope).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    expect(scope).not.toContain('test-token');
    expect(scope).toEqual(await notificationScope({ ...config, backupUrl: 'https://backup.invalid' }));
    expect(scope).not.toEqual(await notificationScope({ ...config, pairingToken: 'other' }));
    expect(notificationId('turn:fixture:one')).toBe(595066360);
  });

  it('merges native and foreground duplicates without remarking a read event', () => {
    const first = event(emptyCenter, 'input');
    const next = event(first, 'queue', 2, 'other', 1200);
    const read = applyCenterCommand(next, { action: 'read', threadId: 'thread', through: 1000 }, 1400);
    const duplicate = event(read, 'input', 1, 'thread', 1_500);
    expect(duplicate.events.map(item => [item.threadId, item.read])).toEqual([['other', false], ['thread', true]]);
    expect(applyCenterCommand(duplicate, { action: 'read', through: 1000 }, 2000).events[0].read).toBe(false);
    expect(event(duplicate, 'approval', 3).notify).toBe(true);
  });

  it('keeps muted results in the journal without replaying them after expiry', () => {
    const muted = applyCenterCommand(emptyCenter, { action: 'set', threadId: 'thread', mode: 'mute' }, 0);
    const result = event(muted, 'failed');
    expect(result.notify).toBe(false);
    expect(result.events).toHaveLength(1);
    expect(event(result, 'approval').notify).toBe(false);
    expect(event(result, 'completed', 1, 'other').notify).toBe(true);
    expect(event(result, 'failed', 1, 'thread', 3_600_001).notify).toBe(false);
    expect(event(result, 'completed', 2, 'thread', 3_600_001).notify).toBe(true);
  });

  it('only sends actionable alerts in pending mode and restores defaults on exactly the selected turn', () => {
    const pending = applyCenterCommand(emptyCenter, { action: 'set', mode: 'pending', threadId: 'thread' }, 0);
    for (const kind of ['approval', 'input', 'queue'] as const) expect(event(pending, kind).notify).toBe(true);
    for (const kind of ['completed', 'failed', 'interrupted', 'quota', 'compaction'] as const)
      expect(event(pending, kind).notify).toBe(false);
    const turn = applyCenterCommand(pending, { action: 'set', mode: 'turn', target: 8, threadId: 'thread' }, 0);
    const old = event(turn, 'completed', 7);
    expect(old.notify).toBe(false);
    expect(event(old, 'input', 8).notify).toBe(false);
    const match = event(old, 'interrupted', 8);
    expect(match.notify).toBe(true);
    expect(match.preferences).toEqual([]);
    expect(event(match, 'approval').notify).toBe(true);
  });

  it('limits the stored record count and discards expired records', () => {
    let state = emptyCenter;
    for (let i = 1; i <= 155; i++) state = event(state, 'completed', i);
    expect(state.events).toHaveLength(150);
    expect(state.events.at(-1)?.id).toBe(6);
    expect(applyCenterCommand(state, { action: 'snapshot' }, 15 * 86_400_000).events).toEqual([]);
  });
});
