import { type RemoteMessage } from '../types/protocol';
import { asyncQuestionDetail } from '../lib/asyncQuestions';
import { messagesForThread } from '../lib/remoteCache';
import { historyReference } from '../lib/historyDetail';
import { stableProjectedItemValue } from './remote-message-items';
import { record, upsertById } from './remote-values';

function isSyntheticProjectedMessage(message: RemoteMessage): boolean {
  return /^item-\d+$/.test(message.id);
}

function messageProjectionFingerprint(message: RemoteMessage): string {
  const itemType = message.role === 'user' || message.role === 'assistant'
    ? message.role
    : (message.itemType ?? message.toolName ?? message.role).toLowerCase();
  return JSON.stringify([
    message.turnId ?? '',
    message.role,
    itemType,
    message.content,
    message.attachments ?? [],
    message.status,
    message.toolName ?? '',
    message.durationMs ?? null,
    message.completedAt ?? null,
    stableProjectedItemValue(message.detail),
  ]);
}

function withoutProjectedMessageAliases(
  messages: RemoteMessage[],
  authoritative: RemoteMessage[],
): RemoteMessage[] {
  if (!messages.some(message => message.role === 'assistant' && isSyntheticProjectedMessage(message))) return messages;
  const canonicalCounts = new Map<string, number>();
  for (const message of authoritative) {
    if (message.role !== 'assistant' || isSyntheticProjectedMessage(message)) continue;
    const fingerprint = messageProjectionFingerprint(message);
    canonicalCounts.set(fingerprint, (canonicalCounts.get(fingerprint) ?? 0) + 1);
  }
  return messages.filter((message) => {
    // Cross-source fallback aliasing is intentionally limited to assistant output.
    // User items have explicit correlation IDs; tool/system items can legitimately render
    // identical text while carrying different opaque semantics.
    if (!isSyntheticProjectedMessage(message) || message.role !== 'assistant') return true;
    const fingerprint = messageProjectionFingerprint(message);
    const remaining = canonicalCounts.get(fingerprint) ?? 0;
    if (remaining <= 0) return true;
    canonicalCounts.set(fingerprint, remaining - 1);
    return false;
  });
}

function preserveQuestionDetail(current: RemoteMessage | undefined, incoming: RemoteMessage): RemoteMessage {
  const question = incoming.role === 'assistant' && !asyncQuestionDetail(incoming) ? asyncQuestionDetail(current) : undefined;
  return question ? { ...incoming, detail: { ...record(incoming.detail), ...question } } : incoming;
}

function preserveFresherLiveMessage(current: RemoteMessage | undefined, incoming: RemoteMessage): RemoteMessage {
  if (!current) return incoming;
  incoming = preserveQuestionDetail(current, incoming);
  if (current.assistantPhase && !incoming.assistantPhase) incoming = { ...incoming, assistantPhase: current.assistantPhase };
  if (current.turnDurationMs != null && incoming.turnDurationMs == null) incoming = { ...incoming, turnDurationMs: current.turnDurationMs };
  const preserveObservedTimestamp = current.timestampSource != null && current.timestampSource !== 'turn' && incoming.timestampSource === 'turn';
  const incomingType = incoming.itemType?.toLowerCase() ?? '';
  // Reasoning summaries are replaceable activity labels, not append-only answer text.
  // A newer Desktop snapshot may legitimately replace a long old summary with a short
  // current one, so content length must never decide which reasoning text wins.
  const currentHasLongerContent = !historyReference(incoming.detail) && !historyReference(current.detail)
    && !incomingType.includes('reasoning') && !incoming.asyncAnswerIds
    && current.content.length > incoming.content.length;
  const preventsTerminalDowngrade = current.status !== 'streaming' && incoming.status === 'streaming';
  if (!currentHasLongerContent && !preventsTerminalDowngrade && !preserveObservedTimestamp) return incoming;
  return {
    ...incoming,
    ...(preserveObservedTimestamp ? { createdAt: current.createdAt, timestampSource: current.timestampSource } : {}),
    ...((currentHasLongerContent || preventsTerminalDowngrade)
      ? { content: current.content, detail: asyncQuestionDetail(incoming) ? incoming.detail : current.detail ?? incoming.detail }
      : {}),
    ...(preventsTerminalDowngrade ? { status: current.status } : {}),
    completedAt: current.completedAt ?? incoming.completedAt,
    durationMs: current.durationMs ?? incoming.durationMs,
    attachments: (current.attachments?.length ?? 0) > (incoming.attachments?.length ?? 0)
      ? current.attachments
      : incoming.attachments,
  };
}

