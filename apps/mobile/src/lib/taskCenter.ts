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
  if (row.assistant === 'copilot') return;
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
