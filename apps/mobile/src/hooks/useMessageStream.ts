import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import type { RemoteMessage } from '../types/protocol';
import { applyPendingMessageDeltas, type PendingMessageDelta } from './remote-message-sync';

// Coalesce deltas per item. Terminal messages and explicit snapshot boundaries still flush immediately.
export function useMessageStream(setMessagesByThread: Dispatch<SetStateAction<Record<string, RemoteMessage[]>>>) {
  const pendingMessageDeltasRef = useRef<Map<string, PendingMessageDelta>>(new Map());
  const pendingMessageDeltaTimerRef = useRef<number | null>(null);
  const terminalMessageItemsRef = useRef<Set<string>>(new Set());
  const terminalMessageTurnsRef = useRef<Set<string>>(new Set());
  useEffect(() => () => {
    if (pendingMessageDeltaTimerRef.current != null) window.clearTimeout(pendingMessageDeltaTimerRef.current);
    pendingMessageDeltaTimerRef.current = null;
    pendingMessageDeltasRef.current.clear();
    terminalMessageItemsRef.current.clear();
    terminalMessageTurnsRef.current.clear();
  }, []);

  const flushPendingMessageDeltas = useCallback(() => {
    if (pendingMessageDeltaTimerRef.current != null) {
      window.clearTimeout(pendingMessageDeltaTimerRef.current);
      pendingMessageDeltaTimerRef.current = null;
    }
    if (pendingMessageDeltasRef.current.size === 0) return;
    const pending = [...pendingMessageDeltasRef.current.values()];
    pendingMessageDeltasRef.current.clear();
    setMessagesByThread((current) => applyPendingMessageDeltas(current, pending));
  }, []);

  const appendDelta = useCallback(
    (threadId: string, turnId: string | undefined, itemId: string, delta: string, role: RemoteMessage['role'], toolName?: string, itemType?: string) => {
      if (!delta) return;
      const itemKey = `${threadId}\u0000${itemId}`;
      const turnKey = turnId ? `${threadId}\u0000${turnId}` : '';
      if (terminalMessageItemsRef.current.has(itemKey) || (turnKey && terminalMessageTurnsRef.current.has(turnKey))) return;
      const key = itemKey;
      const previous = pendingMessageDeltasRef.current.get(key);
      pendingMessageDeltasRef.current.set(key, previous ? {
        ...previous,
        turnId: previous.turnId ?? turnId,
        delta: previous.delta + delta,
        ...(toolName ? { toolName } : {}),
        ...(itemType ? { itemType } : {}),
      } : { threadId, turnId, itemId, delta, role, toolName, itemType, createdAt: Date.now() });
      if (pendingMessageDeltaTimerRef.current == null) {
        pendingMessageDeltaTimerRef.current = window.setTimeout(flushPendingMessageDeltas, document.hidden ? 160 : 32);
      }
    },
    [flushPendingMessageDeltas],
  );

  return { pendingMessageDeltasRef, terminalMessageItemsRef, terminalMessageTurnsRef, flushPendingMessageDeltas, appendDelta };
}
