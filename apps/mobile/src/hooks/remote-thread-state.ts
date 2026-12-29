import { type CompactionStatus, type PermissionMode, type RemoteMessage, type RemoteThread, type ThreadState, type ThreadSummary } from '../types/protocol';
import { explicitThreadOwner, parsedTimestamp, record, sortThreads, stringValue, timestamp, type UnknownRecord } from './remote-values';
import { canonicalProjectedItems, itemToMessage, visibleUserText } from './remote-message-items';

export function stateFromStatus(value: unknown): ThreadState {
  const statusRecord = record(value);
  const text = String(statusRecord?.type ?? statusRecord?.status ?? value ?? '').toLowerCase();
  const activeFlags = Array.isArray(statusRecord?.activeFlags) ? statusRecord.activeFlags.map(String) : [];
  if (activeFlags.includes('waitingOnApproval')) return 'waiting_approval';
  if (activeFlags.includes('waitingOnUserInput')) return 'waiting_input';
  if (text === 'quotalimited') return 'quota_limited';
  if (text.includes('progress') || text.includes('running') || text.includes('active')) return 'running';
  if (text.includes('error') || text.includes('fail')) return 'error';
  if (text.includes('notloaded') || text.includes('not_loaded') || text.includes('unloaded')) return 'not_loaded';
  if (text.includes('idle') || text.includes('complete')) return 'idle';
  return 'unknown';
}

export function isActiveTurnStatus(value: unknown): boolean {
  const status = String(value ?? '').trim().toLowerCase().replace(/[^a-z]/g, '');
  return status === 'inprogress' || status === 'running' || status === 'active' || status === 'started';
}

export function isTerminalTurnStatus(value: unknown): boolean {
  return /^(completed|complete|failed|interrupted|cancelled|canceled|aborted)$/i.test(String(value ?? '').trim());
}

function subagentMetadataFromSource(sourceValue: unknown): { parentThreadId?: string; agentNickname?: string; agentRole?: string } {
  const source = record(sourceValue);
  const original = record(source?.original);
  const candidates = [source, original].filter((value): value is UnknownRecord => Boolean(value));
  for (const candidate of candidates) {
    const subagent = record(candidate.subAgent) ?? record(candidate.sub_agent) ?? record(candidate.subagent);
    const spawn = record(subagent?.thread_spawn) ?? record(subagent?.threadSpawn) ?? subagent;
    const parentThreadId = stringValue(spawn?.parent_thread_id, spawn?.parentThreadId, subagent?.parent_thread_id, subagent?.parentThreadId);
    const agentNickname = stringValue(spawn?.agent_nickname, spawn?.agentNickname, subagent?.agent_nickname, subagent?.agentNickname);
    const agentRole = stringValue(spawn?.agent_role, spawn?.agentRole, subagent?.agent_role, subagent?.agentRole);
    if (parentThreadId || agentNickname || agentRole) return { parentThreadId, agentNickname, agentRole };
  }
  return {};
}

function normalizeSummary(thread: ThreadSummary): RemoteThread {
  const sourceMetadata = subagentMetadataFromSource(thread.source);
  return {
    id: thread.id,
    ...(thread.assistant === 'antigravity' ? { assistant: 'antigravity' } : {}),
    title: visibleUserText(thread.name || thread.preview || '未命名任务'),
    preview: visibleUserText(thread.preview),
    cwd: thread.cwd,
    projectLabel: thread.projectLabel,
    projectId: thread.projectId,
    projectRoot: thread.projectRoot,
    ...(typeof thread.projectless === 'boolean' ? { projectless: thread.projectless } : {}),
    ...(typeof thread.mobileManaged === 'boolean' ? { mobileManaged: thread.mobileManaged } : {}),
    ...(thread.model ? { model: thread.model } : {}),
    ...(thread.effort ? { effort: thread.effort } : {}),
    modelProvider: thread.modelProvider,
    updatedAt: timestamp(thread.updatedAt),
    state: stateFromStatus(thread.status),
    unread: 0,
    parentThreadId: thread.parentThreadId ?? sourceMetadata.parentThreadId ?? null,
    agentNickname: thread.agentNickname ?? sourceMetadata.agentNickname ?? null,
    agentRole: thread.agentRole ?? sourceMetadata.agentRole ?? null,
    source: thread.source,
  };
}

