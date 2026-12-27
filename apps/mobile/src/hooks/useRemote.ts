import { interactionFeedback } from '../lib/interactionFeedback';
import { Capacitor } from '@capacitor/core';
import type { CodexCompatibility, DesktopProject, DeviceAccess } from '../types/protocol';
import { isPairedDeviceToken } from '../lib/devicePairing';
import { isAbsoluteHostPath } from '../lib/hostPath';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RemoteConfig } from '../lib/configStore';
import { REVOKED_CONNECTION } from '../lib/RemoteSocket';
import { deltaAction, ThreadReconnect } from './thread-reconnect';
import { useNotificationCenter } from './useNotificationCenter';
import { clearWebNotificationCenter } from '../lib/notificationCenter';
import { useRemoteConnection } from './useRemoteConnection';
import { RemoteReceipts } from '../lib/remoteReceipts';
import { HistoryReader } from '../lib/historyDetail';
import { initialProjectList, ProjectListRequests } from '../lib/projectListRequests';
import { describeAsyncAnswer, encodeAsyncAnswers } from '../lib/asyncQuestions';
import { QuestionReplies, latestQuestionTurn, openQuestionGroups, type AnswerQuestions, type QuestionOutcomes } from '../lib/questionReplies';
import { deviceRequest, registerInboxUpload } from '../lib/deviceTools';
import { approvalKey, attentionForThread, queueNeedsAttention } from '../lib/attention';
import { cancelApprovalNotification, cancelQueueNotification, cancelThreadAttentionNotification, notifyApprovalRequested, notifyCompactionFailed, notifyQueueProblem, notifyThreadAttention, notifyTurnFinished } from '../lib/notifications';
import { AttachmentUploads, type AttachmentProgress } from '../lib/attachmentUpload';
import { downloadHostFile, fileServerUrl, saveHostFile, uploadRemoteFile } from '../lib/fileTransfer';
import { HostImagePreviews, imageAccessProblem, type ImageRequest } from '../lib/hostImagePreview';
import { NotificationGenerationGuard, NotificationOperationQueue, settleGuardedNotification } from '../lib/notificationGuard';
import { cacheScope, clearRemoteCache, loadRemoteCache, messagesForThread, nextDesktopProjectMap, resumeThreadIndex, type CachedHistoryState } from '../lib/remoteCache';
import { useRemoteCacheWrites } from './useRemoteCacheWrites';
import { preserveIndexedProject } from '../lib/threadProjects';
import type {
  AccountUsage,
  ArchiveResult,
  ArchiveRequest,
  ApprovalDecision,
  ApprovalRequest,
  CompactionStatus,
  ModelOption,
  RemoteMessage,
  RemoteThread,
  ServerMessage,
  PromptDeliveryMode,
  PromptQueueItem,
  GitDiffSnapshot,
  SkillOption,
  ThreadState,
  PermissionMode,
  Assistant,
  MessageAttachment,
} from '../types/protocol';
import { createRequestId } from '../types/protocol';
import { contextCompactionItemsFromThreadPayload, eventThreadId, eventTurnId, isActiveTurnStatus, isContextCompactionItem, isTerminalTurnStatus, keepObservedTurn, mergeThreadSummaries, normalizeThreadPayload, permissionModeLabel, reportedTurnDuration, shouldApplyPermissionModeSnapshot, stateFromStatus, threadStateLabel, turnHasContextCompaction, turnIdsAfterSnapshot, type NormalizedThreadPayload } from './remote-thread-state';
import { applyPendingMessageDeltas, canDiscardLocalMessage, createSelectedMessagesSelector, dedupeMessages, knownTurnIds, latestPlanMessage, matchPendingUsers, reconcileMessages, reconcileThreadSnapshot, type PendingMessageDelta, type SelectedMessagesSelector, upsertLiveItem } from './remote-message-sync';
import { record, sortThreads, stringValue, timestamp, upsertById } from './remote-values';
import { itemToMessage, optimisticAttachmentsFromUploads, textFromContent, visibleUserText } from './remote-message-items';
import { dedupeQueueItems } from './remote-queue-state';
import { codexUsageFailure } from '../lib/usageDisplay';
import { approvalResponse, normalizeApproval, staleApprovalWireIds } from './remote-approval-state';

export { visibleUserText, optimisticAttachmentsFromUploads, attachmentsFromCanonicalUserItem, canonicalProjectedItems, itemToMessage } from './remote-message-items';
export { dedupeMessages, type SelectedMessagesSelector, createSelectedMessagesSelector, type PendingMessageDelta, upsertLiveItem, applyPendingMessageDeltas, canDiscardLocalMessage, orderConversationTurns, reconcileMessages, reconcileThreadSnapshot } from './remote-message-sync';
export { stateFromStatus, isActiveTurnStatus, mergeThreadSummaries, turnIdsAfterSnapshot, normalizeThreadPayload, keepObservedTurn, eventThreadId, isContextCompactionItem, type ContextCompactionEvidence, contextCompactionItemsFromThreadPayload, contextCompactionItemIdsFromThreadPayload, compactionStatusFromThreadPayload, shouldApplyPermissionModeSnapshot, permissionModeLabel, threadStateLabel } from './remote-thread-state';
export { staleApprovalWireIds } from './remote-approval-state';
export { dedupeQueueItems } from './remote-queue-state';

export class HostAttachmentUnavailableError extends Error {}

export function shouldNotifyThreadCompletion(thread: Pick<RemoteThread, 'parentThreadId'> | undefined): boolean {
  return !thread?.parentThreadId;
}

export function consumeThreadActivationIntent(
  pendingStartRequestIds: Set<string>,
  requestId: string | undefined,
): boolean {
  return Boolean(requestId && pendingStartRequestIds.delete(requestId));
}