function messageCorrelationIds(message: RemoteMessage): string[] {
  if (message.role !== 'user') return [];
  const detail = record(message.detail);
  return [detail?.clientUserMessageId, detail?.clientId, detail?.serverUserMessageId]
    .filter((value): value is string => typeof value === 'string' && value.length > 0);
}

export function dedupeMessages(messages: RemoteMessage[]): RemoteMessage[] {
  const byId = new Map<string, RemoteMessage>();
  for (const message of messages) {
    const previous = byId.get(message.id);
    byId.set(message.id, previous ? { ...previous, ...preserveQuestionDetail(previous, message) } : message);
  }
  const output: RemoteMessage[] = [];
  const correlationIndex = new Map<string, number>();
  for (const message of byId.values()) {
    const keys = messageCorrelationIds(message);
    const existingIndex = keys.map((key) => correlationIndex.get(key)).find((value): value is number => value != null);
    if (existingIndex == null) {
      const index = output.push(message) - 1;
      keys.forEach((key) => correlationIndex.set(key, index));
      continue;
    }
    const existing = output[existingIndex]!;
    if (existing.id.startsWith('local_') && !message.id.startsWith('local_')) output[existingIndex] = message;
    messageCorrelationIds(output[existingIndex]!).forEach((key) => correlationIndex.set(key, existingIndex));
  }
  return output;
}

const EMPTY_SELECTED_MESSAGES: RemoteMessage[] = [];

function sameJsonLikeValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (left == null || right == null || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((value, index) => sameJsonLikeValue(value, right[index]));
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord);
  const rightKeys = Object.keys(rightRecord);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) => Object.prototype.hasOwnProperty.call(rightRecord, key)
    && sameJsonLikeValue(leftRecord[key], rightRecord[key]));
}

function sameRemoteMessage(left: RemoteMessage, right: RemoteMessage): boolean {
  if (left === right) return true;
  return left.id === right.id
    && left.threadId === right.threadId
    && left.turnId === right.turnId
    && left.role === right.role
    && left.content === right.content
    && left.createdAt === right.createdAt
    && left.timestampSource === right.timestampSource
    && left.completedAt === right.completedAt
    && left.durationMs === right.durationMs
    && left.turnDurationMs === right.turnDurationMs
    && left.assistantPhase === right.assistantPhase
    && left.deliveryAcknowledged === right.deliveryAcknowledged
    && left.deliveryState === right.deliveryState
    && sameJsonLikeValue(left.asyncAnswerIds, right.asyncAnswerIds)
    && left.status === right.status
    && left.toolName === right.toolName
    && left.itemType === right.itemType
    && left.collapsible === right.collapsible
    && sameJsonLikeValue(left.attachments, right.attachments)
    && sameJsonLikeValue(left.detail, right.detail);
}

export type SelectedMessagesSelector = (
  selectedThreadId: string | null,
  messagesByThread: Record<string, RemoteMessage[]>,
  todoByThread: Record<string, RemoteMessage>,
) => RemoteMessage[];