export function mergeThreadSummaries(current: RemoteThread[], incoming: ThreadSummary[], replace: boolean, activeTurns?: Readonly<Record<string, string>>): RemoteThread[] {
  const previousById = new Map(current.map((thread) => [thread.id, thread]));
  const merged = incoming.map((thread) => {
    const summary = normalizeSummary(thread);
    const previous = previousById.get(summary.id);
    const keepObservedState = previous && ((summary.state === 'not_loaded' && !['not_loaded', 'unknown'].includes(previous.state))
      || (activeTurns?.[summary.id] && ['running', 'waiting_input', 'waiting_approval'].includes(previous.state)
        && ['idle', 'unknown'].includes(summary.state)));
    previousById.delete(summary.id);
    return {
      ...previous,
      ...summary,
      ...(previous?.mobileSendOnly ? { model: previous.model, effort: previous.effort } : {}),
      state: keepObservedState ? previous.state : summary.state,
      parentThreadId: summary.parentThreadId ?? previous?.parentThreadId ?? null,
      agentNickname: summary.agentNickname ?? previous?.agentNickname ?? null,
      agentRole: summary.agentRole ?? previous?.agentRole ?? null,
      unread: previous?.unread ?? 0,
      currentTurnStartedAt: previous?.currentTurnStartedAt,
      lastTurnDurationMs: previous?.lastTurnDurationMs,
      tokenUsage: previous?.tokenUsage,
      model: summary.assistant === 'antigravity' ? summary.model : previous?.model ?? summary.model,
      effort: previous?.model ? previous.effort : summary.effort,
      permissionMode: previous?.permissionMode,
    };
  });
  return sortThreads(replace ? merged : [...previousById.values(), ...merged]);
}

export function turnIdsAfterSnapshot(current: Record<string, string>, threadId: string, currentTurnId?: string): Record<string, string> {
  if (currentTurnId) return current[threadId] === currentTurnId ? current : { ...current, [threadId]: currentTurnId };
  if (!(threadId in current)) return current;
  const next = { ...current };
  delete next[threadId];
  return next;
}

function permissionModeFromThread(data: UnknownRecord): PermissionMode {
  const settings = record(data.latestThreadSettings) ?? record(data.currentPermissions) ?? {};
  const sandbox = record(settings.sandboxPolicy);
  const reviewer = String(settings.approvalsReviewer ?? 'user');
  if (sandbox?.type === 'dangerFullAccess' && settings.approvalPolicy === 'never') return 'full-access';
  if (sandbox?.type === 'readOnly') return 'read-only';
  if (reviewer === 'guardian_subagent' || reviewer === 'auto_review') return 'guardian-approvals';
  if (record(settings.approvalPolicy)?.granular) return 'granular';
  return 'auto';
}

export function reportedTurnDuration(turn?: UnknownRecord | null): number | undefined {
  if (!turn) return undefined;
  const desktopStart = parsedTimestamp(turn.turnStartedAtMs ?? turn.startedAt);
  const finalStart = parsedTimestamp(turn.finalAssistantStartedAtMs);
  if (!isActiveTurnStatus(String(turn.status ?? '').toLowerCase()) && desktopStart != null && finalStart != null && finalStart >= desktopStart) return finalStart - desktopStart;
  if (typeof turn.durationMs === 'number' && Number.isFinite(turn.durationMs) && turn.durationMs >= 0) return turn.durationMs;
  const start = parsedTimestamp(turn.startedAt ?? turn.turnStartedAtMs ?? turn.startedAtMs);
  const end = parsedTimestamp(turn.completedAt ?? turn.turnCompletedAtMs ?? turn.completedAtMs);
  if (start != null && end != null && start > 0 && end >= start) return end - start;
  return undefined;
}

export type NormalizedThreadPayload = {
  thread: RemoteThread | null;
  messages: RemoteMessage[];
  currentTurnId?: string;
  turnIds?: string[];
  completedTurnId?: string;
};

