import { useEffect, type RefObject } from 'react';
import type { AlertEvent, NotificationCenterStore } from '../lib/notificationCenter';

export interface NotificationView {
  threadId: string;
  enteredAt: number;
  store: NotificationCenterStore;
  events: AlertEvent[];
}

// Opening a conversation reads the existing group. While it stays open,
// only follow newer events when the reader has reached the live edge.
export function unreadThrough(events: AlertEvent[], threadId: string, limit: number) {
  let through = 0;
  if (threadId && threadId !== 'global') {
    for (const event of events) {
      if (event.threadId === threadId && !event.read && event.at <= limit) through = Math.max(through, event.at);
    }
  }
  return through;
}

export function useVisibleNotifications(view: NotificationView | undefined, threadId: string,
  stream: RefObject<HTMLElement | null>, following: RefObject<boolean>, blocked: boolean, frozen: boolean) {
  const store = view?.threadId === threadId ? view.store : undefined;
  const events = view?.events;
  const enteredAt = view?.enteredAt;
  useEffect(() => {
    if (!store || !events || blocked || !unreadThrough(events, threadId, Infinity)) return;
    const element = stream.current;
    if (!element) return;
    let frame = 0;
    let pending = false;
    const check = () => {
      frame = 0;
      if (pending || document.hidden || !document.hasFocus() || document.querySelector('dialog[open]')
        || !element.isConnected || !element.clientHeight || !element.getClientRects().length) return;
      const latest = !frozen && following.current && element.scrollHeight - element.scrollTop - element.clientHeight <= 3;
      const through = unreadThrough(events, threadId, latest ? Infinity : enteredAt ?? 0);
      if (!through) return;
      pending = true;
      void store.send({ action: 'read', threadId, through }).catch(() => { pending = false; });
    };
    const schedule = () => {
      if (!frame && !pending && !document.hidden) frame = window.requestAnimationFrame(check);
    };
    schedule();
    window.addEventListener('focus', schedule);
    document.addEventListener('visibilitychange', schedule);
    document.addEventListener('close', schedule, true);
    element.addEventListener('scroll', schedule, { passive: true });
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('focus', schedule);
      document.removeEventListener('visibilitychange', schedule);
      document.removeEventListener('close', schedule, true);
      element.removeEventListener('scroll', schedule);
    };
  }, [store, events, threadId, enteredAt, blocked, frozen, stream, following]);
}