export function createSelectedMessagesSelector(): SelectedMessagesSelector {
  let previousThreadId: string | null | undefined;
  let previousSource: RemoteMessage[] | undefined;
  let previousTodo: RemoteMessage | undefined;
  let previousResult = EMPTY_SELECTED_MESSAGES;

  return (selectedThreadId, messagesByThread, todoByThread) => {
    const source = selectedThreadId ? messagesByThread[selectedThreadId] : undefined;
    const todo = selectedThreadId ? todoByThread[selectedThreadId] : undefined;
    if (selectedThreadId === previousThreadId && source === previousSource && todo === previousTodo) {
      return previousResult;
    }

    const oldThreadId = previousThreadId;
    const oldResult = previousResult;
    const oldSource = previousSource;
    const oldTodo = previousTodo;
    previousThreadId = selectedThreadId;
    previousSource = source;
    previousTodo = todo;

    if (!selectedThreadId) {
      previousResult = EMPTY_SELECTED_MESSAGES;
      return previousResult;
    }

    // A one-to-one, already validated projection can reuse its order for
    // in-place-position updates. New ids, thread changes and user echoes must
    // go back through ownership, duplicate and correlation checks.
    if (oldThreadId === selectedThreadId && source && oldSource && source.length === oldSource.length &&
        oldTodo === todo && oldResult.length === source.length + (todo ? 1 : 0)) {
      let updated: RemoteMessage[] | undefined;
      let valid = true;
      for (let i = 0; i < source.length; i++) {
        const item = source[i]!;
        if (item === oldSource[i]) continue;
        const prior = oldResult[i]!;
        if (item.threadId !== selectedThreadId || item.id !== prior.id || item.role !== prior.role || item.role === 'user') {
          valid = false;
          break;
        }
        if (!sameRemoteMessage(prior, item)) (updated ??= oldResult.slice())[i] = item;
      }
      if (valid) return previousResult = updated ?? oldResult;
    }
    const sourceWithTodo = todo ? [...(source ?? EMPTY_SELECTED_MESSAGES), todo] : (source ?? EMPTY_SELECTED_MESSAGES);
    const projected = dedupeMessages(messagesForThread(selectedThreadId, sourceWithTodo));
    if (projected.length === 0) {
      previousResult = oldThreadId === selectedThreadId && oldResult.length === 0 ? oldResult : EMPTY_SELECTED_MESSAGES;
      return previousResult;
    }

    const previousById = oldThreadId === selectedThreadId
      ? new Map(oldResult.map((message) => [message.id, message]))
      : new Map<string, RemoteMessage>();
    const stabilized = projected.map((message) => {
      const previous = previousById.get(message.id);
      return previous && sameRemoteMessage(previous, message) ? previous : message;
    });
    const resultUnchanged = oldThreadId === selectedThreadId
      && stabilized.length === oldResult.length
      && stabilized.every((message, index) => message === oldResult[index]);
    previousResult = resultUnchanged ? oldResult : stabilized;
    return previousResult;
  };
}

export interface PendingMessageDelta {
  threadId: string;
  turnId?: string;
  itemId: string;
  delta: string;
  role: RemoteMessage['role'];
  toolName?: string;
  itemType?: string;
  createdAt: number;
}

function liveInsertIndex(items: RemoteMessage[], turnId?: string): number {
  if (!turnId || items.at(-1)?.turnId === turnId) return items.length;
  for (let index = items.length - 1; index >= 0; index--) {
    if (items[index]!.turnId === turnId) return index + 1;
  }
  return items.length;
}

export function upsertLiveItem(items: RemoteMessage[], message: RemoteMessage): RemoteMessage[] {
  const previous = items.find(item => item.id === message.id);
  if (previous) return upsertById(items, message.status === 'streaming'
    ? preserveFresherLiveMessage(previous, message) : preserveQuestionDetail(previous, message));
  const index = liveInsertIndex(items, message.turnId);
  return [...items.slice(0, index), message, ...items.slice(index)];
}