export function normalizeThreadPayload(payload: unknown): NormalizedThreadPayload {
  const outer = record(payload);
  const threadData = record(outer?.thread) ?? outer;
  if (!threadData) return { thread: null, messages: [] };
  const id = stringValue(threadData.id, threadData.threadId, threadData.conversationId);
  if (!id) return { thread: null, messages: [] };
  const turns = Array.isArray(threadData.turns) ? threadData.turns : [];
  const messages: RemoteMessage[] = [];
  const turnIds: string[] = [];
  let currentTurnId = stringValue(threadData.mobileActiveTurnId);
  let completedTurnId: string | undefined;
  const reportedState = stateFromStatus(threadData.threadRuntimeStatus ?? threadData.status);
  const lastOwnedTurn = [...turns].reverse().find(value => {
    const owner = explicitThreadOwner(value);
    return !owner || owner === id;
  });

  turns.forEach((turnValue, turnIndex) => {
    const turn = record(turnValue);
    if (!turn) return;
    const turnOwner = explicitThreadOwner(turn);
    if (turnOwner && turnOwner !== id) return;
    const turnId = stringValue(turn.id, turn.turnId) ?? `turn_${turnIndex}`;
    const turnStatus = String(turn.status ?? '').toLowerCase();
    turnIds.push(turnId);
    if (turnValue === lastOwnedTurn) {
      if (isActiveTurnStatus(turnStatus)) currentTurnId = turnId;
      if (isTerminalTurnStatus(turnStatus)) {
        completedTurnId = turnId;
        if (currentTurnId === turnId) currentTurnId = undefined;
      }
    }
    const ownedItems = (Array.isArray(turn.items) ? turn.items : []).filter((item) => {
      const itemOwner = explicitThreadOwner(item);
      return !itemOwner || itemOwner === id;
    });
    const turnDurationMs = reportedTurnDuration(turn);
    const items = canonicalProjectedItems(ownedItems);
    items.forEach((item, itemIndex) => {
      const message = itemToMessage(item, id, turnId, itemIndex, timestamp(turn.startedAt ?? turn.turnStartedAtMs ?? turn.startedAtMs, 0), isActiveTurnStatus(turnStatus));
      if (message) {
        if (turnDurationMs != null) message.turnDurationMs = turnDurationMs;
        messages.push(message);
      }
    });
  });

  return {
    thread: {
      id,
      ...(threadData.assistant === 'antigravity' ? { assistant: 'antigravity' } : {}),
      title: stringValue(threadData.name, threadData.title, threadData.preview) ?? '未命名任务',
      preview: stringValue(threadData.preview) ?? '',
      cwd: stringValue(threadData.cwd) ?? '',
      ...(typeof threadData.projectId === 'string' ? { projectId: threadData.projectId } : {}),
      ...(typeof threadData.projectRoot === 'string' ? { projectRoot: threadData.projectRoot } : {}),
      ...(typeof threadData.projectLabel === 'string' ? { projectLabel: threadData.projectLabel } : {}),
      modelProvider: stringValue(threadData.modelProvider) ?? '',
      updatedAt: timestamp(threadData.updatedAt ?? threadData.updated_at),
      state: currentTurnId && reportedState !== 'waiting_input' && reportedState !== 'waiting_approval' && reportedState !== 'quota_limited'
        ? 'running' : reportedState,
      unread: 0,
      parentThreadId: stringValue(threadData.parentThreadId) ?? subagentMetadataFromSource(threadData.source).parentThreadId ?? null,
      agentNickname: stringValue(threadData.agentNickname) ?? subagentMetadataFromSource(threadData.source).agentNickname ?? null,
      agentRole: stringValue(threadData.agentRole) ?? subagentMetadataFromSource(threadData.source).agentRole ?? null,
      ...(typeof threadData.mobileManaged === 'boolean' ? { mobileManaged: threadData.mobileManaged }
        : ['codex-remote-mobile', 'codex-remote-mobile-projectless'].includes(String(threadData.threadSource)) ? { mobileManaged: true } : {}),
      sharedTurnId: currentTurnId && currentTurnId === threadData.sharedTurnId && currentTurnId === record(lastOwnedTurn)?.id
        && isActiveTurnStatus(record(lastOwnedTurn)?.status) ? currentTurnId : undefined,
      sharedDetached: threadData.sharedDetached === true && currentTurnId === threadData.sharedTurnId,
      desktopControlTurnId: threadData.desktopControlTurnId === undefined ? undefined
        : currentTurnId && currentTurnId === threadData.desktopControlTurnId && currentTurnId === record(lastOwnedTurn)?.id
          && isActiveTurnStatus(record(lastOwnedTurn)?.status) ? currentTurnId : null,
      ...(typeof threadData.mobileRuntimeActive === 'boolean' ? { mobileRuntimeActive: threadData.mobileRuntimeActive } : {}),
      ...(typeof threadData.projectless === 'boolean' ? { projectless: threadData.projectless }
        : threadData.threadSource === 'codex-remote-mobile-projectless' ? { projectless: true } : {}),
      ...(record(threadData.latestThreadSettings)?.mobileSendOnly === true ? { mobileSendOnly: true } :
        typeof threadData.model === 'string' ? { mobileSendOnly: false } : {}),
      ...(() => {
        const settings = record(threadData.latestThreadSettings);
        const model = stringValue(settings?.model, threadData.model, threadData.latestModel, outer?.model);
        const effort = stringValue(settings?.effort, threadData.reasoningEffort, threadData.latestReasoningEffort, outer?.reasoningEffort);
        return model ? { model, effort: settings?.effort === null ? undefined : effort } : {};
      })(),
      permissionMode: permissionModeFromThread(threadData),
      source: {
        ...(record(threadData.source) ?? { original: threadData.source ?? null }),
        ...(threadData.threadGoal != null ? { threadGoal: threadData.threadGoal } : {}),
        ...(threadData.latestThreadSettings != null ? { latestThreadSettings: threadData.latestThreadSettings } : {}),
        ...(threadData.currentPermissions != null ? { currentPermissions: threadData.currentPermissions } : {}),
      },
      currentTurnStartedAt: currentTurnId
        ? (() => {
            const activeTurn = record(turns.find((value) => stringValue(record(value)?.id, record(value)?.turnId) === currentTurnId));
            return timestamp(activeTurn?.startedAt ?? activeTurn?.turnStartedAtMs ?? activeTurn?.startedAtMs);
          })()
        : undefined,
    },
    messages,
    currentTurnId,
    turnIds,
    completedTurnId,
  };
}

