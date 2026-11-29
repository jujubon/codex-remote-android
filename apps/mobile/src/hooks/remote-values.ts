import { type RemoteThread } from '../types/protocol';

export type UnknownRecord = Record<string, unknown>;

export function record(value: unknown): UnknownRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as UnknownRecord) : null;
}

export function stringValue(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === 'string' && value.length > 0);
}

export function explicitThreadOwner(value: unknown): string | undefined {
  const data = record(value);
  return stringValue(data?.threadId, data?.conversationId, data?.ownerThreadId, data?.ownerConversationId);
}

export function parsedTimestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value < 10_000_000_000 ? value * 1000 : value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export function timestamp(value: unknown, fallback = Date.now()): number {
  return parsedTimestamp(value) ?? fallback;
}

export function upsertById<T extends { id: string }>(items: T[], item: T): T[] {
  const index = items.findIndex((candidate) => candidate.id === item.id);
  if (index < 0) return [...items, item];
  const copy = [...items];
  copy[index] = { ...copy[index], ...item };
  return copy;
}

export function sortThreads(threads: RemoteThread[]): RemoteThread[] {
  return [...threads].sort((a, b) => b.updatedAt - a.updatedAt);
}
