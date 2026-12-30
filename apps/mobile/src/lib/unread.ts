import type { AlertEvent } from './notificationCenter';
import type { RemoteThread } from '../types/protocol';

// Foreground and Android share the deduplicated notification log. Never add
// cached counts to it or infer unread answers from the thread update time.
export function withUnread(threads: RemoteThread[], events: readonly AlertEvent[]) {
  const counts = new Map<string, number>();
  for (const event of events) {
    if (event.read || !event.threadId || event.threadId === 'global') continue;
    counts.set(event.threadId, (counts.get(event.threadId) ?? 0) + 1);
  }
  return threads.map(thread => {
    const unread = counts.get(thread.id) ?? 0;
    return unread === thread.unread ? thread : { ...thread, unread };
  });
}