export function keepObservedTurn(snapshot: NormalizedThreadPayload, currentTurnId: string | undefined, finishedTurns: ReadonlySet<string>): boolean {
  const thread = snapshot.thread;
  if (!thread) return false;
  if (snapshot.currentTurnId && finishedTurns.has(`${thread.id}\u0000${snapshot.currentTurnId}`)) return true;
  if (!currentTurnId || snapshot.currentTurnId === currentTurnId) return false;
  return !snapshot.turnIds?.includes(currentTurnId) || (!snapshot.currentTurnId && !snapshot.completedTurnId);
}

export function eventThreadId(params: UnknownRecord | null): string | undefined {
  const nestedThread = record(params?.thread);
  const nestedConversation = record(params?.conversation);
  const nestedTurn = record(params?.turn);
  const nestedItem = record(params?.item);
  return stringValue(
    params?.threadId,
    params?.conversationId,
    nestedThread?.id,
    nestedThread?.threadId,
    nestedThread?.conversationId,
    nestedConversation?.id,
    nestedTurn?.threadId,
    nestedTurn?.conversationId,
    nestedItem?.threadId,
    nestedItem?.conversationId,
    nestedItem?.ownerThreadId,
    nestedItem?.ownerConversationId,
  );
}

export function eventTurnId(params: UnknownRecord | null): string | undefined {
  const nestedTurn = record(params?.turn);
  return stringValue(params?.turnId, nestedTurn?.id);
}

export function isContextCompactionItem(value: unknown): boolean {
  const item = record(value);
  if (!item) return false;
  const type = String(item.type ?? '').toLowerCase().replace(/[^a-z]/g, '');
  return type === 'contextcompaction' || type === 'compaction' || type === 'compactiontrigger';
}