export function applyPendingMessageDeltas(
  current: Record<string, RemoteMessage[]>,
  pending: PendingMessageDelta[],
): Record<string, RemoteMessage[]> {
  if (pending.length === 0) return current;
  const byThread = new Map<string, PendingMessageDelta[]>();
  for (const delta of pending) {
    const bucket = byThread.get(delta.threadId);
    if (bucket) bucket.push(delta);
    else byThread.set(delta.threadId, [delta]);
  }
  let next = current;
  for (const [threadId, deltas] of byThread) {
    // Filtering already returns a new array. Most frames only change the tail
    // item, so building a map for every message in the conversation is wasteful.
    const original = current[threadId] ?? [];
    const items = messagesForThread(threadId, original);
    let changed = items.length !== original.length;
    const indexById = deltas.length > 3 ? new Map<string, number>() : undefined;
    if (indexById) for (let i = 0; i < items.length; i++) indexById.set(items[i]!.id, i);
    for (const delta of deltas) {
      let index = indexById?.get(delta.itemId);
      if (!indexById) for (let i = items.length - 1; i >= 0; i--) {
        if (items[i]!.id === delta.itemId) { index = i; break; }
      }
      if (index != null) {
        const previous = items[index]!;
        if (previous.status !== 'streaming') continue;
        items[index] = {
          ...previous,
          turnId: previous.turnId ?? delta.turnId,
          content: previous.content + delta.delta,
          status: 'streaming',
          ...(delta.toolName ? { toolName: delta.toolName } : {}),
          ...(delta.itemType ? { itemType: delta.itemType } : {}),
        };
      } else {
        const insertAt = liveInsertIndex(items, delta.turnId);
        if (indexById) {
          for (let i = insertAt; i < items.length; i++) indexById.set(items[i]!.id, i + 1);
          indexById.set(delta.itemId, insertAt);
        }
        items.splice(insertAt, 0, {
          id: delta.itemId,
          threadId,
          turnId: delta.turnId,
          role: delta.role,
          content: delta.delta,
          createdAt: delta.createdAt,
          timestampSource: 'live',
          status: 'streaming',
          toolName: delta.toolName,
          itemType: delta.itemType,
        });
      }
      changed = true;
    }
    if (changed) {
      if (next === current) next = { ...current };
      next[threadId] = items;
    }
  }
  return next;
}

export function latestPlanMessage(messages: RemoteMessage[]): RemoteMessage | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    const itemType = message.itemType?.toLowerCase() ?? '';
    if (itemType.includes('plan') || itemType.includes('todo') || message.toolName === '计划') return message;
  }
}

function pendingUser(message: RemoteMessage): boolean {
  return message.role === 'user' && message.id.startsWith('local_');
}

export function canDiscardLocalMessage(message: RemoteMessage): boolean {
  return pendingUser(message) && !message.deliveryAcknowledged;
}

export function orderConversationTurns(messages: RemoteMessage[]): RemoteMessage[] {
  const groups = new Map<string, RemoteMessage[]>();
  const order: RemoteMessage[][] = [];
  for (const message of messages) {
    const key = message.turnId;
    const existing = key ? groups.get(key) : undefined;
    if (existing) {
      existing.push(message);
      continue;
    }
    const group = [message];
    order.push(group);
    if (key) groups.set(key, group);
  }
  return order.flatMap(group => {
    // A prompt can arrive after its tool events on reconnect. Only move the opening
    // message, never a mid-turn steer or a reply to an asynchronous question.
    const firstPrompt = group.findIndex(message => message.role === 'user' && !message.asyncAnswerIds?.length
      && !message.itemType?.toLowerCase().includes('steer'));
    const replies = new Set(group.filter((message, index) => message.role === 'assistant' && !asyncQuestionDetail(message) &&
      (message.assistantPhase === 'final_answer' || (!message.assistantPhase && index < firstPrompt))));
    const prompt = group[firstPrompt];
    if (firstPrompt > 0 && prompt && !group.slice(0, firstPrompt).some(message => message.role === 'user')) {
      return [prompt, ...group.filter(message => message !== prompt && !replies.has(message)), ...replies];
    }
    return replies.size ? [...group.filter(message => !replies.has(message)), ...replies] : group;
  });
}

