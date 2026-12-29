import type { AlertEvent } from './notificationCenter';
import type { AttentionTarget } from './attention';

export const categories = { all: '全部类型', action: '审批、回答与队列', issue: '异常与中断', result: '正常完成' };
export type NoticeCategory = keyof typeof categories;

export function noticeCategory(kind: AlertEvent['kind']): Exclude<NoticeCategory, 'all'> {
  if (kind === 'approval' || kind === 'input' || kind === 'queue') return 'action';
  return kind === 'completed' ? 'result' : 'issue';
}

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

// Rank matching groups without reordering or deleting their individual events.
// A historical request is not proof that an approval is still outstanding.
export function prioritizedNotices(events: AlertEvent[], unreadOnly: boolean, attention: Record<string, AttentionTarget>,
  visible: ReadonlyMap<string, unknown>, now = new Date()) {
  return noticeGroups(events, unreadOnly, now).map(group => {
    const live = visible.has(group.id) ? attention[group.id] : undefined;
    const action = live && group.entries.find(e => e.kind === live.kind);
    const issue = group.entries.find(e => !e.read && noticeCategory(e.kind) === 'issue');
    const priority = action ? 0 : issue ? 1 : 2;
    const heading = action ? '待处理对话' : issue ? '有未读异常或中断' : group.day;
    const preview = action || issue || group.entries[0]!;
    let streak = 0;
    for (const item of group.entries) {
      if (item.kind !== 'completed' || item.read !== preview.read || preview.at - item.at > 5 * 60_000) break;
      streak++;
    }
    return { ...group, heading, priority, preview, streak: priority === 2 ? streak : 0,
      desktop: !!action && live?.handling === 'desktop' };
  }).sort((a, b) => a.priority - b.priority || b.preview.at - a.preview.at);
}
