import { describe, expect, it } from 'vitest';
import { unreadThrough } from '../src/hooks/useVisibleNotifications';
import { applyCenterCommand, type AlertEvent } from '../src/lib/notificationCenter';

const events: AlertEvent[] = [
  { threadId: 'B', id: 1, kind: 'input', at: 500, read: false },
  { threadId: 'A', id: 4, kind: 'completed', at: 440, read: true },
  { threadId: 'A', id: 3, kind: 'completed', at: 400, read: false },
  { threadId: 'A', id: 1, kind: 'approval', at: 300, read: false },
  { threadId: 'A', id: 2, kind: 'input', at: 200, read: false },
];

describe('conversation notification receipts', () => {
  it('does not use the global newest notification as the cutoff', () => {
    expect(unreadThrough(events, 'A', 350)).toBe(300);
    expect(unreadThrough(events, 'A', Infinity)).toBe(400);
    expect(unreadThrough(events, 'B', 350)).toBe(0);
    expect(unreadThrough(events, '', Infinity)).toBe(0);
    expect(unreadThrough(events, 'global', Infinity)).toBe(0);
    expect(unreadThrough([], 'A', Infinity)).toBe(0);
  });

  it('keeps incoming events unread while reading history and clears them on catching up', () => {
    const opened = applyCenterCommand({ events, preferences: [] }, {
      action: 'read', threadId: 'A', through: unreadThrough(events, 'A', 300),
    }, 510);
    expect(opened.events.filter(e => !e.read).map(e => e.at)).toEqual([500, 400]);
    expect(unreadThrough(opened.events, 'A', 300)).toBe(0);
    const latest = applyCenterCommand(opened, {
      action: 'read', threadId: 'A', through: unreadThrough(opened.events, 'A', Infinity),
    }, 530);
    expect(latest.events.filter(e => !e.read).map(e => e.threadId)).toEqual(['B']);
    expect(latest.events).toHaveLength(events.length);
    expect(unreadThrough(latest.events, 'A', Infinity)).toBe(0);
  });
});
