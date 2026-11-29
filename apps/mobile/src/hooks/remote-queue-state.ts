import { type PromptQueueItem } from '../types/protocol';

export function dedupeQueueItems(items: PromptQueueItem[]): PromptQueueItem[] {
  const byClientId = new Map<string, PromptQueueItem>();
  for (const item of items) byClientId.set(`${item.threadId}:${item.clientUserMessageId}`, item);
  return [...byClientId.values()].sort((a, b) => a.createdAt - b.createdAt);
}