// Replace each local echo in its existing slot. A replay of an already known
// user item is never evidence that a second, identical prompt was delivered.
export function matchPendingUsers(current: RemoteMessage[], incoming: RemoteMessage[], allowTextMatch = true): RemoteMessage[] {
  if (!current.some(pendingUser)) return current;
  const existingIds = new Set(current.map(message => message.id));
  const result = [...current];
  for (const canonical of incoming) {
    if (canonical.role !== 'user' || pendingUser(canonical)) continue;
    const keys = messageCorrelationIds(canonical);
    const index = result.findIndex(local => {
      if (!pendingUser(local) || local.deliveryState === 'uploading') return false;
      if (local.asyncAnswerIds?.length || canonical.asyncAnswerIds?.length) {
        return local.threadId === canonical.threadId && local.content === canonical.content
          && local.asyncAnswerIds?.length === canonical.asyncAnswerIds?.length
          && local.asyncAnswerIds?.every((id, index) => id === canonical.asyncAnswerIds?.[index]);
      }
      const localKeys = messageCorrelationIds(local);
      if (keys.length && localKeys.length) return localKeys.some(key => keys.includes(key));
      const text = local.content.trim().replace(/\s+/g, ' ');
      if (!text || text !== canonical.content.trim().replace(/\s+/g, ' ')) return false;
      if (local.deliveryAcknowledged && local.turnId && local.turnId === canonical.turnId) return true;
      return allowTextMatch && !existingIds.has(canonical.id)
        && !(local.turnId && canonical.turnId && local.turnId !== canonical.turnId)
        && Math.abs(local.createdAt - canonical.createdAt) <= 300_000;
    });
    if (index >= 0) result[index] = canonical;
  }
  return result;
}

function insertHistoryBeforePending(current: RemoteMessage[], incoming: RemoteMessage[]): RemoteMessage[] {
  const index = current.findIndex(pendingUser);
  if (index < 0) return [...current, ...incoming];
  // Disjoint history has no common item to anchor it. Compare turn starts to
  // the local send only at this boundary, keeping wire order within each turn.
  const pendingAt = current[index]!.createdAt;
  const newer = incoming.findIndex(item => item.createdAt > pendingAt);
  const split = newer < 0 ? incoming.length : newer;
  return [...current.slice(0, index), ...incoming.slice(0, split), ...current.slice(index), ...incoming.slice(split)];
}

export function knownTurnIds(messages: RemoteMessage[]): string[] {
  const prompts = new Set<string>();
  const replies = new Set<string>();
  const partial = new Set<string>();
  for (const message of messages) {
    if (!message.turnId) continue;
    // Detail references may have expired on the host. Refresh the entire turn
    // even when its prompt and final reply both survived in the phone cache.
    if (historyReference(message.detail)) partial.add(message.turnId);
    if (message.role === 'user' && !pendingUser(message)) prompts.add(message.turnId);
    if (message.role === 'assistant' && message.assistantPhase !== 'commentary'
      && message.status === 'complete' && message.content.trim()) replies.add(message.turnId);
  }
  return [...prompts].filter(id => replies.has(id) && !partial.has(id)).slice(-500);
}

