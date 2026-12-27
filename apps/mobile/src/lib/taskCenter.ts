import { epochMs, type HubItem, type HubPosition } from './conversationHub';
import type { AlertEvent } from './notificationCenter';
import type { RemoteMessage } from '../types/protocol';

export type TaskKind = NonNullable<HubPosition['task']>;
export const taskFilters = [
  ['pending', '待我处理'], ['active', '运行中'], ['issue', '有异常'],
  ['completed', '已完成'], ['later', '稍后'], ['star', '收藏'],
] as const;

export function lastAlerts(events: AlertEvent[]) {
  const map = new Map<string, AlertEvent>();
  for (const e of events) if (e.at > (map.get(e.threadId)?.at ?? 0)) map.set(e.threadId, e);
  return map;
}

export function taskState(row: HubItem, event?: AlertEvent, messages?: RemoteMessage[]): TaskKind | undefined {
  if (row.waiting) return row.issue ? 'issue' : 'pending';
  if (row.running) return 'active';
  if (row.assistant === 'copilot') return row.completedAt && row.completedAt >= row.at ? 'completed' : undefined;
  const last = messages?.at(-1);
  const at = Math.max(row.at, last ? epochMs(last.createdAt) : 0);
  if (event && event.at >= at) {
    if (event.kind === 'completed') return 'completed';
    if (['failed', 'compaction', 'quota', 'interrupted'].includes(event.kind)) return 'issue';
    return;
  }
  if (last?.role === 'assistant' && last.assistantPhase === 'final_answer' && last.status === 'complete' &&
      epochMs(last.completedAt || last.createdAt) >= row.at) return 'completed';
}

export function issueReason(row: HubItem, event?: AlertEvent) {
  if (row.reason) return row.reason;
  if (event && event.at >= row.at) {
    if (event.kind === 'quota') return '额度受限';
    if (event.kind === 'compaction') return '压缩失败';
    if (event.kind === 'interrupted') return '已中断';
  }
  return '执行异常';
}

// A missing start time is not the last activity. Keep unknown durations below confirmed ones.
export function runningOrder(a: HubItem, b: HubItem) {
  const start = (item: HubItem) => item.running && item.startedAt && item.startedAt > 0 ? item.startedAt : Infinity;
  return Number(b.running) - Number(a.running) || start(a) - start(b) || b.at - a.at;
}