export function turnHasContextCompaction(value: unknown): boolean {
  const turn = record(value);
  return Array.isArray(turn?.items) && turn.items.some(isContextCompactionItem);
}

export interface ContextCompactionEvidence {
  id: string;
  turnId?: string;
  turnStatus: string;
  completed?: boolean;
  source?: 'manual' | 'automatic';
}

export function contextCompactionItemsFromThreadPayload(payload: unknown): ContextCompactionEvidence[] {
  const outer = record(payload);
  const thread = record(outer?.thread) ?? outer;
  const turns = Array.isArray(thread?.turns) ? thread.turns : [];
  const evidence: ContextCompactionEvidence[] = [];
  turns.forEach((turnValue, turnIndex) => {
    const turn = record(turnValue);
    const turnId = stringValue(turn?.id, turn?.turnId);
    const items = Array.isArray(turn?.items) ? turn.items : [];
    items.forEach((itemValue, itemIndex) => {
      if (!isContextCompactionItem(itemValue)) return;
      const item = record(itemValue);
      const source = item?.source === 'manual' || item?.source === 'automatic' ? item.source : undefined;
      evidence.push({
        id: stringValue(item?.id, item?.itemId) ?? `${turnId ?? `turn_${turnIndex}`}:${itemIndex}`,
        turnId,
        turnStatus: String(turn?.status ?? '').toLowerCase(),
        completed: typeof item?.completed === 'boolean' ? item.completed : undefined,
        source,
      });
    });
  });
  return evidence;
}

export function contextCompactionItemIdsFromThreadPayload(payload: unknown): string[] {
  return contextCompactionItemsFromThreadPayload(payload).map((item) => item.id);
}

export function compactionStatusFromThreadPayload(payload: unknown, now = Date.now()): CompactionStatus | null {
  const outer = record(payload);
  const thread = record(outer?.thread) ?? outer;
  const threadId = stringValue(thread?.id, thread?.threadId);
  const turns = Array.isArray(thread?.turns) ? thread.turns : [];
  if (!threadId) return null;
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = record(turns[index]);
    if (!turn || !turnHasContextCompaction(turn)) continue;
    const status = String(turn.status ?? '').toLowerCase();
    const startedAt = timestamp(turn.startedAt ?? turn.turnStartedAtMs ?? turn.startedAtMs, now);
    const completedAt = timestamp(turn.completedAt ?? turn.completedAtMs, now);
    const turnId = stringValue(turn.id, turn.turnId);
    if (isActiveTurnStatus(status)) {
      return { threadId, phase: 'running', startedAt, updatedAt: now, turnId, automatic: true };
    }
    if ((status.includes('fail') || status.includes('interrupt')) && now - completedAt <= 5 * 60_000) {
      const error = record(turn.error);
      return {
        threadId,
        phase: 'failed',
        startedAt,
        updatedAt: completedAt,
        turnId,
        message: stringValue(error?.message, error?.additionalDetails) ?? (status.includes('interrupt') ? '上下文压缩被中断' : '上下文压缩失败'),
        automatic: true,
      };
    }
    return null;
  }
  return null;
}

export function shouldApplyPermissionModeSnapshot(
  snapshotMode: PermissionMode,
  override: { mode: PermissionMode; expiresAt: number } | undefined,
  now: number,
): boolean {
  return !override || override.expiresAt <= now || override.mode === snapshotMode;
}

export function permissionModeLabel(mode: PermissionMode): string {
  switch (mode) {
    case 'granular': return '严格确认';
    case 'read-only': return '严格审阅 · 只读';
    case 'guardian-approvals': return '替我审阅';
    case 'full-access': return '完全访问';
    default: return '自动 · 工作区';
  }
}

export function threadStateLabel(state: ThreadState): string {
  switch (state) {
    case 'running':
      return '执行中';
    case 'waiting_approval':
      return '待审批';
    case 'waiting_input':
      return '待输入';
    case 'error':
      return '异常';
    case 'quota_limited':
      return '额度达上限';
    case 'idle':
      return '可继续';
    case 'not_loaded':
      return '未载入';
    default:
      return '等待同步';
  }
}