export function useRemote(config: RemoteConfig | null, deleteAttachmentsAfterTurn = false) {
  const { socketRef, phase, setPhase, phaseDetail, setPhaseDetail,
    connectionUrl, usingEmqx, lastConnectedAt, openSession, reconnect, routeStats, optimize } = useRemoteConnection(config?.serverUrl);
  const [archiveSupported, setArchiveSupported] = useState(false);
  const archiveRequests = useRef(new Map<string, { resolve: (value: ArchiveResult) => void; reject: (err: Error) => void }>());
  const archiveRequest = useCallback((request: ArchiveRequest): Promise<ArchiveResult> => {
    const requestId = createRequestId('archive');
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        archiveRequests.current.delete(requestId);
        reject(new Error('电脑回执超时，请重新打开已归档列表核对。'));
      }, 45_000);
      const finish = () => { window.clearTimeout(timer); archiveRequests.current.delete(requestId); };
      const entry = {
        resolve: (value: ArchiveResult) => { finish(); resolve(value); },
        reject: (error: Error) => { finish(); reject(error); },
      };
      archiveRequests.current.set(requestId, entry);
      if (!socketRef.current?.send({ ...request, requestId })) entry.reject(new Error('电脑未连接。'));
    });
  }, []);
  const selectedThreadRef = useRef<string | null>(null);
  const [historyReader] = useState(() => new HistoryReader(message =>
    selectedThreadRef.current === message.threadId && !!socketRef.current?.send(message)));
  useEffect(() => historyReader.attach(), [historyReader, config]);
  const turnIdsRef = useRef<Record<string, string>>({});
  const approvalsRef = useRef<ApprovalRequest[]>([]);
  const threadsRef = useRef<RemoteThread[]>([]);
  const itemStartedAtRef = useRef<Record<string, number>>({});
  const notifiedApprovalIdsRef = useRef<Set<string>>(new Set());
  const notifiedTurnIdsRef = useRef<Set<string>>(new Set());
  const attentionStateByThreadRef = useRef<Record<string, 'waiting_approval' | 'waiting_input'>>({});
  const notifiedAttentionStateByThreadRef = useRef<Record<string, 'waiting_approval' | 'waiting_input'>>({});
  const attentionNotificationTimersRef = useRef<Record<string, number>>({});
  const notificationGuardRef = useRef(new NotificationGenerationGuard());
  const notificationQueueRef = useRef(new NotificationOperationQueue());

  const [codexReady, setCodexReady] = useState(false);
  const [desktopOnly, setDesktopOnly] = useState(false);
  const [handoffSupported, setHandoffSupported] = useState(false);
  const [handoffResult, setHandoffResult] = useState<{ threadId: string; text: string }>();
  const mobileManagedSupportedRef = useRef(false);
  const [desktopIpcReady, setDesktopIpcReady] = useState<boolean>();
  const [compatibility, setCompatibility] = useState<CodexCompatibility>();
  const [deviceAccess, setDeviceAccess] = useState<DeviceAccess>();
  const [imagePreviews] = useState(() => new HostImagePreviews());
  useEffect(() => () => imagePreviews.clear(), [imagePreviews, config, phase, lastConnectedAt, deviceAccess]);
  const [hostVersion, setHostVersion] = useState('');
  const [antigravityAvailable, setAntigravityAvailable] = useState(false);
  const [antigravityAttachments, setAntigravityAttachments] = useState(false);
  const attachmentCleanupRef = useRef(false);
  const [desktopProjectMenus, setDesktopProjectMenus] = useState(false);
  const [desktopProjectMap, setDesktopProjectMap] = useState<DesktopProject[]>();
  const [{ desktopProjects, projectStatus, projectListState }, setProjectList] = useState(initialProjectList);
  const [projectRequests] = useState(() => new ProjectListRequests(update => {
    setProjectList(current => ({ ...current, ...update }));
  }));
  const refreshProjects = useCallback(() => {
    projectRequests.refresh(message => socketRef.current?.send(message) ?? false);
  }, [projectRequests, socketRef]);
  const [queueReceipt, setQueueReceipt] = useState('');
  const [models, setModels] = useState<ModelOption[]>([]);
  const [skills, setSkills] = useState<SkillOption[]>([]);
  const [usage, setUsage] = useState<AccountUsage | null>(null);
  const [usageStatus, setUsageStatus] = useState('');
  const [mailRevision, setMailRevision] = useState(0);
  const usageSwitching = useRef(false);
  const usageRequest = useRef('');
  const lastUsageFallback = useRef(0);
  const usageTimers = useRef<{ fallback?: number; deadline?: number }>({});
  const cancelUsageRequest = useCallback(() => {
    window.clearTimeout(usageTimers.current.fallback);
    window.clearTimeout(usageTimers.current.deadline);
    usageTimers.current = {};
    usageRequest.current = '';
  }, []);
  const [modelPending, setModelPending] = useState(false);
  const modelRequest = useRef<{ id: string; threadId: string; model?: string; effort?: string } | null>(null);
  const refreshUsage = useCallback((force = false) => {
    if (!config || usageSwitching.current || (usageRequest.current && force !== true)) return;
    if (usageRequest.current) cancelUsageRequest();
    const requestId = createRequestId('usage');
    usageRequest.current = requestId;
    setUsageStatus('正在读取额度…');
    const sent = socketRef.current?.send({ type: 'usage.read', requestId });
    usageTimers.current.deadline = window.setTimeout(() => {
      if (usageRequest.current !== requestId) return;
      cancelUsageRequest();
      setUsageStatus('读取额度超时，可点击刷新重试。');
    }, 33_000);
    const readOverHttp = () => {
      void deviceRequest<AccountUsage>({ ...config, serverUrl: socketRef.current?.serverUrl ?? config.serverUrl }, 'usage').then(next => {
        if (usageRequest.current !== requestId || !Array.isArray(next.windows)) return;
        cancelUsageRequest();
        setUsage(next);
        setUsageStatus('');
      }).catch((error: unknown) => {
        if (usageRequest.current !== requestId) return;
        const code = record(error)?.code;
        const failure = codexUsageFailure(error instanceof Error ? error.message : undefined, typeof code === 'string' ? code : undefined);
        if (sent && !failure.clearQuota) return;
        cancelUsageRequest();
        if (failure.clearQuota) setUsage(null);
        setUsageStatus(failure.status);
      });
    };
    if (sent) usageTimers.current.fallback = window.setTimeout(readOverHttp, 3_000);
    else readOverHttp();
  }, [config, cancelUsageRequest]);
  const changeModelSettings = useCallback((model?: string, effort?: string) => {
    const threadId = selectedThreadRef.current;
    if (!threadId || modelRequest.current || (model === undefined && !effort)) return false;
    const id = createRequestId('model-settings');
    if (!socketRef.current?.send({ type: 'thread.settings', requestId: id, threadId, model, effort })) return false;
    modelRequest.current = { id, threadId, model, effort };
    setModelPending(true);
    return true;
  }, []);
  const [selectedModel, setSelectedModelState] = useState('');
  const [selectedEffort, setSelectedEffortState] = useState('');
  const [selectedPermissionMode, setSelectedPermissionModeState] = useState<PermissionMode>('auto');
  const selectedPermissionModeRef = useRef<PermissionMode>('auto');
  const [permissionModeStatus, setPermissionModeStatus] = useState('');
  const permissionModeStatusTimerRef = useRef<number | null>(null);
  const pendingPermissionSettingsRef = useRef<Map<string, { threadId: string; mode: PermissionMode; previous: PermissionMode }>>(new Map());
  const permissionModeOverridesRef = useRef<Record<string, { requestId: string; mode: PermissionMode; expiresAt: number }>>({});
  const [hydratedConfig, setHydratedConfig] = useState<RemoteConfig | null>(null);
  const [threads, setThreads] = useState<RemoteThread[]>([]);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [messagesByThread, setMessagesByThread] = useState<Record<string, RemoteMessage[]>>({});
  const [todoByThread, setTodoByThread] = useState<Record<string, RemoteMessage>>({});
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [turnIds, setTurnIds] = useState<Record<string, string>>({});
  const notificationCenter = useNotificationCenter(config, turnIds);
  const { store: notificationStore } = notificationCenter;
  // Cache hydration, older pages and late replies from an earlier visit must
  // not acknowledge notifications for a thread that hasn't opened yet.
  const [notificationVisit, setNotificationVisit] = useState<{
    threadId: string; requestId: string; enteredAt: number; ready: boolean; store: typeof notificationStore;
  }>();
  const beginNotificationVisit = useCallback((threadId: string, explicit = false) => {
    const requestId = createRequestId('open');
    const enteredAt = explicit ? Date.now() : 0;
    setNotificationVisit({ threadId, requestId, enteredAt, ready: false, store: notificationStore });
    return requestId;
  }, [notificationStore]);
  const [lastError, setLastError] = useState('');
  const [compactionsByThread, setCompactionsByThread] = useState<Record<string, CompactionStatus>>({});
  const [promptQueueByThread, setPromptQueueByThread] = useState<Record<string, PromptQueueItem[]>>({});
  const notifiedQueueItems = useRef(new Map<string, string>());
  useEffect(() => {
    const next = new Map(Object.values(promptQueueByThread).flat().filter(queueNeedsAttention).map(item => [item.id, item]));
    for (const item of next.values()) {
      if (notifiedQueueItems.current.has(item.id)) continue;
      notifiedQueueItems.current.set(item.id, item.threadId);
      void notifyQueueProblem(item, threadsRef.current.find(thread => thread.id === item.threadId)?.title || '打开任务查看队列', notificationStore.record);
    }
    for (const id of notifiedQueueItems.current.keys()) {
      if (next.has(id)) continue;
      notifiedQueueItems.current.delete(id);
      void cancelQueueNotification(id);
    }
  }, [notificationStore, promptQueueByThread]);
  const [gitDiffByThread, setGitDiffByThread] = useState<Record<string, GitDiffSnapshot>>({});
  const compactionsRef = useRef<Record<string, CompactionStatus>>({});
  const compactionTurnIdsRef = useRef<Record<string, Set<string>>>({});
  const pendingCompactionRequestsRef = useRef<Map<string, string>>(new Map());
  const pendingThreadStartRequestsRef = useRef<Set<string>>(new Set());
  const [sendReceipts] = useState(() => new RemoteReceipts());
  const [syncChecks] = useState(() => new RemoteReceipts());
  const checkConversationSync = useCallback(async () => {
    const requestId = createRequestId('diagnostic-sync');
    const receipt = syncChecks.wait(requestId, 8000);
    if (!socketRef.current?.send({ type: 'threads.sync', requestId, knownVersion: threadIndexVersionRef.current }))
      syncChecks.settle(requestId, false);
    if (!await receipt) throw new Error('未收到对话同步回执。');
  }, [socketRef, syncChecks]);
  const notifiedCompactionFailuresRef = useRef<Set<string>>(new Set());
  const seenCompactionItemsRef = useRef<Record<string, Map<string, boolean | undefined>>>({});
  const [historyByThread, setHistoryByThread] = useState<Record<string, CachedHistoryState>>({});
  const [historyLoadingByThread, setHistoryLoadingByThread] = useState<Record<string, boolean>>({});
  const olderHistoryRequests = useRef(new Map<string, string>());
  const historyByThreadRef = useRef<Record<string, CachedHistoryState>>({});

  const setSelectedPermissionMode = useCallback((mode: PermissionMode) => {
    selectedPermissionModeRef.current = mode;
    setSelectedPermissionModeState(mode);
  }, []);

  const showPermissionModeStatus = useCallback((text: string, autoDismiss = true) => {
    if (permissionModeStatusTimerRef.current != null) window.clearTimeout(permissionModeStatusTimerRef.current);
    permissionModeStatusTimerRef.current = null;
    setPermissionModeStatus(text);
    if (text && autoDismiss) {
      permissionModeStatusTimerRef.current = window.setTimeout(() => {
        permissionModeStatusTimerRef.current = null;
        setPermissionModeStatus('');
      }, 6_000);
    }
  }, []);

  const applyPermissionModeSnapshot = useCallback((threadId: string, mode: PermissionMode) => {
    if (selectedThreadRef.current !== threadId) return;
    const override = permissionModeOverridesRef.current[threadId];
    if (!shouldApplyPermissionModeSnapshot(mode, override, Date.now())) return;
    if (override?.mode === mode) override.expiresAt = Date.now() + 3_000;
    setSelectedPermissionMode(mode);
  }, [setSelectedPermissionMode]);
  const messagesByThreadRef = useRef<Record<string, RemoteMessage[]>>({});
  const [questionOutcomes, setQuestionOutcomes] = useState<QuestionOutcomes>(new Map());
  const [questionReplies] = useState(() => new QuestionReplies(setQuestionOutcomes, (threadId, requestId) =>
    selectedThreadRef.current === threadId && Boolean(socketRef.current?.send({
      type: 'thread.history', requestId, threadId, limit: 20,
    }))));
  const pendingMessageDeltasRef = useRef<Map<string, PendingMessageDelta>>(new Map());
  const pendingMessageDeltaTimerRef = useRef<number | null>(null);
  const terminalMessageItemsRef = useRef<Set<string>>(new Set());
  const terminalMessageTurnsRef = useRef<Set<string>>(new Set());
  const [indexSync] = useState(() => new ThreadReconnect());
  const syncVersionRef = useRef<string | undefined>(undefined);
  const syncCursorRef = useRef(0);
  const threadIndexVersionRef = useRef<number | undefined>(undefined);
  const serverIdRef = useRef<string | undefined>(undefined);
  const { begin: beginCache, isCurrent: isCurrentCache, markHydrated: markCacheHydrated,
    schedule: scheduleCache, flush: flushLocalCacheWrites } = useRemoteCacheWrites();
  const handleMessageRef = useRef<(message: ServerMessage) => void>(() => undefined);

  useEffect(() => {
    selectedThreadRef.current = selectedThreadId;
  }, [selectedThreadId]);

  useEffect(() => {
    if (phase === 'connected' && selectedThreadId) questionReplies.resume(selectedThreadId);
  }, [phase, selectedThreadId, questionReplies]);

  useEffect(() => {
    approvalsRef.current = approvals;
  }, [approvals]);

  useEffect(() => {
    threadsRef.current = threads;
  }, [threads]);

  useEffect(() => {
    messagesByThreadRef.current = messagesByThread;
  }, [messagesByThread]);

  useEffect(() => () => {
    if (pendingMessageDeltaTimerRef.current != null) window.clearTimeout(pendingMessageDeltaTimerRef.current);
    pendingMessageDeltaTimerRef.current = null;
    pendingMessageDeltasRef.current.clear();
    terminalMessageItemsRef.current.clear();
    terminalMessageTurnsRef.current.clear();
  }, []);

  useEffect(() => {
    historyByThreadRef.current = historyByThread;
  }, [historyByThread]);

  useEffect(() => {
    compactionsRef.current = compactionsByThread;
  }, [compactionsByThread]);

  const updateCompactionStatus = useCallback((threadId: string, next: Omit<CompactionStatus, 'threadId' | 'startedAt' | 'updatedAt'> & { startedAt?: number; updatedAt?: number }) => {
    const now = Date.now();
    setCompactionsByThread((current) => {
      const previous = current[threadId];
      const status: CompactionStatus = {
        threadId,
        startedAt: next.startedAt ?? previous?.startedAt ?? now,
        updatedAt: next.updatedAt ?? now,
        automatic: next.automatic ?? previous?.automatic,
        turnId: next.turnId ?? previous?.turnId,
        message: next.message,
        phase: next.phase,
      };
      const updated = { ...current, [threadId]: status };
      compactionsRef.current = updated;
      return updated;
    });
  }, []);

  const reportCompactionFailure = useCallback((threadId: string, message: string, turnId?: string) => {
    const normalizedMessage = message.trim() || '上下文压缩失败';
    updateCompactionStatus(threadId, { phase: 'failed', message: normalizedMessage, turnId });
    setLastError(`上下文压缩失败：${normalizedMessage}`);
    const key = `${threadId}:${turnId ?? normalizedMessage}`;
    if (notifiedCompactionFailuresRef.current.has(key)) return;
    notifiedCompactionFailuresRef.current.add(key);
    const threadTitle = threadsRef.current.find((thread) => thread.id === threadId)?.title ?? 'Codex 任务';
    void notifyCompactionFailed({ threadId, threadTitle, message: normalizedMessage }, notificationStore.record);
  }, [notificationStore, updateCompactionStatus]);

  const observeCompactionSnapshot = useCallback((payload: unknown, threadId: string) => {
    const items = contextCompactionItemsFromThreadPayload(payload);
    const nextItems = new Map(items.map((item) => [item.id, item.completed]));
    const previousItems = seenCompactionItemsRef.current[threadId];
    seenCompactionItemsRef.current[threadId] = nextItems;
    if (previousItems) {
      for (const item of items) {
        const previousCompleted = previousItems.get(item.id);
        const isNew = !previousItems.has(item.id);
        const becameComplete = previousCompleted === false && item.completed === true;
        if (item.completed === false && isNew) {
          if (item.turnId) {
            compactionTurnIdsRef.current[threadId] ??= new Set();
            compactionTurnIdsRef.current[threadId].add(item.turnId);
          }
          updateCompactionStatus(threadId, {
            phase: 'running',
            turnId: item.turnId,
            message: '正在压缩上下文',
            automatic: item.source === 'automatic',
          });
        } else if (item.completed === true && (isNew || becameComplete)) {
          updateCompactionStatus(threadId, {
            phase: 'succeeded',
            turnId: item.turnId,
            message: '上下文压缩完成',
            automatic: item.source === 'automatic',
          });
        }
      }
    }

    const active = compactionsRef.current[threadId];
    if (!active || !['requested', 'running', 'retrying'].includes(active.phase)) return;
    const outer = record(payload);
    const thread = record(outer?.thread) ?? outer;
    const turns = Array.isArray(thread?.turns) ? thread.turns : [];
    const activeTurn = [...turns].reverse().map(record).find((turn) => turn && isActiveTurnStatus(turn.status));
    const latestTurn = record(turns.at(-1));
    if (!activeTurn && latestTurn && String(latestTurn.status ?? '').toLowerCase().includes('fail')) {
      const error = record(latestTurn.error);
      reportCompactionFailure(threadId, stringValue(error?.message, error?.additionalDetails) ?? '上下文压缩失败', stringValue(latestTurn.id, latestTurn.turnId));
    }
  }, [reportCompactionFailure, updateCompactionStatus]);

  const setCurrentTurn = useCallback((threadId: string, turnId?: string) => {
    const next = turnIdsAfterSnapshot(turnIdsRef.current, threadId, turnId);
    if (next === turnIdsRef.current) return;
    turnIdsRef.current = next;
    setTurnIds(next);
  }, []);

  const updateThreadState = useCallback((threadId: string, state: ThreadState,
    runtime?: Partial<Pick<RemoteThread, 'currentTurnStartedAt' | 'lastTurnDurationMs' | 'mobileManaged' | 'mobileRuntimeActive'>>,
  ) => {
    const updated = sortThreads(threadsRef.current.map(thread =>
      thread.id === threadId ? { ...thread, state, updatedAt: Date.now(), ...runtime } : thread,
    ));
    threadsRef.current = updated;
    setThreads(updated);
  }, []);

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

  const replaceThreadsAndSyncAttention = useCallback((nextThreads: RemoteThread[]) => {
    const nextIds = new Set(nextThreads.map((thread) => thread.id));
    for (const threadId of Object.keys(attentionStateByThreadRef.current)) {
      if (!nextIds.has(threadId)) clearThreadAttentionNotification(threadId);
    }
    threadsRef.current = nextThreads;
    setThreads(nextThreads);
    for (const thread of nextThreads) {
      const waiting = thread.state === 'waiting_approval' || thread.state === 'waiting_input';
      const tracked = attentionStateByThreadRef.current[thread.id] !== undefined
        || notifiedAttentionStateByThreadRef.current[thread.id] !== undefined
        || attentionNotificationTimersRef.current[thread.id] !== undefined;
      if (waiting || tracked) updateAttentionNotification(thread.id, thread.state);
    }
  }, [clearThreadAttentionNotification, updateAttentionNotification]);

  const applyThreadSnapshot = useCallback((snapshot: NormalizedThreadPayload, desktopEvent = false) => {
    const incoming = snapshot.thread;
    if (!incoming || indexSync.wasRemoved(incoming.id)) return;
    const previous = threadsRef.current.find(candidate => candidate.id === incoming.id);
    const thread = desktopEvent ? preserveIndexedProject(previous, incoming) : incoming;
    if (previous && keepObservedTurn(snapshot, turnIdsRef.current[thread.id], terminalMessageTurnsRef.current)) {
      replaceThreadsAndSyncAttention(sortThreads(upsertById(threadsRef.current, {
        ...thread, state: previous.state, currentTurnStartedAt: previous.currentTurnStartedAt, updatedAt: Math.max(thread.updatedAt, previous.updatedAt),
        lastTurnDurationMs: previous.lastTurnDurationMs, mobileRuntimeActive: previous.mobileRuntimeActive,
      })));
      return;
    }
    if (thread.assistant !== 'antigravity') questionReplies.observeHistory(thread.id, snapshot.messages);
    if (snapshot.completedTurnId) terminalMessageTurnsRef.current.add(`${thread.id}\u0000${snapshot.completedTurnId}`);
    setCurrentTurn(thread.id, snapshot.currentTurnId);
    replaceThreadsAndSyncAttention(sortThreads(upsertById(threadsRef.current, thread)));
  }, [indexSync, replaceThreadsAndSyncAttention, setCurrentTurn, questionReplies]);

  const forgetAntigravityThread = useCallback((threadId: string) => {
    if (!threadId.startsWith('antigravity:')) return;
    replaceThreadsAndSyncAttention(threadsRef.current.filter(thread => thread.id !== threadId));
    setMessagesByThread(current => {
      const { [threadId]: removed, ...remaining } = current;
      return removed ? remaining : current;
    });
    setHistoryByThread(current => {
      const { [threadId]: removed, ...remaining } = current;
      return removed ? remaining : current;
    });
    if (selectedThreadRef.current === threadId) {
      selectedThreadRef.current = null;
      setSelectedThreadId(null);
    }
  }, [replaceThreadsAndSyncAttention]);

  const deleteAntigravityThread = useCallback(async (threadId: string) => {
    if (!config) throw new Error('电脑未连接。');
    const result = await deviceRequest<{ threadId: string }>({ ...config, serverUrl: socketRef.current?.serverUrl ?? config.serverUrl },
      'antigravity/thread/delete', { threadId });
    if (result.threadId !== threadId) throw new Error('电脑未确认删除，请刷新列表核对。');
    forgetAntigravityThread(threadId);
  }, [config, forgetAntigravityThread]);

  const renameThread = useCallback(async (threadId: string, title: string) => {
    if (!config || phase !== 'connected') throw new Error('电脑未连接。');
    const result = await deviceRequest<{ threadId: string; title: string; scope: 'desktop' | 'companion' }>(
      { ...config, serverUrl: socketRef.current?.serverUrl ?? config.serverUrl }, 'thread/rename', { threadId, title });
    const expectedScope = threadId.startsWith('antigravity:') ? 'companion' : 'desktop';
    if (result.threadId !== threadId || result.title !== title || result.scope !== expectedScope)
      throw new Error('电脑未确认改名，请刷新列表核对。');
    replaceThreadsAndSyncAttention(threadsRef.current.map(thread => thread.id === threadId ? { ...thread, title: result.title } : thread));
  }, [config, phase, replaceThreadsAndSyncAttention]);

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
        pendingMessageDeltaTimerRef.current = window.setTimeout(flushPendingMessageDeltas, 32);
      }
    },
    [flushPendingMessageDeltas],
  );

  const handleEvent = useCallback(
    (method: string, rawParams: unknown) => {
      const params = record(rawParams);
      const threadId = eventThreadId(params);
      const turnId = eventTurnId(params);
      const item = record(params?.item);
      const itemId = stringValue(params?.itemId, item?.id) ?? `${turnId ?? 'turn'}_${method}`;
      const lowerMethod = method.toLowerCase();
      const isBufferedTextDelta = method === 'item/reasoning/summaryTextDelta'
        || method === 'item/reasoning/textDelta'
        || method === 'item/plan/delta'
        || method === 'item/mcpToolCall/progress'
        || method === 'turn/diff/updated'
        || (lowerMethod.includes('agentmessage') && lowerMethod.includes('delta'))
        || lowerMethod.includes('outputdelta');
      if (!isBufferedTextDelta) flushPendingMessageDeltas();

      if ((method === 'thread/started' || method === 'desktop/threadSnapshot') && params?.thread) {
        const normalized = normalizeThreadPayload({ thread: params.thread });
        if (normalized.thread && !indexSync.wasRemoved(normalized.thread.id)) {
          observeCompactionSnapshot({ thread: params.thread }, normalized.thread.id);
          const latestTodo = latestPlanMessage(normalized.messages);
          if (latestTodo) setTodoByThread((current) => ({ ...current, [normalized.thread!.id]: latestTodo }));
          applyThreadSnapshot(normalized, method === 'desktop/threadSnapshot');
          if (selectedThreadRef.current === normalized.thread.id) {
            const observedTurnId = normalized.currentTurnId ?? normalized.messages.at(-1)?.turnId;
            setMessagesByThread((current) => ({ ...current, [normalized.thread!.id]: reconcileThreadSnapshot(current[normalized.thread!.id] ?? [], normalized.messages, normalized.thread!.id, observedTurnId) }));
            if (normalized.thread.model) setSelectedModelState(normalized.thread.model);
            if (normalized.thread.effort) setSelectedEffortState(normalized.thread.effort);
            if (normalized.thread.permissionMode) applyPermissionModeSnapshot(normalized.thread.id, normalized.thread.permissionMode);
          }
        }
        return;
      }
      if (method === 'thread/status/changed' && threadId) {
        if (turnId && turnIdsRef.current[threadId] && turnId !== turnIdsRef.current[threadId]) return;
        const nextState = stateFromStatus(params?.status);
        updateThreadState(threadId, nextState);
        updateAttentionNotification(threadId, nextState);
        if (!['running', 'waiting_approval', 'waiting_input'].includes(nextState)) {
          setCurrentTurn(threadId);
        }
        return;
      }
      if (method === 'thread/tokenUsage/updated' && threadId) {
        const tokenUsage = record(params?.tokenUsage);
        const total = record(tokenUsage?.total);
        if (total) {
          setThreads((current) => {
            const updated = current.map((thread) => thread.id === threadId ? {
              ...thread,
              tokenUsage: {
                totalTokens: Number(total.totalTokens ?? 0),
                inputTokens: Number(total.inputTokens ?? 0),
                outputTokens: Number(total.outputTokens ?? 0),
                reasoningOutputTokens: Number(total.reasoningOutputTokens ?? 0),
              },
            } : thread);
            threadsRef.current = updated;
            return updated;
          });
        }
        return;
      }
      if (method === 'turn/started' && threadId && turnId) {
        if (terminalMessageTurnsRef.current.has(`${threadId}\u0000${turnId}`)) return;
        setCurrentTurn(threadId, turnId);
        const turn = record(params?.turn);
        const startedAt = timestamp(turn?.startedAt ?? turn?.turnStartedAtMs ?? turn?.startedAtMs ?? params?.startedAtMs ?? Date.now());
        if (turnHasContextCompaction(turn)) {
          compactionTurnIdsRef.current[threadId] ??= new Set();
          compactionTurnIdsRef.current[threadId].add(turnId);
          updateCompactionStatus(threadId, { phase: 'running', startedAt, turnId, automatic: !compactionsRef.current[threadId] });
        }
        updateThreadState(threadId, 'running', { currentTurnStartedAt: startedAt,
          ...(params?.mobileRuntimeActive === true ? { mobileManaged: true, mobileRuntimeActive: true } : {}) });
        updateAttentionNotification(threadId, 'running');
        return;
      }
      if (method === 'turn/completed' && threadId) {
        if (turnId) terminalMessageTurnsRef.current.add(`${threadId}\u0000${turnId}`);
        const turn = record(params?.turn);
        const activeTurn = turnIdsRef.current[threadId];
        const belongsToPreviousTurn = Boolean(activeTurn && turnId && activeTurn !== turnId);
        const failed = String(turn?.status ?? '').toLowerCase() === 'failed';
        const quotaLimited = turn?.quotaLimited === true;
        const error = record(turn?.error);
        const errorText = stringValue(error?.message, error?.additionalDetails, params?.message);
        const turnStatus = String(turn?.status ?? '').toLowerCase();
        const trackedCompaction = Boolean(turnId && compactionTurnIdsRef.current[threadId]?.has(turnId));
        const activeCompaction = compactionsRef.current[threadId];
        const isCompactionTurn = trackedCompaction || (Boolean(activeCompaction) && ['requested', 'running', 'retrying'].includes(activeCompaction.phase) && turnHasContextCompaction(turn));
        if (!belongsToPreviousTurn && isCompactionTurn) {
          if (failed || turnStatus.includes('interrupt')) {
            reportCompactionFailure(threadId, errorText ?? (turnStatus.includes('interrupt') ? '上下文压缩被中断' : '上下文压缩失败'), turnId);
          } else {
            updateCompactionStatus(threadId, { phase: 'succeeded', message: '上下文压缩完成', turnId });
          }
          if (turnId) compactionTurnIdsRef.current[threadId]?.delete(turnId);
        }
        const durationMs = reportedTurnDuration(turn);
        const completedThreadState: ThreadState = quotaLimited ? 'quota_limited' : failed ? 'error' : 'idle';
        if (!belongsToPreviousTurn) {
          setCurrentTurn(threadId);
          updateThreadState(threadId, completedThreadState, { currentTurnStartedAt: undefined, lastTurnDurationMs: durationMs });
        }
        setMessagesByThread((current) => {
          const completed = messagesForThread(threadId, current[threadId] ?? []).map((message) => {
            if (turnId && message.turnId && message.turnId !== turnId) return message;
            const finished = message.status === 'streaming'
              ? { ...message, status: failed ? ('failed' as const) : ('complete' as const), completedAt: Date.now() }
              : message;
            return durationMs != null && turnId && message.turnId === turnId
              ? { ...finished, turnDurationMs: durationMs } : finished;
          });
          if (failed && errorText) {
            return { ...current, [threadId]: upsertLiveItem(completed, {
              id: `${turnId ?? 'turn'}_error`,
              threadId,
              turnId,
              role: 'system',
              content: errorText,
              createdAt: Date.now(),
              timestampSource: 'live',
              status: 'failed',
              toolName: '错误',
            }) };
          }
          return { ...current, [threadId]: completed };
        });
        if (belongsToPreviousTurn) return;
        if (failed && errorText && !isCompactionTurn && !quotaLimited) setLastError(errorText);
        const completedThread = threadsRef.current.find((thread) => thread.id === threadId);
        const threadTitle = completedThread?.title ?? 'Codex 任务';
        // Subagent turns are implementation detail activity of their parent task.
        // Notifying every child completion creates noisy “task completed” alerts
        // that open the child instead of the task the user is following.
        if (!isCompactionTurn && shouldNotifyThreadCompletion(completedThread)) {
          const notificationKey = `${threadId}:${turnId ?? String(turn?.completedAt ?? turn?.startedAt ?? '')}`;
          if (!notifiedTurnIdsRef.current.has(notificationKey)) {
            notifiedTurnIdsRef.current.add(notificationKey);
            void notifyTurnFinished({
              threadId,
              threadTitle,
              status: quotaLimited ? 'quota_limited' : String(turn?.status ?? (failed ? 'failed' : 'completed')),
              durationMs,
              eventId: turnId ?? String(turn?.completedAt ?? turn?.startedAt ?? 'latest'),
            }, notificationStore.record).then((shown) => {
              if (!shown) {
                notifiedTurnIdsRef.current.delete(notificationKey);
                if (!quotaLimited && Capacitor.isNativePlatform()) setLastError('Android 通知未能发送，请检查通知权限及通知分类的声音设置');
              }
            });
          }
        }
        clearThreadAttentionNotification(threadId);
        return;
      }
      if (method === 'error' && threadId) {
        const error = record(params?.error);
        if (params?.quotaLimited === true && params.willRetry === false) {
          updateThreadState(threadId, 'quota_limited');
          setCurrentTurn(threadId);
          clearThreadAttentionNotification(threadId);
          return;
        }
        const errorText = stringValue(error?.message, error?.additionalDetails) ?? 'Codex turn 发生错误';
        const activeCompaction = compactionsRef.current[threadId];
        const belongsToCompaction = Boolean(activeCompaction && ['requested', 'running', 'retrying'].includes(activeCompaction.phase)
          && (!turnId || !activeCompaction.turnId || activeCompaction.turnId === turnId || compactionTurnIdsRef.current[threadId]?.has(turnId)));
        if (belongsToCompaction) {
          if (params?.willRetry === true) {
            updateCompactionStatus(threadId, { phase: 'retrying', message: `发生错误，Codex 正在重试：${errorText}`, turnId });
            setLastError(`上下文压缩遇到错误，正在重试：${errorText}`);
          } else {
            reportCompactionFailure(threadId, errorText, turnId);
            updateThreadState(threadId, 'error');
          }
          return;
        }
        setLastError(errorText);
        if (params?.willRetry !== true) updateThreadState(threadId, 'error');
        return;
      }
      if ((method === 'thread/compacted' || method === 'context/compacted') && threadId) {
        updateCompactionStatus(threadId, { phase: 'succeeded', message: '上下文压缩完成', turnId });
        return;
      }
      if (method === 'item/reasoning/summaryTextDelta' && threadId) {
        appendDelta(threadId, turnId, itemId, textFromContent(params?.delta), 'system', '思考梗概', 'reasoning');
        return;
      }
      if (method === 'item/reasoning/textDelta' && threadId) {
        appendDelta(threadId, turnId, `${itemId}_detail`, textFromContent(params?.delta), 'system', '思考详情', 'reasoning');
        return;
      }
      if (method === 'item/plan/delta' && threadId) {
        appendDelta(threadId, turnId, itemId, textFromContent(params?.delta), 'system', '计划', 'plan');
        return;
      }
      if (method === 'turn/plan/updated' && threadId) {
        const plan = Array.isArray(params?.plan) ? params.plan : [];
        const text = plan.map((entry) => {
          const row = record(entry);
          return `${String(row?.status ?? 'pending')} · ${String(row?.step ?? '')}`;
        }).join('\n');
        if (text) {
          const id = `${turnId ?? 'turn'}_plan`;
          const planMessage: RemoteMessage = {
            id,
            threadId,
            turnId,
            role: 'system',
            content: [typeof params?.explanation === 'string' ? params.explanation : '', text].filter(Boolean).join('\n'),
            createdAt: Date.now(),
            timestampSource: 'live',
            status: 'streaming',
            toolName: '计划',
            itemType: 'plan',
            detail: rawParams,
            collapsible: true,
          };
          setTodoByThread((current) => ({ ...current, [threadId]: planMessage }));
          setMessagesByThread((current) => ({
            ...current,
            [threadId]: upsertLiveItem(messagesForThread(threadId, current[threadId] ?? []), planMessage),
          }));
        }
        return;
      }
      if (method === 'item/mcpToolCall/progress' && threadId) {
        appendDelta(threadId, turnId, itemId, textFromContent(params?.message), 'tool', 'MCP 进度');
        return;
      }
      if (method === 'turn/diff/updated' && threadId && turnId) {
        appendDelta(threadId, turnId, `${turnId}_diff`, textFromContent(params?.diff), 'tool', '本轮 Diff');
        return;
      }
      if (method === 'item/fileChange/patchUpdated' && threadId) {
        const normalized = itemToMessage(
          { type: 'fileChange', id: itemId, changes: params?.changes, status: 'inProgress' },
          threadId,
          turnId ?? 'turn',
          0,
        );
        if (normalized) {
          normalized.status = 'streaming';
          setMessagesByThread((current) => ({
            ...current,
            [threadId]: dedupeMessages(upsertLiveItem(messagesForThread(threadId, current[threadId] ?? []), normalized)),
          }));
        }
        return;
      }
      if ((method === 'item/started' || method === 'item/completed') && threadId && item) {
        const terminalItemKey = `${threadId}\u0000${itemId}`;
        if (method === 'item/started') {
          if (terminalMessageItemsRef.current.has(terminalItemKey)
            || (turnId && terminalMessageTurnsRef.current.has(`${threadId}\u0000${turnId}`))) return;
        } else {
          terminalMessageItemsRef.current.add(terminalItemKey);
          terminalMessageItemsRef.current.add(`${terminalItemKey}_detail`);
        }
        if (isContextCompactionItem(item)) {
          if (turnId) {
            compactionTurnIdsRef.current[threadId] ??= new Set();
            compactionTurnIdsRef.current[threadId].add(turnId);
          }
          if (method === 'item/started') {
            updateCompactionStatus(threadId, {
              phase: 'running',
              startedAt: typeof params?.startedAtMs === 'number' ? params.startedAtMs : Date.now(),
              turnId,
              automatic: !compactionsRef.current[threadId],
            });
          } else {
            updateCompactionStatus(threadId, {
              phase: 'succeeded',
              updatedAt: typeof params?.completedAtMs === 'number' ? params.completedAtMs : Date.now(),
              turnId,
              message: '上下文压缩完成',
            });
          }
          return;
        }
        const normalized = itemToMessage(item, threadId, turnId ?? 'turn', 0, Date.now(), method === 'item/started');
        const timingKey = `${threadId}:${turnId ?? 'turn'}:${itemId}`;
        if (method === 'item/started') {
          itemStartedAtRef.current[timingKey] = typeof params?.startedAtMs === 'number' ? params.startedAtMs : Date.now();
        }
        if (normalized) {
          if (method === 'item/started') {
            normalized.status = 'streaming';
            normalized.createdAt = itemStartedAtRef.current[timingKey] ?? normalized.createdAt;
            normalized.timestampSource = 'live';
          } else {
            const completedAt = typeof params?.completedAtMs === 'number' ? params.completedAtMs : Date.now();
            const startedAt = itemStartedAtRef.current[timingKey];
            normalized.createdAt = startedAt ?? completedAt;
            normalized.timestampSource = 'live';
            normalized.completedAt = completedAt;
            if (normalized.durationMs == null && startedAt != null) normalized.durationMs = Math.max(0, completedAt - startedAt);
            delete itemStartedAtRef.current[timingKey];
          }
          setMessagesByThread((current) => ({
            ...current,
            [threadId]: dedupeMessages(upsertLiveItem(
              normalized.role === 'user'
                ? matchPendingUsers(messagesForThread(threadId, current[threadId] ?? []), [normalized])
                : messagesForThread(threadId, current[threadId] ?? []),
              normalized,
            )),
          }));
        }
        return;
      }
      if (threadId && method.includes('agentMessage') && method.toLowerCase().includes('delta')) {
        appendDelta(threadId, turnId, itemId, textFromContent(params?.delta), 'assistant');
        return;
      }
      if (threadId && method.toLowerCase().includes('outputdelta')) {
        appendDelta(threadId, turnId, itemId, textFromContent(params?.delta), 'tool', '命令输出');
      }
    },
    [notificationStore, indexSync, appendDelta, applyThreadSnapshot, clearThreadAttentionNotification, flushPendingMessageDeltas, observeCompactionSnapshot, reportCompactionFailure, setCurrentTurn, updateAttentionNotification, updateCompactionStatus, updateThreadState],
  );

  const releaseSelection = useCallback((threadId: string) => {
    if (selectedThreadRef.current !== threadId) return;
    socketRef.current?.send({ type: 'thread.close', threadId });
    selectedThreadRef.current = null;
    setSelectedThreadId(null);
    setHistoryLoadingByThread(current => ({ ...current, [threadId]: false }));
  }, [socketRef]);

  const finishReconnect = useCallback((requestId?: string) => {
    const threadId = indexSync.finish(requestId, selectedThreadRef.current);
    if (!threadId) return;
    if (!threadsRef.current.some(t => t.id === threadId)) {
      releaseSelection(threadId);
      return;
    }
    socketRef.current?.send({
      type: 'thread.open', requestId: beginNotificationVisit(threadId), threadId,
      historyLimit: 20, knownTurnIds: knownTurnIds(messagesForThread(threadId, messagesByThreadRef.current[threadId] ?? [])),
    });
    socketRef.current?.send({ type: 'thread.diff.get', requestId: createRequestId('diff'), threadId });
  }, [beginNotificationVisit, indexSync, releaseSelection, socketRef]);

  const handleMessage = useCallback(
    (message: ServerMessage) => {
      if (historyReader.receive(message)) return;
      if (message.type === 'sync.replay') {
        if (message.syncVersion !== syncVersionRef.current) return;
        for (const event of message.events) handleMessageRef.current(event);
        syncCursorRef.current = Math.max(syncCursorRef.current, message.toCursor);
        const list = indexSync.replayed(message.requestId, threadIndexVersionRef.current);
        if (list) socketRef.current?.send(list);
        return;
      }
      if (message.type === 'sync.reset') {
        syncVersionRef.current = message.syncVersion;
        syncCursorRef.current = message.latestCursor;
        threadIndexVersionRef.current = undefined;
        socketRef.current?.send(indexSync.afterReset(selectedThreadRef.current));
        return;
      }
      if (message.type !== 'welcome' && message.syncVersion && syncVersionRef.current && message.syncVersion !== syncVersionRef.current) {
        syncVersionRef.current = message.syncVersion;
        syncCursorRef.current = 0;
      }
      if (typeof message.syncCursor === 'number' && message.syncCursor <= syncCursorRef.current) return;
      switch (message.type) {
        case 'welcome': {
          imagePreviews.clear();
          usageSwitching.current = message.codexAccountSwitching === true;
          cancelUsageRequest();
          setUsage(null);
          if (usageSwitching.current) setUsageStatus('正在切换账号，稍后自动读取新额度。');
          else if (message.codexReady) refreshUsage();
          setCompatibility(message.codexCompatibility);
          setDeviceAccess(message.deviceAccess);
          setAntigravityAvailable(message.antigravityAvailable === true);
          setAntigravityAttachments(message.antigravityAttachments === true);
          attachmentCleanupRef.current = message.attachmentCleanup === true;
          setHostVersion(message.version);
          setArchiveSupported(message.archiveManagement === true);
          setDesktopOnly(message.desktopOnly === true);
          mobileManagedSupportedRef.current = message.mobileManagedThreads === true;
          setHandoffSupported(message.threadHandoff === true);
          setHandoffResult(undefined);
          setDesktopIpcReady(message.desktopIpcReady);
          const projectMenus = message.desktopOnly === true && message.projectCreation === true;
          setDesktopProjectMenus(projectMenus);
          projectRequests.reset(!projectMenus || message.serverId !== serverIdRef.current);
          setCodexReady(message.codexReady);
          setLastError('');
          setPhaseDetail(message.codexReady ? '' : 'Bridge 已连接，但 Codex app-server 尚未就绪');
          const serverChanged = Boolean(serverIdRef.current && serverIdRef.current !== message.serverId);
          if (serverChanged || !message.desktopOnly) setDesktopProjectMap(undefined);
          if (serverChanged) {
            indexSync.reset();
            questionReplies.reset();
            selectedThreadRef.current = null;
            setSelectedThreadId(null);
            replaceThreadsAndSyncAttention([]);
            setMessagesByThread({});
            setHistoryByThread({});
            turnIdsRef.current = {};
            setTurnIds({});
            pendingMessageDeltasRef.current.clear();
            terminalMessageItemsRef.current.clear();
            terminalMessageTurnsRef.current.clear();
            threadIndexVersionRef.current = undefined;
            syncCursorRef.current = 0;
          }
          serverIdRef.current = message.serverId;
          const sameSyncVersion = !serverChanged && Boolean(message.syncVersion && syncVersionRef.current === message.syncVersion);
          if (!sameSyncVersion) {
            threadIndexVersionRef.current = undefined;
            syncCursorRef.current = 0;
          }
          syncVersionRef.current = message.syncVersion;
          if (message.syncVersion) {
            socketRef.current?.send(indexSync.begin(selectedThreadRef.current,
              sameSyncVersion ? message.syncVersion : undefined,
              sameSyncVersion ? syncCursorRef.current : undefined));
          } else {
            socketRef.current?.send(indexSync.list(selectedThreadRef.current, undefined, true));
          }
          socketRef.current?.send({ type: 'models.list', requestId: createRequestId('models') });
          socketRef.current?.send({ type: 'prompt.queue.list', requestId: createRequestId('queue') });
          break;
        }
        case 'codex.compatibility':
          setCompatibility(message.status);
          break;
        case 'status':
          if (typeof message.desktopIpcReady === 'boolean') setDesktopIpcReady(message.desktopIpcReady);
          setCodexReady(message.codexReady);
          if (message.codexReady) {
            setPhase('connected');
            setPhaseDetail('');
            setLastError('');
            refreshUsage();
            socketRef.current?.send(syncVersionRef.current
              ? { type: 'threads.sync', requestId: createRequestId('threads-sync'), knownVersion: threadIndexVersionRef.current }
              : { type: 'threads.list', requestId: createRequestId('threads') });
          } else {
            const detail = message.detail || 'Bridge 已连接，但 Codex app-server 尚未就绪';
            setPhaseDetail(detail);
            if (!usageSwitching.current) setLastError(detail);
          }
          break;
        case 'threads':
        case 'threads.snapshot': {
          syncChecks.settle(message.requestId, true);
          if (message.type === 'threads.snapshot') threadIndexVersionRef.current = message.version;
          setDesktopProjectMap(previous => nextDesktopProjectMap(previous, message.desktopProjectMap));
          indexSync.observe(message.threads);
          replaceThreadsAndSyncAttention(mergeThreadSummaries(threadsRef.current, message.threads, true, turnIdsRef.current));
          finishReconnect(message.requestId);
          break;
        }
        case 'threads.delta': {
          const action = deltaAction(threadIndexVersionRef.current, message.baseVersion, message.version);
          syncChecks.settle(message.requestId, action === 'apply' || action === 'duplicate');
          if (action === 'ignore') break;
          if (action === 'resync') {
            const resync = indexSync.recoverGap(message.requestId);
            if (resync) socketRef.current?.send(resync);
            break;
          }
          if (action === 'apply') {
            threadIndexVersionRef.current = message.version;
            if (message.desktopProjectMap !== undefined) {
              setDesktopProjectMap(previous => nextDesktopProjectMap(previous, message.desktopProjectMap));
            }
            for (const id of message.removedIds) {
              indexSync.remove(id);
              releaseSelection(id);
            }
            indexSync.observe(message.upserts);
            replaceThreadsAndSyncAttention(mergeThreadSummaries(
              threadsRef.current.filter(thread => !message.removedIds.includes(thread.id)),
              message.upserts, false, turnIdsRef.current,
            ));
          }
          finishReconnect(message.requestId);
          break;
        }
        case 'archive.result':
          archiveRequests.current.get(message.requestId)?.resolve(message);
          if (message.threadId && typeof message.archived === 'boolean') {
            setQueueReceipt(message.archived ? '电脑已归档这段对话' : '电脑已恢复这段对话');
            if (message.archived) {
              indexSync.remove(message.threadId);
              releaseSelection(message.threadId);
              replaceThreadsAndSyncAttention(threadsRef.current.filter(thread => thread.id !== message.threadId));
            }
            socketRef.current?.send({ type: 'threads.sync', requestId: createRequestId('threads-sync') });
          }
          break;
        case 'usage.result':
          if (message.requestId === usageRequest.current) {
            cancelUsageRequest();
            setUsage(message.usage);
            setUsageStatus('');
          }
          break;
        case 'projects':
          projectRequests.receive(message);
          break;
        case 'models': {
          setModels(message.models);
          break;
        }
        case 'skills':
          setSkills(message.skills.filter((skill) => skill.enabled));
          break;
        case 'prompt.queue': {
          const grouped: Record<string, PromptQueueItem[]> = {};
          for (const item of message.items) (grouped[item.threadId] ??= []).push(item);
          setPromptQueueByThread(grouped);
          break;
        }
        case 'prompt.desktopQueued':
          sendReceipts.settle(message.requestId, true);
          setQueueReceipt('已加入桌面队列 · ' + message.queueId.slice(-8));
          if (message.threadId === selectedThreadRef.current) setLastError('');
          break;
        case 'prompt.queued':
          sendReceipts.settle(message.requestId, true);
          setPromptQueueByThread((current) => ({
            ...current,
            [message.threadId]: dedupeQueueItems([...(current[message.threadId] ?? []), message.item]),
          }));
          break;
        case 'prompt.queue.updated':
          setPromptQueueByThread((current) => ({ ...current, [message.threadId]: message.items }));
          break;
        case 'prompt.queue.cancelled':
          setPromptQueueByThread((current) => ({
            ...current,
            [message.threadId]: (current[message.threadId] ?? []).filter((item) => item.id !== message.itemId),
          }));
          break;
        case 'thread.diff':
          setGitDiffByThread((current) => ({ ...current, [message.snapshot.threadId]: message.snapshot }));
          break;
        case 'thread.handoff.done':
          sendReceipts.settle(message.requestId, true);
          setHandoffResult({ threadId: message.threadId, text: message.opened
            ? '电脑已打开这段对话，可以在电脑继续。'
            : '手机已停止占用，请在电脑 Codex 中打开原对话。' });
          break;
        case 'thread.compaction.accepted':
          if (message.requestId) pendingCompactionRequestsRef.current.delete(message.requestId);
          updateCompactionStatus(message.threadId, { phase: 'requested', message: '上下文压缩请求已受理' });
          break;
        case 'thread.settings.updated': {
          sendReceipts.settle(message.requestId, true);
          const change = modelRequest.current;
          if (change && message.requestId === change.id && change.threadId === message.threadId) {
            modelRequest.current = null;
            setModelPending(false);
            const confirmed = message.settings ?? change;
            if (message.settings) {
              setThreads(current => {
                const updated = current.map(thread => thread.id === change.threadId ? { ...thread,
                  model: message.settings?.model ?? undefined,
                  effort: message.settings?.effort ?? undefined,
                  mobileSendOnly: message.settings?.mobileSendOnly === true,
                } : thread);
                threadsRef.current = updated;
                return updated;
              });
            }
            if (selectedThreadRef.current === change.threadId) {
              if (message.settings || confirmed.model) setSelectedModelState(confirmed.model ?? '');
              if (message.settings || confirmed.effort) setSelectedEffortState(confirmed.effort ?? '');
            }
          }
          const pending = message.requestId ? pendingPermissionSettingsRef.current.get(message.requestId) : undefined;
          if (message.requestId) pendingPermissionSettingsRef.current.delete(message.requestId);
          if (pending) {
            const override = permissionModeOverridesRef.current[pending.threadId];
            if (override?.requestId === message.requestId) override.expiresAt = Date.now() + 15_000;
            if (selectedThreadRef.current === pending.threadId) {
              const hasPendingApproval = approvalsRef.current.some((approval) => approval.threadId === pending.threadId);
              showPermissionModeStatus(`已应用“${permissionModeLabel(pending.mode)}”到当前任务${hasPendingApproval ? '；切换前已挂起的审批仍需单独处理' : ''}`);
            }
          }
          break;
        }
        case 'thread': {
          flushPendingMessageDeltas();
          const normalized = normalizeThreadPayload(message.thread);
          if (!normalized.thread || indexSync.wasRemoved(normalized.thread.id)) break;
          sendReceipts.settle(message.requestId, true);
          observeCompactionSnapshot(message.thread, normalized.thread.id);
          const latestTodo = latestPlanMessage(normalized.messages);
          if (latestTodo) setTodoByThread((current) => ({ ...current, [normalized.thread!.id]: latestTodo }));
          applyThreadSnapshot(normalized);
          const isSelectedLiveSnapshot = selectedThreadRef.current === normalized.thread.id && !message.history;
          const observedTurnId = normalized.currentTurnId ?? normalized.messages.at(-1)?.turnId;
          setMessagesByThread((current) => ({
            ...current,
            [normalized.thread!.id]: reconcileThreadSnapshot(
              current[normalized.thread!.id] ?? [], normalized.messages, normalized.thread!.id,
              isSelectedLiveSnapshot ? observedTurnId : undefined,
            ),
          }));
          if (message.history) setHistoryByThread((current) => ({
            ...current,
            [normalized.thread!.id]: { ...message.history!, loaded: true },
          }));
          if (![...olderHistoryRequests.current.values()].includes(normalized.thread.id))
            setHistoryLoadingByThread((current) => ({ ...current, [normalized.thread!.id]: false }));
          const activatesThread = consumeThreadActivationIntent(
            pendingThreadStartRequestsRef.current,
            message.requestId,
          );
          if (activatesThread) {
            setLastError('');
            setSelectedModelState(normalized.thread.model ?? '');
            setSelectedEffortState(normalized.thread.effort ?? '');
            selectedThreadRef.current = normalized.thread.id;
            setSelectedThreadId(normalized.thread.id);
          }
          if (selectedThreadRef.current === normalized.thread.id) {
            const threadId = normalized.thread.id;
            if (activatesThread) {
              setNotificationVisit({ threadId, requestId: message.requestId ?? '', enteredAt: 0, ready: true, store: notificationStore });
            } else if (message.requestId) {
              setNotificationVisit(visit => visit?.threadId === threadId && visit.requestId === message.requestId
                ? { ...visit, ready: true } : visit);
            }
            if (normalized.thread.model) setSelectedModelState(normalized.thread.model);
            if (normalized.thread.model) setSelectedEffortState(normalized.thread.effort ?? '');
            if (normalized.thread.permissionMode) applyPermissionModeSnapshot(normalized.thread.id, normalized.thread.permissionMode);
          }
          break;
        }
        case 'thread.history': {
          if (message.requestId?.startsWith('question-check_')) {
            const snapshot = normalizeThreadPayload({ thread: { id: message.threadId, turns: message.turns } });
            if (questionReplies.checked(message.requestId, message.threadId, snapshot.messages, latestQuestionTurn(message.threadId, message.turns))) {
              // This is a refresh of the latest page, never advance the older-history cursor.
              setMessagesByThread(current => ({ ...current,
                [message.threadId]: reconcileThreadSnapshot(current[message.threadId] ?? [], snapshot.messages, message.threadId),
              }));
            }
            break;
          }
          if (message.requestId) {
            if (olderHistoryRequests.current.get(message.requestId) !== message.threadId) break;
            olderHistoryRequests.current.delete(message.requestId);
          }
          const normalized = normalizeThreadPayload({ thread: { id: message.threadId, turns: message.turns } });
          questionReplies.observeHistory(message.threadId, normalized.messages);
          setMessagesByThread((current) => ({
            ...current,
            [message.threadId]: reconcileMessages(current[message.threadId] ?? [], normalized.messages, 'prepend', message.threadId),
          }));
          setHistoryByThread((current) => ({ ...current, [message.threadId]: { ...message.history, loaded: true } }));
          setHistoryLoadingByThread((current) => ({ ...current, [message.threadId]: false }));
          break;
        }
        case 'turn.started': {
          if (message.requestId?.startsWith('answer_') && !questionReplies.matches(message.requestId, message.threadId)) break;
          sendReceipts.settle(message.requestId, true);
          if (message.requestId?.startsWith('turn_') && message.threadId === selectedThreadRef.current) setLastError('');
          const turn = record(message.turn);
          const turnId = stringValue(turn?.id, turn?.turnId);
          const submittedText = stringValue(turn?.submittedText);
          const displayedText = submittedText && (describeAsyncAnswer(submittedText)?.text ?? visibleUserText(submittedText));
          if (message.requestId) setMessagesByThread(current => ({
            ...current,
            [message.threadId]: (current[message.threadId] ?? []).map(item =>
              item.id === `local_${message.requestId}`
                ? { ...item, deliveryAcknowledged: true, deliveryState: undefined, turnId: turnId ?? item.turnId, content: displayedText ?? item.content } : item),
          }));
          if (isTerminalTurnStatus(turn?.status) || (turnId && terminalMessageTurnsRef.current.has(`${message.threadId}\u0000${turnId}`))) break;
          if (message.threadId.startsWith('antigravity:') && !isActiveTurnStatus(turn?.status)) break;
          if (turnId && turnIdsRef.current[message.threadId] === turnId) break;
          if (turnId) setCurrentTurn(message.threadId, turnId);
          updateThreadState(message.threadId, 'running', { currentTurnStartedAt: timestamp(turn?.startedAt ?? turn?.turnStartedAtMs) });
          updateAttentionNotification(message.threadId, 'running');
          break;
        }
        case 'event':
          if (message.method === 'mail/changed') {
            setMailRevision(revision => revision + 1);
          } else if (message.method === 'antigravity/threadDeleted') {
            const threadId = record(message.params)?.threadId;
            if (typeof threadId === 'string') forgetAntigravityThread(threadId);
          } else if (message.method === 'codex/accountSwitch') {
            const params = record(message.params);
            const switching = params?.switching;
            if (typeof switching !== 'boolean') break;
            imagePreviews.clear();
            usageSwitching.current = switching;
            cancelUsageRequest();
            setUsage(null);
            if (switching) setUsageStatus('正在切换账号，稍后自动读取新额度。');
            else {
              refreshUsage(true);
              if (params?.applied === true) {
                socketRef.current?.send(syncVersionRef.current
                  ? { type: 'threads.sync', requestId: createRequestId('threads-sync'), knownVersion: threadIndexVersionRef.current }
                  : { type: 'threads.list', requestId: createRequestId('threads') });
                const threadId = selectedThreadRef.current;
                if (threadId) socketRef.current?.send({
                  type: 'thread.open', requestId: beginNotificationVisit(threadId), threadId, historyLimit: 20,
                  knownTurnIds: knownTurnIds(messagesForThread(threadId, messagesByThreadRef.current[threadId] ?? [])),
                });
              }
            }
          } else handleEvent(message.method, message.params);
          break;
        case 'approvals.snapshot': {
          const next = message.approvals.map(normalizeApproval);
          const staleIds = new Set(staleApprovalWireIds(approvalsRef.current, next));
          const stale = approvalsRef.current.filter((approval) => staleIds.has(approval.wireId));
          approvalsRef.current = next;
          setApprovals(next);
          for (const approval of stale) {
            const requestId = approvalKey(approval.wireId);
            notificationGuardRef.current.invalidate(`approval:${requestId}`);
            notifiedApprovalIdsRef.current.delete(requestId);
            void queueApprovalCancellation(approval.wireId);
            if (approval.threadId && !next.some((candidate) => candidate.threadId === approval.threadId)) {
              clearThreadAttentionNotification(approval.threadId);
              if (turnIdsRef.current[approval.threadId]) updateThreadState(approval.threadId, 'running');
            }
          }
          break;
        }
        case 'approval': {
          const normalized = normalizeApproval(message.approval);
          const next = [...approvalsRef.current.filter(a => a.wireId !== normalized.wireId), normalized];
          approvalsRef.current = next;
          setApprovals(next);
          const attention = normalized.method === 'item/tool/requestUserInput' ? 'waiting_input' : 'waiting_approval';
          if (normalized.threadId) updateThreadState(normalized.threadId, attention);
          const notificationKey = approvalKey(message.approval.requestId);
          if (normalized.threadId) {
            notificationGuardRef.current.invalidate(`attention:${normalized.threadId}`);
            const pendingTimer = attentionNotificationTimersRef.current[normalized.threadId];
            if (pendingTimer !== undefined) window.clearTimeout(pendingTimer);
            delete attentionNotificationTimersRef.current[normalized.threadId];
              attentionStateByThreadRef.current[normalized.threadId] = attention;
            delete notifiedAttentionStateByThreadRef.current[normalized.threadId];
            // Cancel unconditionally: an older async coarse schedule may have posted before
            // its Promise callback had a chance to record notifiedAttentionState.
            void queueAttentionCancellation(normalized.threadId, 'approval');
          }
          if (!notifiedApprovalIdsRef.current.has(notificationKey)) {
            notifiedApprovalIdsRef.current.add(notificationKey);
            const ticket = notificationGuardRef.current.begin(`approval:${notificationKey}`);
            void settleGuardedNotification({
              guard: notificationGuardRef.current,
              ticket,
              queue: notificationQueueRef.current,
              operationKey: `approval:${notificationKey}`,
              schedule: () => notifyApprovalRequested(message.approval, notificationStore.record),
              isRelevant: () => approvalsRef.current.some((approval) => approval.id === normalized.id),
              cancel: () => cancelApprovalNotification(normalized.wireId),
            }).then((result) => {
              if (result === 'shown') return;
              notifiedApprovalIdsRef.current.delete(notificationKey);
              if (result === 'failed') setLastError('Android 审批通知未能发送，请检查通知权限及通知分类的声音设置');
            });
          }
          break;
        }
        case 'approval.resolved': {
          const resolved = approvalsRef.current.find((approval) => approval.wireId === message.approvalRequestId);
          const remaining = approvalsRef.current.filter((approval) => approval.wireId !== message.approvalRequestId);
          approvalsRef.current = remaining;
          setApprovals(remaining);
          const resolvedNotificationKey = approvalKey(message.approvalRequestId);
          notificationGuardRef.current.invalidate(`approval:${resolvedNotificationKey}`);
          notifiedApprovalIdsRef.current.delete(resolvedNotificationKey);
          void queueApprovalCancellation(message.approvalRequestId);
          if (resolved?.threadId) {
            const stillWaiting = remaining.some((approval) => approval.threadId === resolved.threadId);
            if (stillWaiting) {
              attentionStateByThreadRef.current[resolved.threadId] = 'waiting_approval';
              updateThreadState(resolved.threadId, 'waiting_approval');
            } else {
              clearThreadAttentionNotification(resolved.threadId);
              if (turnIdsRef.current[resolved.threadId]) updateThreadState(resolved.threadId, 'running');
            }
          }
          break;
        }
        case 'error': {
          if (message.requestId?.startsWith('projects_')) {
            projectRequests.fail(message.requestId, message.message);
            break;
          }
          if (message.requestId?.startsWith('question-check_')) {
            questionReplies.checked(message.requestId, message.threadId);
            break;
          }
          if (message.requestId?.startsWith('answer_')) {
            if (message.threadId && !questionReplies.matches(message.requestId, message.threadId)) break;
            questionReplies.reject(message.requestId, message.threadId, message.code);
            sendReceipts.settle(message.requestId, false);
            break;
          }
          if (message.requestId?.startsWith('usage_')) {
            if (message.requestId === usageRequest.current) {
              cancelUsageRequest();
              const failure = codexUsageFailure(message.message, message.code);
              if (failure.clearQuota) setUsage(null);
              setUsageStatus(failure.status);
            }
            break;
          }
          if (message.requestId) {
            const fallback = indexSync.replayed(message.requestId);
            if (fallback) {
              socketRef.current?.send(fallback);
              break;
            }
          }
          if (syncChecks.settle(message.requestId, false)) break;
          sendReceipts.settle(message.requestId, false);
          const sendRefused = message.code === 'usage_limit_reached' || message.code === 'desktop_turn_active' || message.code === 'desktop_state_unconfirmed';
          if (sendRefused && message.requestId?.startsWith('turn_')) {
            const localId = `local_${message.requestId}`;
            if (message.threadId) {
              const threadId = message.threadId;
              setMessagesByThread(current => ({ ...current,
                [threadId]: (current[threadId] ?? []).filter(item => item.id !== localId || !canDiscardLocalMessage(item)),
              }));
              if (message.code === 'usage_limit_reached') {
                updateThreadState(threadId, 'quota_limited');
                setCurrentTurn(threadId);
              }
            }
            if (!message.threadId || selectedThreadRef.current === message.threadId) setLastError(message.message);
            break;
          }
          if (message.requestId?.startsWith('turn_') && message.code !== 'submission_state_unknown') {
            const localId = `local_${message.requestId}`;
            setMessagesByThread(current => {
              const entry = Object.entries(current).find(([, items]) => items.some(item => item.id === localId && canDiscardLocalMessage(item)));
              if (!entry) return current;
              const [threadId, items] = entry;
              return { ...current, [threadId]: items.map(item => item.id === localId ? { ...item, deliveryState: undefined, status: 'failed' } : item) };
            });
          }
          const historyThreadId = message.requestId && olderHistoryRequests.current.get(message.requestId);
          if (historyThreadId && message.requestId) {
            olderHistoryRequests.current.delete(message.requestId);
            setHistoryLoadingByThread(current => ({ ...current, [historyThreadId]: false }));
          }
          const archive = message.requestId && archiveRequests.current.get(message.requestId);
          if (archive) { archive.reject(new Error(message.message)); break; }
          if (message.requestId?.startsWith('usage_')) {
            break;
          }
          if (modelRequest.current && message.requestId === modelRequest.current.id) {
            modelRequest.current = null;
            setModelPending(false);
          }
          const permissionSetting = message.requestId ? pendingPermissionSettingsRef.current.get(message.requestId) : undefined;
          if (message.requestId) pendingPermissionSettingsRef.current.delete(message.requestId);
          if (permissionSetting) {
            const override = permissionModeOverridesRef.current[permissionSetting.threadId];
            if (override?.requestId === message.requestId) {
              delete permissionModeOverridesRef.current[permissionSetting.threadId];
              if (selectedThreadRef.current === permissionSetting.threadId) setSelectedPermissionMode(permissionSetting.previous);
            }
            showPermissionModeStatus(`权限设置失败：[${message.code}] ${message.message}`);
          }
          const compactionThreadId = message.requestId ? pendingCompactionRequestsRef.current.get(message.requestId) : undefined;
          if (message.requestId) {
            pendingCompactionRequestsRef.current.delete(message.requestId);
            pendingThreadStartRequestsRef.current.delete(message.requestId);
          }
          if (compactionThreadId) reportCompactionFailure(compactionThreadId, `[${message.code}] ${message.message}`);
          else setLastError(`[${message.code}] ${message.message}`);
          break;
        }
        case 'pong':
          break;
      }
      if (typeof message.syncCursor === 'number') syncCursorRef.current = Math.max(syncCursorRef.current, message.syncCursor);
    },
    [imagePreviews, notificationStore, beginNotificationVisit, indexSync, releaseSelection, finishReconnect, applyPermissionModeSnapshot, applyThreadSnapshot, sendReceipts, syncChecks, projectRequests, cancelUsageRequest, clearThreadAttentionNotification, flushPendingMessageDeltas, forgetAntigravityThread, handleEvent, observeCompactionSnapshot, refreshUsage, replaceThreadsAndSyncAttention, reportCompactionFailure, setCurrentTurn, setSelectedPermissionMode, showPermissionModeStatus, updateAttentionNotification, updateCompactionStatus, updateThreadState],
  );
  handleMessageRef.current = handleMessage;

  useEffect(() => {
    questionReplies.reset();
    projectRequests.reset(true);
    setDesktopProjectMenus(false);
    setDesktopProjectMap(undefined);
    if (!config) {
      setHydratedConfig(null);
      setPhase('idle');
      return;
    }

    let cancelled = false;
    let closeSession: (() => void) | undefined;
    const scope = cacheScope(config.serverUrl, config.pairingToken);
    indexSync.reset();
    const cacheEpoch = beginCache(scope);

    setModels([]);
    cancelUsageRequest();
    lastUsageFallback.current = 0;
    usageSwitching.current = false;
    setUsage(null);
    setUsageStatus('');
    setSkills([]);
    setSelectedModelState('');
    setSelectedEffortState('');
    setSelectedPermissionMode('auto');
    setTodoByThread({});
    setPromptQueueByThread({});
    setGitDiffByThread({});
    setApprovals([]);
    approvalsRef.current = [];
    notificationGuardRef.current.reset();
    notifiedApprovalIdsRef.current.clear();
    notifiedTurnIdsRef.current.clear();
    for (const timer of Object.values(attentionNotificationTimersRef.current)) window.clearTimeout(timer);
    attentionNotificationTimersRef.current = {};
    attentionStateByThreadRef.current = {};
    notifiedAttentionStateByThreadRef.current = {};
    setTurnIds({});
    turnIdsRef.current = {};
    pendingMessageDeltasRef.current.clear();
    terminalMessageItemsRef.current.clear();
    terminalMessageTurnsRef.current.clear();
    setLastError('');
    setCompactionsByThread({});
    compactionsRef.current = {};
    compactionTurnIdsRef.current = {};
    pendingCompactionRequestsRef.current.clear();
    pendingThreadStartRequestsRef.current.clear();
    pendingPermissionSettingsRef.current.clear();
    permissionModeOverridesRef.current = {};
    showPermissionModeStatus('');
    notifiedCompactionFailuresRef.current.clear();
    seenCompactionItemsRef.current = {};

    void (async () => {
      const cached = await loadRemoteCache(scope);
      if (cancelled || !isCurrentCache(cacheEpoch)) return;
      setDesktopProjectMap(cached?.desktopProjectMap);
      if (cached) {
        setModels(Array.isArray(cached.models) ? cached.models : []);
        setThreads(cached.threads);
        threadsRef.current = cached.threads;
        setMessagesByThread(cached.messagesByThread);
        setHistoryByThread(cached.historyByThread);
        setSelectedThreadId(cached.selectedThreadId);
        selectedThreadRef.current = cached.selectedThreadId;
        const cachedThread = cached.threads.find(thread => thread.id === cached.selectedThreadId);
        setSelectedModelState(cachedThread?.model ?? '');
        setSelectedEffortState(cachedThread?.effort ?? '');
        serverIdRef.current = cached.serverId;
        syncVersionRef.current = cached.syncVersion;
        syncCursorRef.current = cached.syncCursor;
        threadIndexVersionRef.current = resumeThreadIndex(cached);
      } else {
        setThreads([]);
        threadsRef.current = [];
        setMessagesByThread({});
        setHistoryByThread({});
        setSelectedThreadId(null);
        selectedThreadRef.current = null;
        serverIdRef.current = undefined;
        syncVersionRef.current = undefined;
        syncCursorRef.current = 0;
        threadIndexVersionRef.current = undefined;
      }
      olderHistoryRequests.current.clear();
      setHistoryLoadingByThread({});
      markCacheHydrated(cached?.desktopProjectMap);
      setHydratedConfig(config);

      closeSession = openSession(config, {
        onMessage: (message) => handleMessageRef.current(message),
        onRemoteUnavailable: () => {
          if (!/^(https|wss):\/\//i.test(config.serverUrl) || Date.now() - lastUsageFallback.current < 45_000) return;
          lastUsageFallback.current = Date.now();
          refreshUsage();
        },
        onResume: socket => {
          refreshUsage();
          const threadId = selectedThreadRef.current;
          const syncVersion = syncVersionRef.current;
          if (syncVersion) {
            socket.send({
              type: 'sync.resume', requestId: createRequestId('resume'), syncVersion,
              cursor: syncCursorRef.current, threadIds: threadId ? [threadId] : [],
            });
          } else if (threadId) {
            socket.send({
              type: 'thread.open', requestId: beginNotificationVisit(threadId), threadId,
              historyLimit: 20, knownTurnIds: knownTurnIds(messagesForThread(threadId, messagesByThreadRef.current[threadId] ?? [])),
            });
          }
        },
        onPhase: (nextPhase, detail) => {
          if (nextPhase !== 'connected') {
            historyReader.disconnect();
            if (olderHistoryRequests.current.size) {
              olderHistoryRequests.current.clear();
              setHistoryLoadingByThread({});
            }
            setNotificationVisit(undefined);
            projectRequests.reset(detail === REVOKED_CONNECTION);
            if (detail === REVOKED_CONNECTION) setDesktopProjectMap(undefined);
            questionReplies.disconnect();
            sendReceipts.disconnect();
            syncChecks.disconnect();
            setArchiveSupported(false);
            for (const request of archiveRequests.current.values()) request.reject(new Error('连接已断开，请重连后查看已归档列表核对。'));
            setCodexReady(false);
            setThreads(current => current.some(t => t.sharedTurnId)
              ? current.map(t => t.sharedTurnId ? { ...t, sharedTurnId: undefined } : t) : current);
            modelRequest.current = null;
            setModelPending(false);
            if (nextPhase === 'offline' || detail === REVOKED_CONNECTION) {
              cancelUsageRequest();
              setUsage(null);
              setUsageStatus(detail === REVOKED_CONNECTION ? detail : '手机离线，额度暂不可用。');
            }
          } else {
            setUsageStatus(current => current === '电脑未连接' ? '' : current);
          }
        },
        onAppActive: () => {
          for (const thread of threadsRef.current) {
            if (thread.state === 'waiting_approval' || thread.state === 'waiting_input')
              updateAttentionNotification(thread.id, thread.state);
          }
        },
      });
    })();

    return () => {
      cancelled = true;
      projectRequests.cancel();
      cancelUsageRequest();
      questionReplies.disconnect();
      sendReceipts.disconnect();
      syncChecks.disconnect();
      for (const request of archiveRequests.current.values()) request.reject(new Error('连接已关闭。'));
      closeSession?.();
    };
  }, [config, beginNotificationVisit, indexSync, openSession, sendReceipts, setPhase, syncChecks, projectRequests, beginCache, isCurrentCache, markCacheHydrated, cancelUsageRequest, refreshUsage, setSelectedPermissionMode, showPermissionModeStatus, updateAttentionNotification]);

  useEffect(() => {
    if (!config || config !== hydratedConfig) return;
    return scheduleCache({
        schema: 4,
        savedAt: Date.now(),
        serverId: serverIdRef.current,
        syncVersion: syncVersionRef.current,
        syncCursor: syncCursorRef.current,
        threadIndexVersion: threadIndexVersionRef.current ?? 0,
        projectIndexFormat: threadIndexVersionRef.current !== undefined ? 1 : undefined,
        desktopProjectMap,
        selectedThreadId,
        threads,
        models,
        messagesByThread,
        historyByThread,
    });
  }, [config, desktopProjectMap, historyByThread, hydratedConfig, messagesByThread, models, scheduleCache, selectedThreadId, threads]);


  const selectThread = useCallback((threadId: string | null) => {
    indexSync.cancelOpen();
    setNotificationVisit(undefined);
    const previous = selectedThreadRef.current;
    if (previous && previous !== threadId) socketRef.current?.send({ type: 'thread.close', threadId: previous });
    selectedThreadRef.current = threadId;
    setSelectedThreadId(threadId);
    const cachedThread = threadsRef.current.find(candidate => candidate.id === threadId);
    setSelectedModelState(cachedThread?.model ?? '');
    setSelectedEffortState(cachedThread?.effort ?? '');
    if (!threadId) return;
    setThreads((current) => current.map((thread) => (thread.id === threadId ? { ...thread, unread: 0 } : thread)));
    setHistoryLoadingByThread((current) => ({ ...current, [threadId]: true }));
    const sent = socketRef.current?.send({
      type: 'thread.open', requestId: beginNotificationVisit(threadId, true), threadId,
      historyLimit: 20, knownTurnIds: knownTurnIds(messagesForThread(threadId, messagesByThreadRef.current[threadId] ?? [])),
    });
    if (!sent) setHistoryLoadingByThread((current) => ({ ...current, [threadId]: false }));
    socketRef.current?.send({ type: 'thread.diff.get', requestId: createRequestId('diff'), threadId });
    const thread = threads.find((candidate) => candidate.id === threadId);
    setSelectedModelState(thread?.model ?? '');
    setSelectedEffortState(thread?.effort ?? '');
    const override = permissionModeOverridesRef.current[threadId];
    if (override && override.expiresAt > Date.now()) setSelectedPermissionMode(override.mode);
    else setSelectedPermissionMode(thread?.permissionMode ?? 'auto');
    showPermissionModeStatus('');
    if (thread?.cwd && thread.assistant !== 'antigravity') socketRef.current?.send({ type: 'skills.list', requestId: createRequestId('skills'), cwd: thread.cwd });
  }, [beginNotificationVisit, indexSync, setSelectedPermissionMode, showPermissionModeStatus, threads]);

  const loadOlderHistory = useCallback(() => {
    const threadId = selectedThreadRef.current;
    if (!threadId) return false;
    const history = historyByThreadRef.current[threadId];
    if (!history?.hasMore || historyLoadingByThread[threadId]
        || [...olderHistoryRequests.current.values()].includes(threadId)) return false;
    const requestId = createRequestId('history');
    const sent = socketRef.current?.send({
      type: 'thread.history', requestId, threadId,
      cursor: history.nextCursor ?? undefined, limit: 20,
      knownTurnIds: knownTurnIds(messagesForThread(threadId, messagesByThreadRef.current[threadId] ?? [])),
    });
    if (!sent) return false;
    olderHistoryRequests.current.set(requestId, threadId);
    setHistoryLoadingByThread((current) => ({ ...current, [threadId]: true }));
    return true;
  }, [historyLoadingByThread]);

  const attachmentUploads = useMemo(() => new AttachmentUploads(), [config]);
  const uploadAttachments = useCallback(async (files: File[], inboxId?: string[], threadId?: string, onProgress?: (progress: AttachmentProgress) => void) => {
    if (files.length === 0 && !inboxId) return { attachments: [] as MessageAttachment[], dispatched: () => {} };
    if (!config) throw new Error('请先连接电脑。');
    const socket = socketRef.current;
    const serverUrl = socket?.serverUrl ?? config.serverUrl;
    const serverId = serverIdRef.current;
    const syncVersion = syncVersionRef.current;
    const deleteAfterTurn = deleteAttachmentsAfterTurn && attachmentCleanupRef.current;
    const checkConnection = () => {
      if (!socket || socketRef.current !== socket || serverId !== serverIdRef.current || syncVersion !== syncVersionRef.current) {
        throw new Error('电脑连接已变化，消息未发送，请重试。');
      }
    };
    checkConnection();
    const batch = await (threadId ? attachmentUploads : new AttachmentUploads()).prepare({
      scope: JSON.stringify([threadId, serverUrl, serverId, syncVersion, deleteAfterTurn]),
      files, inboxId, onProgress,
      registerInbox: id => registerInboxUpload({ ...config, serverUrl }, id),
      uploadFile: (file, report) => {
        checkConnection();
        return uploadRemoteFile({
          serverUrl, token: config.pairingToken, file, fileName: file.name, deleteAfterTurn, onProgress: report,
        });
      },
    });
    checkConnection();
    const attachments: MessageAttachment[] = batch.uploads.map(upload => ({
      type: upload.mimeType.startsWith('image/') ? 'image' : 'file',
      uploadId: upload.uploadId, fileName: upload.fileName, mimeType: upload.mimeType, localPath: upload.path,
    }));
    return { attachments, dispatched: batch.dispatched };
  }, [attachmentUploads, config, deleteAttachmentsAfterTurn]);

  const sendMessage = useCallback(async (content: string, files: File[] = [], deliveryMode: PromptDeliveryMode = 'auto',
    waitForReceipt = false, inboxId?: string[], onUpload?: (progress: AttachmentProgress) => void,
    question?: { requestId: string; turnId?: string }): Promise<boolean> => {
    const threadId = selectedThreadRef.current;
    const text = content.trim();
    if (!threadId || (!text && files.length === 0 && !inboxId)) return false;
    const antigravity = threadsRef.current.find(thread => thread.id === threadId)?.assistant === 'antigravity';
    if (!antigravity && usageSwitching.current) {
      if (!question) setLastError('正在切换 Codex 账号，连接恢复后即可发送。');
      return false;
    }
    if (antigravity && (deliveryMode !== 'auto' || (!antigravityAttachments && (files.length || inboxId)))) {
      setLastError(deliveryMode === 'auto' ? '更新电脑配套服务后即可发送 Antigravity 附件。' : '请等 Antigravity 当前轮结束后再发送。');
      return false;
    }
    if (modelRequest.current?.threadId === threadId) {
      if (!question) setLastError('正在确认模型设置，请稍后再发送。');
      return false;
    }
    const expectedTurnId = deliveryMode === 'steer' ? turnIdsRef.current[threadId] : undefined;
    const sharedControl = expectedTurnId && threadsRef.current.find(t => t.id === threadId)?.sharedTurnId === expectedTurnId;

    const appendLocalSystemMessage = (title: string, body: string) => {
      const localMessage: RemoteMessage = {
        id: `local_${title}_${Date.now()}`,
        threadId,
        role: 'system',
        content: body,
        createdAt: Date.now(),
        timestampSource: 'live',
        status: 'complete',
        toolName: title,
        collapsible: true,
      };
      setMessagesByThread((current) => ({ ...current, [threadId]: [...messagesForThread(threadId, current[threadId] ?? []), localMessage] }));
    };

    const command = antigravity ? '' : text;
    const downloadMatch = command.match(/^\/download\s+(.+)$/i);
    if (downloadMatch) {
      if (!config) return false;
      try {
        const result = await saveHostFile({ serverUrl: config.serverUrl, token: config.pairingToken }, downloadMatch[1]!.trim());
        appendLocalSystemMessage('文件下载', `${result.fileName} · ${result.size.toLocaleString('zh-CN')} bytes`);
        return true;
      } catch (error) {
        setLastError(error instanceof Error ? error.message : '文件下载失败');
        return false;
      }
    }

    if (command === '/compact') {
      const requestId = createRequestId('compact');
      pendingCompactionRequestsRef.current.set(requestId, threadId);
      updateCompactionStatus(threadId, { phase: 'requested', message: '正在请求上下文压缩', automatic: false });
      const sent = socketRef.current?.send({ type: 'thread.compact', requestId, threadId });
      if (!sent) {
        pendingCompactionRequestsRef.current.delete(requestId);
        reportCompactionFailure(threadId, '当前未连接，无法压缩上下文');
      }
      return Boolean(sent);
    }
    if (command === '/status') {
      const thread = threads.find((candidate) => candidate.id === threadId);
      const elapsed = thread?.currentTurnStartedAt ? Math.max(0, Date.now() - thread.currentTurnStartedAt) : undefined;
      appendLocalSystemMessage('会话状态', [
        `状态：${threadStateLabel(thread?.state ?? 'idle')}`,
        `目录：${thread?.cwd || '未知'}`,
        `模型：${selectedModel || '主机默认'}${selectedEffort ? ` · ${selectedEffort}` : ''}`,
        elapsed != null ? `本轮已用时：${Math.floor(elapsed / 1000)} 秒` : '',
        thread?.tokenUsage ? `Token：${thread.tokenUsage.totalTokens.toLocaleString('zh-CN')}（输入 ${thread.tokenUsage.inputTokens.toLocaleString('zh-CN')} / 输出 ${thread.tokenUsage.outputTokens.toLocaleString('zh-CN')}）` : '',
      ].filter(Boolean).join('\n'));
      return true;
    }
    if (command === '/help') {
      appendLocalSystemMessage('手机命令', [
        '/status — 状态、目录、模型、计时和 Token',
        '/compact — 压缩当前上下文',
        '/download <电脑绝对路径> — 下载允许目录内的文件',
        '输入框 ＋ — 上传图片或文件并随任务发送',
        '/models — 列出主机报告的模型',
        '/model:<id> — 切换当前任务模型',
        '/effort:<level> — 切换思考强度',
        '/skills — 列出当前目录技能',
        '/skill:<name> <任务> — 带指定技能开始一轮',
      ].join('\n'));
      return true;
    }
    if (command === '/models') {
      appendLocalSystemMessage('可用模型', models.filter((model) => !model.hidden).map((model) => `${model.model}${model.isDefault ? '（默认）' : ''} — ${model.displayName}`).join('\n') || '主机未返回模型列表');
      return true;
    }
    if (command === '/skills') {
      appendLocalSystemMessage('目录技能', skills.filter((skill) => skill.enabled).map((skill) => `${skill.name} — ${skill.shortDescription || skill.description}`).join('\n') || '当前目录没有启用的技能');
      return true;
    }

    const modelMatch = command.match(/^\/model(?::|\s+)([^\s]+)$/i);
    if (modelMatch) {
      const requested = modelMatch[1] ?? '';
      const model = models.find((candidate) => candidate.model.toLowerCase() === requested.toLowerCase() || candidate.id.toLowerCase() === requested.toLowerCase());
      if (!model) {
        setLastError(`未找到模型：${requested}`);
        return false;
      }
      const effort = model.defaultReasoningEffort ?? '';
      return changeModelSettings(model.model, effort || undefined);
    }

    const effortMatch = command.match(/^\/effort(?::|\s+)([^\s]+)$/i);
    if (effortMatch) {
      const requested = effortMatch[1] ?? '';
      const activeModel = models.find((candidate) => candidate.model === selectedModel || candidate.id === selectedModel);
      const supported = activeModel?.supportedReasoningEfforts.some((option) => option.reasoningEffort === requested);
      if (activeModel && !supported) {
        setLastError(`模型 ${activeModel.displayName || activeModel.model} 不支持思考强度：${requested}`);
        return false;
      }
      return changeModelSettings(undefined, requested);
    }

    let prompt = text;
    let skill: SkillOption | undefined;
    const skillMatch = command.match(/^\/skill:([^\s]+)(?:\s+([\s\S]*))?$/i);
    if (skillMatch) {
      skill = skills.find((candidate) => candidate.name.toLowerCase() === skillMatch[1]?.toLowerCase());
      if (!skill) {
        setLastError(`未找到技能：${skillMatch[1]}`);
        return false;
      }
      prompt = skillMatch[2]?.trim() || `请使用 ${skill.name} 技能处理当前任务。`;
    }

    const socket = socketRef.current;
    if (!socket) {
      if (!question) setLastError('当前未连接，消息没有发送');
      return false;
    }
    const requestId = question?.requestId ?? createRequestId('turn');
    const clientUserMessageId = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : createRequestId('message');
    const localId = `local_${requestId}`;
    const attachmentCount = files.length + (inboxId?.length ?? 0);
    const showInChat = deliveryMode !== 'queue';
    const updateLocalMessage = (change: (item: RemoteMessage) => RemoteMessage | undefined) => {
      if (!showInChat) return;
      setMessagesByThread(current => {
        const items = current[threadId];
        const index = items?.findIndex(item => item.id === localId) ?? -1;
        if (!items || index < 0) return current;
        const original = items[index]!;
        const next = change(original);
        if (next === original) return current;
        return { ...current, [threadId]: [...items.slice(0, index), ...(next ? [next] : []), ...items.slice(index + 1)] };
      });
    };
    if (showInChat) {
      const asyncAnswer = describeAsyncAnswer(prompt);
      const localMessage: RemoteMessage = {
        id: localId,
        threadId,
        turnId: expectedTurnId ?? (asyncAnswer ? turnIdsRef.current[threadId] : undefined),
        itemType: deliveryMode === 'steer' ? 'steeringUserMessage' : 'userMessage',
        role: 'user',
        content: asyncAnswer?.text ?? (prompt || `请查看我上传的 ${attachmentCount} 个文件。`),
        ...(asyncAnswer ? { asyncAnswerIds: asyncAnswer.ids } : {}),
        createdAt: Date.now(),
        timestampSource: 'live',
        status: 'complete',
        deliveryState: attachmentCount ? 'uploading' : waitForReceipt ? 'sending' : undefined,
        detail: { clientUserMessageId },
      };
      setMessagesByThread(current => ({
        ...current, [threadId]: [...messagesForThread(threadId, current[threadId] ?? []), localMessage],
      }));
    }
    let attachments: MessageAttachment[] = [];
    let dispatched: (() => void) | undefined;
    if (attachmentCount) {
      try {
        ({ attachments, dispatched } = await uploadAttachments(files, inboxId, threadId, onUpload));
      } catch (error) {
        updateLocalMessage(() => undefined);
        if (selectedThreadRef.current === threadId) setLastError(error instanceof Error ? error.message : '文件上传失败');
        return false;
      }
    }
    const answerReceipt = question ? sendReceipts.wait(requestId, 30_000) : undefined;
    const sent = socketRef.current === socket && socket.send({
      type: 'turn.start',
      requestId,
      threadId,
      text: prompt || `请查看这 ${attachments.length} 个附件。`,
      clientUserMessageId,
      deliveryMode,
      ...(expectedTurnId ? { expectedTurnId } : {}),
      ...(question?.turnId ? { questionTurnId: question.turnId } : {}),
      ...(sharedControl ? { sharedControl: true } : {}),
      ...(!antigravity && !desktopOnly && selectedModel ? { model: selectedModel } : {}),
      ...(!antigravity && !desktopOnly && selectedEffort ? { effort: selectedEffort } : {}),
      ...(skill ? { skill: { name: skill.name, path: skill.path } } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(!antigravity && !desktopOnly ? {
        summary: 'concise',
        ...(!isPairedDeviceToken(config?.pairingToken) ? { permissionMode: selectedPermissionMode } : {}),
      } : {}),
    });
    if (!sent) {
      if (question) sendReceipts.settle(requestId, false);
      updateLocalMessage(() => undefined);
      if (!question && selectedThreadRef.current === threadId) setLastError('当前未连接，消息没有发送');
      return false;
    }
    dispatched?.();
    if (attachments.length) {
      updateLocalMessage(item => ({
        ...item, attachments: optimisticAttachmentsFromUploads(attachments), deliveryState: waitForReceipt ? 'sending' : undefined,
      }));
    }
    if (!waitForReceipt) {
      if (showInChat) updateThreadState(threadId, 'running');
      return true;
    }
    const accepted = await (answerReceipt ?? sendReceipts.wait(requestId, 30_000, () => {
      if (selectedThreadRef.current === threadId) setLastError('未收到电脑发送回执，草稿已保留。请先查看对话再重发。');
    }));
    if (question && !accepted) {
      updateLocalMessage(item => item.deliveryAcknowledged ? item : undefined);
      return false;
    }
    updateLocalMessage(item => item.deliveryState === 'sending'
      ? { ...item, deliveryState: accepted ? undefined : 'unconfirmed' }
      : item);
    if (accepted && selectedThreadRef.current === threadId) interactionFeedback('send');
    return accepted;
  }, [antigravityAttachments, changeModelSettings, desktopOnly, config, models, reportCompactionFailure, selectedEffort, selectedModel, selectedPermissionMode, skills, threads, updateCompactionStatus, updateThreadState, uploadAttachments, sendReceipts]);

  const answerQuestions = useCallback<AnswerQuestions>((group, answers, custom, checkOnly) => {
    const threadId = selectedThreadRef.current;
    const thread = threadsRef.current.find(item => item.id === threadId);
    if (!threadId || !thread || thread.assistant === 'antigravity') return;
    const turnId = turnIdsRef.current[threadId];
    const id = questionReplies.begin(threadId, group, answers, custom, messagesByThreadRef.current[threadId] ?? [], turnId, checkOnly);
    if (!id) return;
    const running = ['running', 'waiting_input', 'waiting_approval'].includes(thread.state);
    const steer = thread.mobileManaged ? thread.mobileRuntimeActive === true && codexReady : !(desktopOnly && desktopIpcReady === false);
    const mode = running && turnId && steer && !thread.sharedTurnId ? 'steer' : 'auto';
    void sendMessage(encodeAsyncAnswers(group, answers), [], mode, true, undefined, undefined,
      { requestId: id, turnId: group[0]?.turnId }).then(ok => questionReplies.finish(id, ok), () => questionReplies.finish(id, false));
  }, [questionReplies, sendMessage, codexReady, desktopOnly, desktopIpcReady]);

  const refreshGitDiff = useCallback(() => {
    const threadId = selectedThreadRef.current;
    if (threadId) socketRef.current?.send({ type: 'thread.diff.get', requestId: createRequestId('diff'), threadId });
  }, []);

  const discardLocalMessage = useCallback((threadId: string, messageId: string) => {
    setMessagesByThread(current => ({
      ...current,
      [threadId]: (current[threadId] ?? []).filter(item => item.id !== messageId || !canDiscardLocalMessage(item)),
    }));
  }, []);

  const resumePromptQueue = useCallback(() => {
    const threadId = selectedThreadRef.current;
    if (threadId) socketRef.current?.send({ type: 'prompt.queue.resume', requestId: createRequestId('queue-resume'), threadId });
  }, []);

  const cancelQueuedPrompt = useCallback((itemId: string) => {
    socketRef.current?.send({ type: 'prompt.queue.cancel', requestId: createRequestId('queue-cancel'), itemId });
  }, []);

  const promoteQueuedPrompt = useCallback((itemId: string) => {
    socketRef.current?.send({ type: 'prompt.queue.promote', requestId: createRequestId('queue-promote'), itemId });
  }, []);

  const interrupt = useCallback(() => {
    const threadId = selectedThreadRef.current;
    if (!threadId) return;
    const turnId = turnIds[threadId];
    if (!turnId) {
      setLastError('尚未收到当前 turnId，暂时无法中断');
      return;
    }
    const sent = socketRef.current?.send({
      type: 'turn.interrupt',
      requestId: createRequestId('interrupt'),
      ...(threadsRef.current.find(t => t.id === threadId)?.sharedTurnId === turnId ? { sharedControl: true } : {}),
      threadId,
      turnId,
    });
    if (!sent) setLastError('连接已断开，重新连接后再停止。');
  }, [turnIds]);

  const resolveApproval = useCallback((approvalId: string, decision: ApprovalDecision) => {
    const response = approvalResponse(approvalsRef.current, approvalId, decision, createRequestId('approval'));
    if (!response) {
      setLastError('审批已变更，请核对当前对话和轮次后再操作。');
      return;
    }
    if (!socketRef.current?.send(response)) setLastError('连接已断开，待办仍保留。');
  }, []);

  const startThread = useCallback(async (cwd: string, model?: string, modelProvider?: string, prompt?: string, destination?: 'projectless' | 'newProject', projectName?: string, assistant: Assistant = 'codex', files: File[] = []) => {
    const normalizedCwd = cwd.trim();
    if (!destination && !isAbsoluteHostPath(normalizedCwd)) {
      setLastError('工作目录必须是电脑上的绝对路径');
      return false;
    }
    let attachments: MessageAttachment[];
    try { ({ attachments } = await uploadAttachments(files)); }
    catch (error) { setLastError(error instanceof Error ? error.message : '文件上传失败'); return false; }
    const requestId = createRequestId('thread');
    pendingThreadStartRequestsRef.current.add(requestId);
    const sent = socketRef.current?.send({
      type: 'thread.start',
      prompt: prompt || (attachments.length ? `请查看这 ${attachments.length} 个附件。` : prompt),
      requestId,
      ...(assistant === 'antigravity' ? { assistant } : mobileManagedSupportedRef.current ? { mobileManaged: true, preferDesktop: true } : {}),
      ...(destination ? { destination, projectName } : { cwd: normalizedCwd }),
      ...(model?.trim() ? { model: model.trim() } : {}),
      ...(modelProvider?.trim() ? { modelProvider: modelProvider.trim() } : {}),
      ...(attachments.length ? { attachments } : {}),
    });
    if (!sent) pendingThreadStartRequestsRef.current.delete(requestId);
    if (sent && (assistant === 'antigravity' || mobileManagedSupportedRef.current)) {
      return sendReceipts.wait(requestId, assistant === 'antigravity' ? 30_000 : 85_000, () => {
        pendingThreadStartRequestsRef.current.delete(requestId);
        setLastError('未收到新聊天回执，请先刷新项目列表核对，避免重复提交。');
      });
    }
    return Boolean(sent);
  }, [uploadAttachments, sendReceipts]);

  const handoffThread = useCallback(async (threadId: string) => {
    const requestId = createRequestId('handoff');
    setHandoffResult(undefined);
    if (!socketRef.current?.send({ type: 'thread.handoff', requestId, threadId })) {
      setLastError('连接已断开，未发送移交请求。');
      return;
    }
    await sendReceipts.wait(requestId, 70000, () => setLastError('未收到移交回执，请先在电脑核对原对话。'));
  }, [sendReceipts]);

  const selectModel = useCallback((modelId: string) => {
    if (selectedThreadRef.current?.startsWith('antigravity:')) {
      changeModelSettings(modelId);
      return;
    }
    const model = models.find(option => option.model === modelId);
    if (model) changeModelSettings(model.model, model.defaultReasoningEffort || undefined);
  }, [models, changeModelSettings]);

  const selectEffort = useCallback((effort: string) => {
    changeModelSettings(undefined, effort);
  }, [changeModelSettings]);

  const selectPermissionMode = useCallback(async (permissionMode: PermissionMode) => {
    const threadId = selectedThreadRef.current;
    if (!threadId) return false;
    const previous = selectedPermissionModeRef.current;
    const requestId = createRequestId('permission-settings');
    setSelectedPermissionMode(permissionMode);
    pendingPermissionSettingsRef.current.set(requestId, { threadId, mode: permissionMode, previous });
    permissionModeOverridesRef.current[threadId] = {
      requestId,
      mode: permissionMode,
      expiresAt: Date.now() + 15_000,
    };
    showPermissionModeStatus(`正在应用“${permissionModeLabel(permissionMode)}”…`, false);
    const rollBackUnconfirmedMode = () => {
      if (!pendingPermissionSettingsRef.current.delete(requestId)) return;
      if (permissionModeOverridesRef.current[threadId]?.requestId !== requestId) return;
      delete permissionModeOverridesRef.current[threadId];
      if (selectedThreadRef.current === threadId) setSelectedPermissionMode(previous);
    };
    const receipt = permissionMode === 'full-access' ? sendReceipts.wait(requestId, 30_000, () => {
      rollBackUnconfirmedMode();
      showPermissionModeStatus('电脑未确认权限变更，请核对当前设置。');
    }) : undefined;
    const sent = socketRef.current?.send({
      type: 'thread.settings',
      requestId,
      threadId,
      permissionMode,
    });
    if (!sent) {
      sendReceipts.settle(requestId, false);
      rollBackUnconfirmedMode();
      showPermissionModeStatus('权限设置失败：当前未连接');
    }
    const accepted = receipt ? await receipt : Boolean(sent);
    if (!accepted) rollBackUnconfirmedMode();
    return accepted;
  }, [setSelectedPermissionMode, showPermissionModeStatus, sendReceipts]);

  const loadHostAttachment = useCallback(async (path: string, signal?: AbortSignal, request?: ImageRequest) => {
    if (!config) throw new Error('尚未配置 Host 连接。');
    const primary = fileServerUrl(config.serverUrl);
    const current = fileServerUrl(socketRef.current?.serverUrl ?? primary);
    const session = request ? imagePreviews.signal : undefined;
    const route = (serverUrl: string, timeout: number) => {
      const link = { serverUrl, token: config.pairingToken };
      const signals = [AbortSignal.timeout(timeout)];
      if (signal) signals.push(signal);
      if (session) signals.push(session);
      const stop = AbortSignal.any(signals);
      return request ? imagePreviews.load(link, path, request, stop) : downloadHostFile(link, path, stop);
    };
    try {
      const result = await route(current, current === primary ? 22000 : 5000).catch(error => {
        if (current === primary || signal?.aborted || session?.aborted || (request && imageAccessProblem(error))) throw error;
        return route(primary, 22000);
      });
      session?.throwIfAborted();
      return { ...result, session, url: URL.createObjectURL(result.blob) };
    } catch (error) {
      if (signal?.aborted) throw error;
      if (session?.aborted) throw new Error('连接或账号已变化，请重新加载图片。');
      const problem = imageAccessProblem(error);
      if (problem) throw new HostAttachmentUnavailableError(problem);
      throw new Error('图片暂时无法加载，请重试。');
    }
  }, [config, imagePreviews]);

  const downloadHostAttachment = useCallback(async (path: string) => {
    if (!config) return;
    try {
      await saveHostFile({ serverUrl: socketRef.current?.serverUrl ?? config.serverUrl, token: config.pairingToken }, path);
    } catch (error) {
      setLastError(error instanceof Error ? error.message : '附件下载失败');
    }
  }, [config]);

  const resetRemoteCacheState = useCallback(() => {
    imagePreviews.clear();
    projectRequests.reset(true);
    setDesktopProjectMap(undefined);
    questionReplies.reset();
    setThreads([]);
    threadsRef.current = [];
    setMessagesByThread({});
    messagesByThreadRef.current = {};
    setHistoryByThread({});
    historyByThreadRef.current = {};
    olderHistoryRequests.current.clear();
    setHistoryLoadingByThread({});
    setTodoByThread({});
    setPromptQueueByThread({});
    setGitDiffByThread({});
    setApprovals([]);
    approvalsRef.current = [];
    notificationGuardRef.current.reset();
    notifiedApprovalIdsRef.current.clear();
    notifiedTurnIdsRef.current.clear();
    for (const timer of Object.values(attentionNotificationTimersRef.current)) window.clearTimeout(timer);
    attentionNotificationTimersRef.current = {};
    attentionStateByThreadRef.current = {};
    notifiedAttentionStateByThreadRef.current = {};
    setTurnIds({});
    turnIdsRef.current = {};
    itemStartedAtRef.current = {};
    setCompactionsByThread({});
    compactionsRef.current = {};
    compactionTurnIdsRef.current = {};
    pendingCompactionRequestsRef.current.clear();
    pendingThreadStartRequestsRef.current.clear();
    pendingPermissionSettingsRef.current.clear();
    permissionModeOverridesRef.current = {};
    showPermissionModeStatus('');
    notifiedCompactionFailuresRef.current.clear();
    seenCompactionItemsRef.current = {};
    serverIdRef.current = undefined;
    syncVersionRef.current = undefined;
    syncCursorRef.current = 0;
    threadIndexVersionRef.current = undefined;
  }, [showPermissionModeStatus, projectRequests, imagePreviews]);

  const discardLocalRemoteData = useCallback(async () => {
    socketRef.current?.disconnect();
    notificationStore.dispose();
    const pendingWrites = flushLocalCacheWrites();
    resetRemoteCacheState();
    selectedThreadRef.current = null;
    setSelectedThreadId(null);
    setCompatibility(undefined);
    setDeviceAccess(undefined);
    await pendingWrites;
    await clearRemoteCache();
    clearWebNotificationCenter();
  }, [notificationStore, flushLocalCacheWrites, resetRemoteCacheState]);

  const fullRefresh = useCallback(async () => {
    await flushLocalCacheWrites();
    await clearRemoteCache();
    resetRemoteCacheState();
    markCacheHydrated();
    setPhaseDetail('本地缓存已清空，正在从 Host 全量重新载入');
    socketRef.current?.reconnectNow();
  }, [flushLocalCacheWrites, markCacheHydrated, resetRemoteCacheState]);

  const dismissError = useCallback(() => setLastError(''), []);
  const dismissCompaction = useCallback((threadId: string) => {
    setCompactionsByThread((current) => {
      if (!current[threadId]) return current;
      const next = { ...current };
      delete next[threadId];
      compactionsRef.current = next;
      return next;
    });
  }, []);

  const selectedThread = useMemo(
    () => threads.find((thread) => thread.id === selectedThreadId) ?? null,
    [selectedThreadId, threads],
  );
  const selectedMessagesSelectorRef = useRef<SelectedMessagesSelector | null>(null);
  if (!selectedMessagesSelectorRef.current) selectedMessagesSelectorRef.current = createSelectedMessagesSelector();
  const selectedMessages = selectedMessagesSelectorRef.current(selectedThreadId, messagesByThread, todoByThread);
  const selectedCompaction = selectedThreadId ? (compactionsByThread[selectedThreadId] ?? null) : null;
  const selectedPromptQueue = selectedThreadId ? (promptQueueByThread[selectedThreadId] ?? []) : [];
  const selectedGitDiff = selectedThreadId ? (gitDiffByThread[selectedThreadId] ?? null) : null;
  const selectedSubagents = useMemo(
    () => selectedThreadId ? threads.filter((thread) => thread.parentThreadId === selectedThreadId) : [],
    [selectedThreadId, threads],
  );
  const selectedApprovals = useMemo(
    () => approvals.filter(approval => approval.threadId === selectedThreadId || (!approval.threadId && selectedThread?.assistant !== 'antigravity')),
    [approvals, selectedThreadId, selectedThread?.assistant],
  );
  const running = selectedThread?.state === 'running' || selectedThread?.state === 'waiting_input' || selectedThread?.state === 'waiting_approval';
  const isAntigravity = selectedThread?.assistant === 'antigravity';
  const canSteer = isAntigravity ? false : selectedThread?.mobileManaged ? selectedThread.mobileRuntimeActive === true && codexReady
    : !(desktopOnly && desktopIpcReady === false) || Boolean(phase === 'connected' && selectedThread?.sharedTurnId
      && selectedThread.sharedTurnId === turnIds[selectedThread.id]);
  const canInterrupt = (canSteer || isAntigravity) && Boolean(selectedThreadId && turnIds[selectedThreadId]);

  const threadAttention = useMemo(() => Object.fromEntries(threads.flatMap(thread => {
    const target = attentionForThread(thread, approvals, promptQueueByThread[thread.id] ?? [],
      thread.assistant !== 'antigravity' ? openQuestionGroups(messagesByThread[thread.id] ?? [], questionOutcomes)[0]?.[0]?.id : undefined,
      thread.assistant !== 'antigravity' && desktopOnly && !thread.mobileManaged && desktopIpcReady === false);
    return target ? [[thread.id, target]] : [];
  })), [threads, approvals, promptQueueByThread, messagesByThread, desktopOnly, desktopIpcReady, questionOutcomes]);

  const ready = config != null && hydratedConfig === config;
  return {
    ready,
    phase: ready ? phase : 'idle' as const,
    phaseDetail,
    mailRevision,
    connectionUrl: ready ? connectionUrl : undefined, usingEmqx, lastConnectedAt, routeStats, optimize,
    hostVersion: ready && phase === 'connected' ? hostVersion : '',
    checkConversationSync,
    threadAttention, messagesByThread, notificationCenter,
    notificationView: ready && phase === 'connected' && notificationVisit?.ready
      && notificationVisit.store === notificationStore && notificationVisit.threadId === selectedThreadId
      ? { ...notificationVisit, events: notificationCenter.events } : undefined,
    codexReady,
    compatibility,
    deviceAccess,
    desktopOnly,
    antigravityAvailable,
    antigravityAttachments,
    canSteer,
    archiveSupported, archiveRequest, deleteAntigravityThread, renameThread,
    desktopProjectMenus, desktopProjects, desktopProjectMap, projectListState, projectStatus, refreshProjects, serverId: serverIdRef.current,
    usage, usageStatus, refreshUsage, modelPending,
    queueReceipt,
    dismissReceipt: () => setQueueReceipt(''),
    models,
    skills,
    selectedModel,
    selectedEffort,
    selectedPermissionMode,
    permissionModeStatus,
    threads,
    selectedThread,
    selectedThreadId,
    selectedMessages,
    selectedHistory: selectedThreadId ? (historyByThread[selectedThreadId] ?? null) : null,
    historyLoading: selectedThreadId ? Boolean(historyLoadingByThread[selectedThreadId]) : false,
    selectedCompaction,
    selectedPromptQueue,
    selectedGitDiff,
    selectedSubagents,
    selectedTurnId: selectedThreadId ? turnIds[selectedThreadId] : undefined,
    selectedApprovals,
    running,
    canInterrupt,
    lastError,
    selectThread,
    loadOlderHistory,
    sendMessage,
    answerQuestions,
    questionOutcomes,
    discardLocalMessage,
    cancelQueuedPrompt,
    promoteQueuedPrompt,
    resumePromptQueue,
    refreshGitDiff,
    loadHostAttachment,
    downloadHostAttachment,
    interrupt,
    resolveApproval,
    startThread,
    selectModel,
    handoffThread: handoffSupported ? handoffThread : undefined,
    handoffStatus: handoffResult?.threadId === selectedThread?.id ? handoffResult?.text : undefined,
    selectEffort,
    selectPermissionMode,
    reconnect,
    fullRefresh,
    discardLocalRemoteData,
    dismissError,
    dismissCompaction,
  };
}
