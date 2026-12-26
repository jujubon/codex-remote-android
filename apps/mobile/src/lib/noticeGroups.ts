import type { AlertEvent } from './notificationCenter';

// Keep one summary per thread. Its latest matching event decides the day.
export function noticeGroups(events: AlertEvent[], unreadOnly: boolean, now = new Date()) {
  const grouped = new Map<string, AlertEvent[]>();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const day = (at: number) => {
    const date = new Date(at);
    return date.toDateString() === now.toDateString() ? '今天'
      : date.toDateString() === yesterday.toDateString() ? '昨天'
      : (date.getMonth() + 1) + '月' + date.getDate() + '日';
  };
  for (const event of [...events].sort((a, b) => b.at - a.at)) {
    if (unreadOnly && event.read) continue;
    const existing = grouped.get(event.threadId);
    if (existing) existing.push(event);
    else grouped.set(event.threadId, [event]);
  }
  return [...grouped].map(([id, entries]) => ({ id, entries, day: day(entries[0]!.at) }));
}
