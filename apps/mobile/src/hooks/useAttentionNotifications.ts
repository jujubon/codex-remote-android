import { useCallback, useRef, type RefObject } from 'react';
import { Capacitor } from '@capacitor/core';
import { approvalKey } from '../lib/attention';
import { cancelApprovalNotification, cancelThreadAttentionNotification, notifyThreadAttention } from '../lib/notifications';
import { NotificationGenerationGuard, NotificationOperationQueue, settleGuardedNotification } from '../lib/notificationGuard';
import type { NotificationCenterStore } from '../lib/notificationCenter';
import type { ApprovalRequest, RemoteThread, ThreadState } from '../types/protocol';

export function useAttentionNotifications(approvalsRef: RefObject<ApprovalRequest[]>, threadsRef: RefObject<RemoteThread[]>,
  notificationStore: NotificationCenterStore, setLastError: (error: string) => void) {
  const attentionStateByThreadRef = useRef<Record<string, 'waiting_approval' | 'waiting_input'>>({});
  const notifiedAttentionStateByThreadRef = useRef<Record<string, 'waiting_approval' | 'waiting_input'>>({});
  const attentionNotificationTimersRef = useRef<Record<string, number>>({});
  const notificationGuardRef = useRef(new NotificationGenerationGuard());
  const notificationQueueRef = useRef(new NotificationOperationQueue());
  const queueAttentionCancellation = useCallback((threadId: string, kind: 'approval' | 'input') => {
    return notificationQueueRef.current.run(
      `attention:${kind}:${threadId}`,
      () => cancelThreadAttentionNotification(threadId, kind),
    );
  }, []);

  const queueApprovalCancellation = useCallback((requestId: string | number) => {
    return notificationQueueRef.current.run(
      `approval:${approvalKey(requestId)}`,
      () => cancelApprovalNotification(requestId),
    );
  }, []);

  const clearThreadAttentionNotification = useCallback((threadId: string) => {
    const previousState = attentionStateByThreadRef.current[threadId];
    const notifiedState = notifiedAttentionStateByThreadRef.current[threadId];
    const pendingTimer = attentionNotificationTimersRef.current[threadId];
    if (previousState === undefined && notifiedState === undefined && pendingTimer === undefined) return;

    notificationGuardRef.current.invalidate(`attention:${threadId}`);
    if (pendingTimer !== undefined) window.clearTimeout(pendingTimer);
    delete attentionNotificationTimersRef.current[threadId];
    delete attentionStateByThreadRef.current[threadId];
    delete notifiedAttentionStateByThreadRef.current[threadId];

    // A pending timer that never fired did not post anything. Once scheduling has started,
    // its timer entry is removed first, so cancel the one relevant deterministic ID to
    // close that race without issuing two native calls for every ordinary thread snapshot.
    const stateToCancel = notifiedState ?? (pendingTimer === undefined ? previousState : undefined);
    if (stateToCancel === 'waiting_approval' || stateToCancel === 'waiting_input') {
      void queueAttentionCancellation(threadId, stateToCancel === 'waiting_input' ? 'input' : 'approval');
    }
  }, [queueAttentionCancellation]);

  const updateAttentionNotification = useCallback((threadId: string, state: ThreadState) => {
    if (state !== 'waiting_approval' && state !== 'waiting_input') {
      clearThreadAttentionNotification(threadId);
      return;
    }

    if (state === 'waiting_approval' && approvalsRef.current.some((approval) => approval.threadId === threadId)) {
      const pending = attentionNotificationTimersRef.current[threadId];
      if (pending !== undefined) window.clearTimeout(pending);
      delete attentionNotificationTimersRef.current[threadId];
      attentionStateByThreadRef.current[threadId] = state;
      return;
    }

    const previous = attentionStateByThreadRef.current[threadId];
    const pendingTimer = attentionNotificationTimersRef.current[threadId];
    const alreadyNotified = notifiedAttentionStateByThreadRef.current[threadId] === state;
    if (previous === state && (pendingTimer !== undefined || alreadyNotified)) return;

    if (pendingTimer !== undefined) window.clearTimeout(pendingTimer);
    delete attentionNotificationTimersRef.current[threadId];
    const previouslyNotified = notifiedAttentionStateByThreadRef.current[threadId];
    if (previouslyNotified && previouslyNotified !== state) {
      void queueAttentionCancellation(threadId, previouslyNotified === 'waiting_input' ? 'input' : 'approval');
      delete notifiedAttentionStateByThreadRef.current[threadId];
    }

    attentionStateByThreadRef.current[threadId] = state;
    const kind = state === 'waiting_input' ? 'input' : 'approval';
    const ticket = notificationGuardRef.current.begin(`attention:${threadId}`);
    const showNotification = () => {
      if (!notificationGuardRef.current.isCurrent(ticket) || attentionStateByThreadRef.current[threadId] !== state) return;
      const threadTitle = threadsRef.current.find((thread) => thread.id === threadId)?.title ?? 'Codex 任务';
      void settleGuardedNotification({
        guard: notificationGuardRef.current,
        ticket,
        queue: notificationQueueRef.current,
        operationKey: `attention:${kind}:${threadId}`,
        schedule: () => notifyThreadAttention({ threadId, threadTitle, kind }, notificationStore.record),
        isRelevant: () => attentionStateByThreadRef.current[threadId] === state
          && !(kind === 'approval' && approvalsRef.current.some((approval) => approval.threadId === threadId)),
        cancel: () => cancelThreadAttentionNotification(threadId, kind),
      }).then((result) => {
        if (result === 'stale') return;
        if (result === 'shown') {
          notifiedAttentionStateByThreadRef.current[threadId] = state;
          return;
        }
        delete notifiedAttentionStateByThreadRef.current[threadId];
        if (Capacitor.isNativePlatform()) setLastError('Android 通知未能发送，请检查通知权限及通知分类的声音设置');
      });
    };
    if (kind === 'approval') {
      // A detailed approval event normally follows the coarse waiting status. Delay the
      // fallback briefly; repeated snapshots must not keep cancelling the same timer.
      attentionNotificationTimersRef.current[threadId] = window.setTimeout(() => {
        delete attentionNotificationTimersRef.current[threadId];
        showNotification();
      }, 2_000);
    } else {
      showNotification();
    }
  }, [clearThreadAttentionNotification, notificationStore, queueAttentionCancellation]);

  return { queueAttentionCancellation, queueApprovalCancellation, clearThreadAttentionNotification, updateAttentionNotification,
    attentionStateByThreadRef, notifiedAttentionStateByThreadRef, attentionNotificationTimersRef, notificationGuardRef, notificationQueueRef };
}