export function reconcileMessages(
  current: RemoteMessage[],
  incoming: RemoteMessage[],
  placement: 'append' | 'prepend' = 'append',
  targetThreadId = incoming[0]?.threadId ?? current[0]?.threadId,
): RemoteMessage[] {
  const ownedCurrent = targetThreadId ? messagesForThread(targetThreadId, current) : [];
  const ownedIncoming = targetThreadId ? messagesForThread(targetThreadId, incoming) : [];
  if (ownedIncoming.length === 0) return ownedCurrent;
  const currentById = new Map(ownedCurrent.map(message => [message.id, message]));
  const authoritative = dedupeMessages(ownedIncoming.map(message => preserveQuestionDetail(currentById.get(message.id), message)));
  const incomingIds = new Set(authoritative.map((message) => message.id));
  const incomingCorrelations = new Set(authoritative.flatMap(messageCorrelationIds));
  const overlaps = (message: RemoteMessage) => incomingIds.has(message.id)
    || messageCorrelationIds(message).some((id) => incomingCorrelations.has(id));
  const aligned = matchPendingUsers(ownedCurrent, authoritative, placement !== 'prepend');
  const overlapIndexes = aligned.flatMap((message, index) => overlaps(message) ? [index] : []);
  const preserved = aligned.filter(message => !overlaps(message));

  // The wire arrays are the canonical order. Timestamps are turn-level fallbacks and
  // may be identical for every item, so sorting ties by item id can invert user/assistant
  // chronology. Older history pages prepend. A live snapshot replaces its overlapping
  // window in place, keeping previously loaded older history before it and local/newer
  // state after it.
  if (placement === 'prepend') return dedupeMessages([...authoritative, ...preserved]);
  if (overlapIndexes.length === 0) return dedupeMessages(insertHistoryBeforePending(preserved, authoritative));
  const firstOverlap = Math.min(...overlapIndexes);
  const beforeIds = new Set(aligned.slice(0, firstOverlap).map((message) => message.id));
  const before = preserved.filter((message) => beforeIds.has(message.id));
  const after = preserved.filter((message) => !beforeIds.has(message.id));
  return dedupeMessages([...before, ...authoritative, ...after]);
}

export function reconcileThreadSnapshot(
  current: RemoteMessage[],
  incoming: RemoteMessage[],
  targetThreadId = incoming[0]?.threadId ?? current[0]?.threadId,
  observedTurnId?: string,
  observedAt = Date.now(),
): RemoteMessage[] {
  const ownedCurrent = targetThreadId ? messagesForThread(targetThreadId, current) : [];
  const ownedIncoming = targetThreadId ? messagesForThread(targetThreadId, incoming) : [];
  if (ownedIncoming.length === 0) return ownedCurrent;
  const currentById = new Map(ownedCurrent.map((message) => [message.id, message]));
  const canObserveNewItems = ownedCurrent.length > 0 && Boolean(observedTurnId);
  // A live user item can arrive before the corresponding new-chat receipt.
  const authoritative = dedupeMessages(matchPendingUsers(ownedIncoming, ownedCurrent, false))
    .map((message) => {
      const currentMessage = currentById.get(message.id);
      const observedMessage = !currentMessage && canObserveNewItems && message.turnId === observedTurnId && message.timestampSource === 'turn'
        ? { ...message, createdAt: observedAt, timestampSource: 'observed' as const }
        : message;
      return preserveFresherLiveMessage(currentMessage, observedMessage);
    });
  const coveredTurnIds = [...new Set(authoritative.flatMap((message) => message.turnId ? [message.turnId] : []))];
  if (coveredTurnIds.length === 0) return reconcileMessages(ownedCurrent, authoritative, 'append', targetThreadId);

  const incomingIds = new Set(authoritative.map((message) => message.id));
  const incomingCorrelations = new Set(authoritative.flatMap(messageCorrelationIds));
  const overlaps = (message: RemoteMessage) => incomingIds.has(message.id)
    || messageCorrelationIds(message).some((id) => incomingCorrelations.has(id));
  const cleanedCurrent = withoutProjectedMessageAliases(
    matchPendingUsers(ownedCurrent, authoritative),
    authoritative,
  );
  const covered = new Set(coveredTurnIds);
  const authoritativeByTurn = new Map<string, RemoteMessage[]>();
  for (const message of authoritative) {
    if (!message.turnId) continue;
    const bucket = authoritativeByTurn.get(message.turnId) ?? [];
    bucket.push(message);
    authoritativeByTurn.set(message.turnId, bucket);
  }
  const liveByTurn = new Map<string, RemoteMessage[]>();
  for (const message of cleanedCurrent) {
    if (!message.turnId || !covered.has(message.turnId)) continue;
    const bucket = liveByTurn.get(message.turnId) ?? [];
    bucket.push(message);
    liveByTurn.set(message.turnId, bucket);
  }
  const mergedByTurn = new Map<string, RemoteMessage[]>();

  for (const turnId of coveredTurnIds) {
    const canonical = authoritativeByTurn.get(turnId) ?? [];
    const canonicalHasReasoning = canonical.some((message) => message.itemType?.toLowerCase().includes('reasoning'));
    const canonicalHasPlan = canonical.some((message) => {
      const type = message.itemType?.toLowerCase() ?? '';
      return type.includes('plan') || type.includes('todo');
    });
    const live = liveByTurn.get(turnId) ?? [];
    const unmatched = new Set(live.filter((message) => {
      if (overlaps(message)) return false;
      const type = message.itemType?.toLowerCase() ?? '';
      // Drop only projection/fallback reasoning aliases once a canonical snapshot has
      // them. A real opaque live item that is not in the snapshot yet must remain as the
      // event tail; otherwise a delayed Desktop snapshot can erase a newer live summary.
      if (canonicalHasReasoning && type.includes('reasoning')) {
        const syntheticDeltaId = Boolean(message.turnId && message.id.startsWith(`${message.turnId}_item/reasoning/`));
        if (isSyntheticProjectedMessage(message) || syntheticDeltaId) return false;
      }
      if (canonicalHasPlan && (type.includes('plan') || type.includes('todo'))) return false;
      return true;
    }));
    if (unmatched.size === 0) {
      mergedByTurn.set(turnId, canonical);
      continue;
    }
    // A Desktop snapshot can cover only the latter portion of a long turn. A
    // shared later item also anchors the live items that precede it, even when
    // the snapshot omits the first item of the turn.
    const positions = new Map(canonical.map((message, index) => [message.id, index]));
    const insertions = new Map<number, RemoteMessage[]>();
    let previousPosition: number | undefined;
    let pending: RemoteMessage[] = [];
    for (const message of live) {
      const position = positions.get(message.id);
      if (position === undefined) {
        if (unmatched.has(message)) pending.push(message);
        continue;
      }
      const ordered = previousPosition !== undefined ? position > previousPosition
        : position > 0 || canonical[0]?.role !== 'user';
      if (ordered && pending.length) {
        const bucket = insertions.get(position) ?? [];
        bucket.push(...pending);
        insertions.set(position, bucket);
        pending.forEach(item => unmatched.delete(item));
        pending = [];
      }
      previousPosition = position;
      pending = [];
    }
    mergedByTurn.set(turnId, dedupeMessages([
      ...canonical.flatMap((message, index) => [...(insertions.get(index) ?? []), message]),
      ...unmatched,
    ]));
  }

  const result: RemoteMessage[] = [];
  const turnIndex = new Map(coveredTurnIds.map((id, index) => [id, index]));
  let cursor = 0;
  for (const message of cleanedCurrent) {
    const index = message.turnId ? turnIndex.get(message.turnId) : undefined;
    if (index === undefined) {
      if (!overlaps(message)) result.push(message);
      continue;
    }
    // Anchor missing earlier turns before the first known later turn.
    while (cursor <= index) result.push(...mergedByTurn.get(coveredTurnIds[cursor++]!)!);
  }
  const remaining = coveredTurnIds.slice(cursor).flatMap(id => mergedByTurn.get(id)!);
  return dedupeMessages(insertHistoryBeforePending(result, remaining));
}
