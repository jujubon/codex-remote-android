import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AttachmentLoader } from '../lib/hostImagePreview';
import { conversationControl, sharedControlFor } from '../lib/threadControl';
import type { ApprovalDecision, ApprovalRequest, CompactionStatus, ConnectionPhase, GitDiffSnapshot, ModelOption, PermissionMode, PromptDeliveryMode, PromptQueueItem, RemoteMessage, RemoteThread, SkillOption, ThreadState } from '../types/protocol';
import { ApprovalCard, AsyncQuestionCard } from './ApprovalCard';
import { pendingTranscript, questionGroupKey, questionGroups, questionKey } from '../lib/asyncQuestions';
import { useQuestionFeedback } from '../hooks/useQuestionFeedback';
import { useVisibleNotifications, type NotificationView } from '../hooks/useVisibleNotifications';
import { closedQuestion, type AnswerQuestions, type QuestionOutcomes } from '../lib/questionReplies';
import { CompactionStatusBar } from './CompactionStatusBar';
import { isContextCompactionItem } from '../hooks/remote-thread-state';
import { orderConversationTurns } from '../hooks/remote-message-sync';
import { SheetGrip } from './SheetGrip';
import { Composer } from './Composer';
import { ConnectionStatus } from './ConnectionStatus';
import { ConversationContextPanel, isContextMessage, latestReasoning } from './ConversationContextPanel';
import { ArchiveIcon, ArrowLeftIcon, BellIcon, ChevronDownIcon, ChevronRightIcon, SearchIcon, ShieldIcon, CloseIcon, MonitorIcon, MoreIcon } from './Icons';
import { AntigravityModelPicker } from './AntigravityModelPicker';
import type { AntigravityModelCatalog } from '../hooks/useAntigravityModels';
import { MessageBubble } from './MessageBubble';
import { ProcessWindow } from './ProcessWindow';
import { AssistantIllustration } from './AssistantIllustration';
import { chatTail, composerOrigin, useChatArrival, useMenuSource } from './chatMotion';
import { GitDiffPanel } from './GitDiffPanel';
import { PromptQueuePanel } from './PromptQueuePanel';
import { TransientActivity } from './TransientActivity';
import type { InboxFile } from '../lib/deviceTools';
import { approvalKey, approvalAttention, type AttentionTarget } from '../lib/attention';
import { afterDialogClose, closeDialogForHandoff } from '../lib/dialogMotion';
import { AssistantSelect } from './AssistantSelect';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { ConfirmationDialog } from './ConfirmationDialog';
import { MessageActionsSheet, MessageLocation, MessageSearchSheet, type MessageToolOptions, type SearchOptions } from './MessageTools';
import { readMessageBookmarks, setMessageBookmark } from '../lib/messageBookmarks';

interface ConversationScreenProps extends MessageToolOptions {
  notificationView?: NotificationView;
  onNotificationSettings?: (threadId: string) => void;
  onAnswerQuestions: AnswerQuestions;
  questionOutcomes: QuestionOutcomes;
  antigravityAttachments?: boolean;
  antigravityModels: AntigravityModelCatalog;
  draftKey: string;
  loginPending?: boolean;
  controlUnavailable?: boolean;
  inboxFile?: InboxFile[];
  loadInboxPreview: (id: string, signal: AbortSignal) => Promise<Blob>;
  onClearInboxFile: (id: string) => void;
  attention?: AttentionTarget;
  attentionStatus?: AttentionTarget;
  onArchive?: () => void;
  onTaskPower?: () => void;
  readOnly?: boolean;
  canTransfer?: boolean;
  canChangePermissionMode?: boolean;
  accountPanel: React.ReactNode;
  onRefreshUsage: () => void;
  notice: React.ReactNode;
  thread: RemoteThread;
  messages: RemoteMessage[];
  subagents: RemoteThread[];
  approvals: ApprovalRequest[];
  compaction: CompactionStatus | null;
  promptQueue: PromptQueueItem[];
  gitDiff: GitDiffSnapshot | null;
  models: ModelOption[];
  skills: SkillOption[];
  modelPending: boolean;
  modelProblem?: string;
  selectedModel: string;
  selectedEffort: string;
  selectedPermissionMode: PermissionMode;
  permissionModeStatus: string;
  phase: ConnectionPhase;
  phaseDetail: string;
  running: boolean;
  canInterrupt: boolean;
  canSteer: boolean;
  currentTurnId?: string;
  historyHasMore: boolean;
  historyLoading: boolean;
  selectedAgentId: string | null;
  onSelectAgent: (agentId: string | null) => void;
  onBack: () => void;
  onLoadOlderHistory: () => boolean;
  onReconnect: () => void;
  onSend: (content: string, files: File[] | undefined, deliveryMode: PromptDeliveryMode, waitForReceipt?: boolean, inboxId?: string[],
    onUpload?: (progress: import('../lib/attachmentUpload').AttachmentProgress) => void) => Promise<boolean> | boolean;
  onCancelQueuedPrompt: (itemId: string) => void;
  onPromoteQueuedPrompt: (itemId: string) => void;
  onResumePromptQueue: () => void;
  onRefreshGitDiff: () => void;
  onInterrupt: () => void;
  onSelectModel: (model: string) => void;
  onHandoff?: (threadId: string) => Promise<void>;
  handoffStatus?: string;
  onSelectEffort: (effort: string) => void;
  onSelectPermissionMode: (mode: PermissionMode) => Promise<boolean>;
  onResolveApproval: (approvalId: string, decision: ApprovalDecision) => void;
  onDismissCompaction: () => void;
  onOpenThread: (threadId: string) => void;
  onLoadAttachment?: AttachmentLoader;
  onDownloadAttachment?: (path: string) => void;
  onDiscardLocalMessage: (threadId: string, messageId: string) => void;
}


type AgentTarget = { id: string; label: string; state: string };

type UnknownRecord = Record<string, unknown>;
function record(value: unknown): UnknownRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as UnknownRecord : null;
}

const EMPTY_AGENT_TARGETS: AgentTarget[] = [];
const agentTargetsByMessage = new WeakMap<RemoteMessage, AgentTarget[]>();

function terminalRank(state: string): number {
  const normalized = state.toLowerCase();
  if (/fail|failed|error|errored|cancel|interrupt|shutdown|notfound/.test(normalized)) return 3;
  if (/complete|completed|idle/.test(normalized)) return 2;
  return 1;
}

function mergeAgentTarget(agents: Map<string, AgentTarget>, next: AgentTarget): void {
  const current = agents.get(next.id);
  if (current && terminalRank(current.state) >= terminalRank(next.state)) {
    agents.set(next.id, { ...current, label: current.label !== next.id.slice(0, 8) ? current.label : next.label });
    return;
  }
  agents.set(next.id, { ...next, label: current?.label && current.label !== next.id.slice(0, 8) ? current.label : next.label });
}

export function subagentsFromMessage(message: RemoteMessage): AgentTarget[] {
  const cached = agentTargetsByMessage.get(message);
  if (cached) return cached;
  const type = message.itemType?.toLowerCase() ?? '';
  const name = message.toolName?.toLowerCase() ?? '';
  if (!type.includes('collabagent') && !type.includes('subagent') && !name.includes('subagent')) {
    agentTargetsByMessage.set(message, EMPTY_AGENT_TARGETS);
    return EMPTY_AGENT_TARGETS;
  }

  const agents = new Map<string, AgentTarget>();
  const detail = record(message.detail);
  const nestedItem = record(detail?.item);
  const states = record(detail?.agentsStates) ?? record(nestedItem?.agentsStates);
  const receiverThreads = detail?.receiverThreads ?? nestedItem?.receiverThreads;
  if (Array.isArray(receiverThreads)) for (const value of receiverThreads) {
    const receiver = record(value);
    const thread = record(receiver?.thread) ?? receiver;
    const id = String(receiver?.threadId ?? thread?.id ?? '');
    if (!id) continue;
    const source = record(thread?.source);
    const sourceSubagent = record(source?.subAgent) ?? record(source?.subagent);
    const spawn = record(sourceSubagent?.thread_spawn) ?? record(sourceSubagent?.threadSpawn);
    const status = record(thread?.status);
    const state = String(record(states?.[id])?.status ?? status?.type ?? thread?.state ?? (message.status === 'streaming' ? 'active' : 'unknown'));
    const label = String(thread?.agentNickname ?? thread?.agent_nickname ?? spawn?.agent_nickname ?? spawn?.agentNickname ?? thread?.name ?? thread?.title ?? id.slice(0, 8));
    mergeAgentTarget(agents, { id, label, state });
  }
  if (states) {
    for (const [id, value] of Object.entries(states)) {
      const agent = record(value);
      mergeAgentTarget(agents, { id, label: String(agent?.nickname ?? agent?.name ?? id.slice(0, 8)), state: String(agent?.status ?? 'active') });
    }
  }
  const receiverIds = detail?.receiverThreadIds ?? nestedItem?.receiverThreadIds;
  if (Array.isArray(receiverIds)) for (const value of receiverIds) {
    const id = String(value);
    if (!agents.has(id)) mergeAgentTarget(agents, { id, label: id.slice(0, 8), state: message.status === 'streaming' ? 'active' : 'unknown' });
  }

  // Compact mobile caches intentionally drop bulky raw event details. Recover stable
  // thread IDs from collaboration text only when no structured target survived. Scanning
  // a completed Subagent report can otherwise mistake UUID examples in its body for the
  // target of this tool call.
  if (agents.size === 0) {
    const lines = message.content.split('\n');
    const ids = new Set<string>();
    for (const line of lines) {
      const trimmed = line.trim();
      const isActivity = type.includes('subagentactivity') || name === 'subagent 活动';
      const isBareActivityId = isActivity && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed);
      if (!trimmed.startsWith('Agent:') && !/^[0-9a-f]{8}-[0-9a-f-]{27}:\s/i.test(trimmed) && !isBareActivityId) continue;
      for (const match of trimmed.matchAll(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi)) ids.add(match[0]!);
    }
    for (const id of ids) {
      const stateLine = lines.find((line) => line.trimStart().startsWith(`${id}:`));
      const state = stateLine?.slice(stateLine.indexOf(':') + 1).split('—')[0]?.trim();
      mergeAgentTarget(agents, { id, label: id.slice(0, 8), state: state || (message.status === 'streaming' ? 'active' : 'unknown') });
    }
  }
  const result = agents.size > 0 ? [...agents.values()] : EMPTY_AGENT_TARGETS;
  agentTargetsByMessage.set(message, result);
  return result;
}

export function subagentsFromMessages(messages: RemoteMessage[]): AgentTarget[] {
  const agents = new Map<string, AgentTarget>();
  for (const message of messages) for (const agent of subagentsFromMessage(message)) mergeAgentTarget(agents, agent);
  return agents.size > 0 ? [...agents.values()] : EMPTY_AGENT_TARGETS;
}

export function agentStatePresentation(state: string): { className: string; label: string } {
  const normalized = state.toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
  if (/complete|completed|idle/.test(normalized)) return { className: 'complete', label: '完成' };
  if (/fail|failed|error|errored|notfound/.test(normalized)) return { className: 'failed', label: '失败' };
  if (/interrupt|cancel|shutdown/.test(normalized)) return { className: 'stopped', label: '已停止' };
  if (/waiting[_-]?approval/.test(normalized)) return { className: 'waiting', label: '待审批' };
  if (/waiting[_-]?(input|user)/.test(normalized)) return { className: 'waiting', label: '待输入' };
  if (/not[_-]?loaded/.test(normalized)) return { className: 'not-loaded', label: '未载入' };
  if (normalized === 'quota_limited') return { className: 'stopped', label: '额度达上限' };
  if (/unknown/.test(normalized)) return { className: 'unknown', label: '待同步' };
  return { className: 'active', label: '进行中' };
}

function nearBottom(element: HTMLElement): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight <= 3;
}

function isInsideScrollableProcess(target: EventTarget): boolean {
  const process = target instanceof Element ? target.closest<HTMLElement>('.process-scroll') : null;
  return Boolean(process && process.scrollHeight > process.clientHeight + 1);
}

type ConversationGroup = {
  type: 'tool-group' | 'process';
  id: string;
  messages: RemoteMessage[];
  agentTargets: AgentTarget[];
  agentTargetsByMessage: Record<string, AgentTarget[]>;
  turnSummary?: { turnId: string; durationMs?: number };
};

export type ConversationEntry =
  | { type: 'message'; message: RemoteMessage; agentTargets: AgentTarget[] }
  | ConversationGroup;

export function withCompletedCompaction(messages: RemoteMessage[], compaction: CompactionStatus | null): RemoteMessage[] {
  if (compaction?.phase !== 'succeeded') return messages;
  const visible = [...messages];
  const existing = visible.map(message =>
    message.turnId === compaction.turnId && isContextCompactionItem({ type: message.itemType })).lastIndexOf(true);
  if (existing >= 0) {
    visible[existing] = { ...visible[existing]!, role: 'system', status: 'complete', collapsible: false, content: '上下文压缩完成' };
  } else {
    const next = visible.findIndex(message => message.createdAt > compaction.updatedAt);
    visible.splice(next === -1 ? visible.length : next, 0, {
      id: 'compaction:' + compaction.startedAt, threadId: compaction.threadId, turnId: compaction.turnId,
      role: 'system', status: 'complete', itemType: 'contextCompaction', content: '上下文压缩完成', createdAt: compaction.updatedAt,
    });
  }
  return visible;
}

export function groupConversationMessages(messages: RemoteMessage[], runningTurnId?: string): ConversationEntry[] {
  const entries: ConversationEntry[] = [];
  const lastProcessByTurn = new Map<string, ConversationGroup>();
  const processCountByTurn = new Map<string, number>();
  const durationByTurn = new Map<string, number>();
  let pending: RemoteMessage[] = [];
  const messageEntry = (message: RemoteMessage): ConversationEntry => ({
    type: 'message', message, agentTargets: subagentsFromMessage(message),
  });
  const flush = () => {
    const turnId = pending[0]?.turnId;
    if (!turnId && pending.length === 1) entries.push(messageEntry(pending[0]!));
    else if (pending.length) {
      const targetsByMessage: Record<string, AgentTarget[]> = {};
      const targets = new Map<string, AgentTarget>();
      for (const message of pending) {
        const messageTargets = subagentsFromMessage(message);
        targetsByMessage[message.id] = messageTargets;
        for (const target of messageTargets) mergeAgentTarget(targets, target);
      }
      const groupIndex = turnId ? (processCountByTurn.get(turnId) ?? 0) : 0;
      if (turnId) processCountByTurn.set(turnId, groupIndex + 1);
      const group: ConversationGroup = {
        type: turnId ? 'process' : 'tool-group', id: turnId ? `process:${turnId}:${groupIndex}` : `tools:${pending[0]!.id}`, messages: pending,
        agentTargets: targets.size > 0 ? [...targets.values()] : EMPTY_AGENT_TARGETS,
        agentTargetsByMessage: targetsByMessage,
      };
      entries.push(group);
      if (turnId) lastProcessByTurn.set(turnId, group);
    }
    pending = [];
  };
  for (const message of messages) {
    if (message.turnId && message.turnDurationMs != null) {
      durationByTurn.set(message.turnId, message.turnDurationMs);
    }
    if (pending.length && pending[0]!.turnId !== message.turnId) flush();
    const isProcess = message.role === 'tool' || Boolean(message.turnId &&
      (isContextMessage(message) || isContextCompactionItem({ type: message.itemType }) ||
        (message.role === 'assistant' && message.assistantPhase === 'commentary')));
    if (isProcess) pending.push(message);
    else { flush(); entries.push(messageEntry(message)); }
  }
  flush();
  // Reserve the next process slot until the first event after an answer arrives.
  const last = messages.at(-1);
  if (runningTurnId && last?.role === 'user' && last.asyncAnswerIds?.length
      && (!last.turnId || last.turnId === runningTurnId)) {
    const group: ConversationGroup = {
      type: 'process', id: `process:${runningTurnId}:${processCountByTurn.get(runningTurnId) ?? 0}`,
      messages: [], agentTargets: EMPTY_AGENT_TARGETS, agentTargetsByMessage: {},
    };
    entries.push(group);
    lastProcessByTurn.set(runningTurnId, group);
  }
  // A user follow-up can split a turn into several process groups. Only the
  // last group carries the overall timing, even when it arrived on another item.
  for (const [turnId, group] of lastProcessByTurn) {
    group.turnSummary = { turnId, durationMs: durationByTurn.get(turnId) };
  }
  return entries;
}

export function processLabel({ turnSummary }: ConversationGroup, currentTurnId?: string, state: ThreadState = 'running'): string {
  if (currentTurnId && turnSummary?.turnId === currentTurnId) {
    if (state === 'waiting_input') return '等待输入';
    if (state === 'waiting_approval') return '等待审批';
    if (state === 'running') return '执行中';
  }
  const duration = turnSummary?.durationMs;
  if (duration == null) return '执行过程';
  const seconds = Math.floor(duration / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes ? `用时 ${minutes} 分钟 ${seconds % 60} 秒` : `用时 ${seconds} 秒`;
}

function isOpaqueAgentLabel(label: string, id: string): boolean {
  const normalized = label.trim();
  if (!normalized || normalized === id || normalized === id.slice(0, 8)) return true;
  return /^[0-9a-f]{8}(?:-[0-9a-f-]{8,})?$/i.test(normalized);
}

function threadAgentState(thread: RemoteThread, fallback: string): string {
  if (thread.state === 'running') return 'active';
  if (thread.state === 'error') return 'failed';
  if (thread.state === 'idle') return 'complete';
  return thread.state || fallback;
}

export function resolveConversationEntryAgentNames(
  entries: ConversationEntry[],
  threads: RemoteThread[],
): ConversationEntry[] {
  const threadsById = new Map(threads.map((thread) => [thread.id, thread] as const));
  const resolveTargets = (targets: AgentTarget[]): AgentTarget[] => targets.flatMap((target) => {
    const thread = threadsById.get(target.id);
    const candidates = [thread?.agentNickname, target.label, thread?.title]
      .filter((value): value is string => typeof value === 'string' && !isOpaqueAgentLabel(value, target.id));
    const label = candidates[0]?.trim();
    if (!label) return [];
    return [{ ...target, label, state: thread ? threadAgentState(thread, target.state) : target.state }];
  });

  return entries.map((entry) => {
    if (entry.type === 'message') return { ...entry, agentTargets: resolveTargets(entry.agentTargets) };
    const agentTargetsByMessage: Record<string, AgentTarget[]> = {};
    const aggregate = new Map<string, AgentTarget>();
    for (const message of entry.messages) {
      const targets = resolveTargets(entry.agentTargetsByMessage[message.id] ?? []);
      agentTargetsByMessage[message.id] = targets;
      for (const target of targets) mergeAgentTarget(aggregate, target);
    }
    return {
      ...entry,
      agentTargets: aggregate.size > 0 ? [...aggregate.values()] : EMPTY_AGENT_TARGETS,
      agentTargetsByMessage,
    };
  });
}

// Keep a single immutable prefix for this screen. A reply can reorder earlier
// items in its turn, so the entire trailing turn always goes through the normal
// sorter. Replayed, prepended, interleaved or edited history is rechecked.
export function createConversationView() {
  let previous: { turn: string; history: RemoteMessage[]; threads: RemoteThread[]; entries: ConversationEntry[] } | undefined;
  function render(messages: RemoteMessage[], threads: RemoteThread[], running?: string) {
    return resolveConversationEntryAgentNames(groupConversationMessages(orderConversationTurns(messages), running), threads);
  }
  return (messages: RemoteMessage[], running: string | undefined, threads: RemoteThread[]) => {
    const turn = messages.at(-1)?.turnId;
    if (!turn || messages.length < 100) {
      previous = undefined;
      return render(messages, threads, running);
    }
    let split = messages.length - 1;
    while (split > 0 && messages[split - 1]!.turnId === turn) split--;
    if (!previous || previous.turn !== turn || split !== previous.history.length ||
        previous.threads.length !== threads.length || previous.threads.some((item, i) => item !== threads[i]) ||
        previous.history.some((item, i) => item !== messages[i])) {
      const history = messages.slice(0, split);
      if (!split || history.some(item => item.turnId === turn)) {
        previous = undefined;
        return render(messages, threads, running);
      }
      previous = { turn, history, threads, entries: render(history, threads) };
    }
    return previous.entries.concat(render(messages.slice(split), threads, running));
  };
}

export function subagentsFromConversationEntries(entries: ConversationEntry[]): AgentTarget[] {
  const agents = new Map<string, AgentTarget>();
  for (const entry of entries) for (const agent of entry.agentTargets) mergeAgentTarget(agents, agent);
  return agents.size > 0 ? [...agents.values()] : EMPTY_AGENT_TARGETS;
}

export const DEFAULT_RENDERED_ENTRY_LIMIT = 80;
export const RENDERED_ENTRY_CHUNK = 80;

function conversationEntryKey(entry: ConversationEntry) {
  if (entry.type !== 'message') return entry.id;
  const message = entry.message;
  const detail = message.role === 'user' ? record(message.detail) : null;
  const clientId = detail?.clientUserMessageId ?? detail?.clientId;
  return typeof clientId === 'string' && clientId ? `user:${clientId}` : message.id;
}

export function conversationEntryWindow(entries: ConversationEntry[], limit: number, heldEnd = entries.length): {
  entries: ConversationEntry[];
  hiddenCount: number;
  start: number;
  end: number;
} {
  const safeLimit = Math.max(1, Math.floor(limit));
  const safeEnd = Math.max(0, Math.min(entries.length, Math.floor(heldEnd)));
  const start = Math.max(0, safeEnd - safeLimit);
  return {
    // Hold the old start while reading, but keep newly arrived messages reachable by scrolling.
    entries: start === 0 ? entries : entries.slice(start),
    hiddenCount: start,
    start,
    end: entries.length,
  };
}

const messageRevisionIds = new WeakMap<RemoteMessage, number>();
let nextMessageRevisionId = 1;
function messageRevisionId(message: RemoteMessage): number {
  const cached = messageRevisionIds.get(message);
  if (cached) return cached;
  const revision = nextMessageRevisionId++;
  messageRevisionIds.set(message, revision);
  return revision;
}

export function visibleConversationContentKey(
  entries: ConversationEntry[],
  expandedToolGroupIds: ReadonlySet<string>,
  approvals: ApprovalRequest[],
): string {
  const entryKey = entries.map((entry) => {
    if (entry.type === 'message') {
      const { message } = entry;
      return `message:${message.id}:${messageRevisionId(message)}:${message.status}:${message.content.length}`;
    }
    if (!expandedToolGroupIds.has(entry.id)) return `tool-group:${entry.id}:closed`;
    return `tool-group:${entry.id}:open:${entry.messages.map((message) => (
      `${message.id}:${messageRevisionId(message)}:${message.status}:${message.content.length}`
    )).join('|')}`;
  }).join('|');
  const approvalKey = approvals.map((approval) => `${approval.id}:${approval.description?.length ?? 0}:${approval.command?.length ?? 0}`).join('|');
  return `${entryKey}::${approvalKey}`;
}

// Store row IDs and offsets for this session only.
const readingPositions = new Map<string, { key: string; offset: number }>();

export function ConversationScreen({ notificationView, onAnswerQuestions, questionOutcomes, messageScope, focusMessageId, onReviewDraft, reviewTargets, onNotificationSettings, draftKey, loginPending, controlUnavailable, inboxFile, loadInboxPreview, onClearInboxFile, attention, attentionStatus, onArchive, onTaskPower, accountPanel, onRefreshUsage, notice, thread, messages, subagents: threadSubagents, approvals, compaction, promptQueue, gitDiff, models, skills, modelProblem, modelPending, selectedModel, selectedEffort, selectedPermissionMode, permissionModeStatus, phase, phaseDetail, running, canInterrupt, canSteer, currentTurnId, historyHasMore, historyLoading, selectedAgentId, onSelectAgent, onBack, onLoadOlderHistory, onReconnect, onSend, onCancelQueuedPrompt, onPromoteQueuedPrompt, onResumePromptQueue, onRefreshGitDiff, onInterrupt, onHandoff, handoffStatus, onSelectModel, onSelectEffort, onSelectPermissionMode, onResolveApproval, onDismissCompaction, onOpenThread, onLoadAttachment, onDownloadAttachment, onDiscardLocalMessage, antigravityAttachments, antigravityModels, readOnly = false, canTransfer = true, canChangePermissionMode = true }: ConversationScreenProps) {
  const readingKey = JSON.stringify([draftKey, selectedAgentId]);
  const restore = useRef(attention ? undefined : readingPositions.get(readingKey));
  const screenRef = useRef<HTMLElement>(null);
  const focusedAttention = useRef<AttentionTarget | undefined>(undefined);
  const streamRef = useRef<HTMLElement>(null);
  const agentStrip = useRef<HTMLElement>(null);
  const stripHeight = useRef(0);
  const contentRef = useRef<HTMLDivElement>(null);
  const followingRef = useRef(true);
  const initializedRef = useRef(false);
  const previousContentKeyRef = useRef('');
  const historyAnchorRef = useRef<{ height: number; top: number; row?: Element; offset?: number } | null>(null);
  const suppressNextContentNotificationRef = useRef(false);
  const followScrollFrameRef = useRef<number | null>(null);
  const scrollTopRef = useRef(0);
  const scrollIntentRef = useRef<{ direction: 'older' | 'newer'; until: number } | null>(null);
  const touchOriginRef = useRef<{ x: number; y: number } | null>(null);
  const olderRequestedRef = useRef(false);
  const settingsRef = useRef<HTMLDialogElement>(null);
  const actionsRef = useRef<HTMLDialogElement>(null);
  const agentDialogRef = useRef<HTMLDialogElement>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [confirmFullAccess, setConfirmFullAccess] = useState(false);
  const [handingOff, setHandingOff] = useState(false);
  function openSettings() {
    setSettingsOpen(true);
    settingsRef.current?.showModal();
    onRefreshUsage();
  }
  const [hasNewContent, setHasNewContent] = useState(false);
  const [agentsExpanded, setAgentsExpanded] = useState(false);
  const [renderedEntryLimit, setRenderedEntryLimit] = useState(DEFAULT_RENDERED_ENTRY_LIMIT);
  const [frozenEntryEnd, setFrozenEntryEnd] = useState<{ index: number; key?: string } | null>(null);
  const [expandedToolGroupIds, setExpandedToolGroupIds] = useState<Set<string>>(() => new Set());

  const antigravity = thread.assistant === 'antigravity';
  const assistantName = antigravity ? 'Antigravity' : 'Codex';
  const assistant = antigravity ? 'antigravity' : 'codex';
  const [bookmarks, setBookmarks] = useState(() => readMessageBookmarks(messageScope));
  const threadBookmarks = useMemo(() => bookmarks.filter(item => item.threadId === thread.id && item.assistant === assistant),
    [bookmarks, thread.id, assistant]);
  const saved = useMemo(() => new Set(threadBookmarks.map(item => item.messageId)), [threadBookmarks]);
  const [actionMessage, setActionMessage] = useState<RemoteMessage>();
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchOptions, setSearchOptions] = useState<SearchOptions>({ filter: 'all', query: '' });
  const [jump, setJump] = useState<{ id: string; found: boolean }>();
  const original = useRef<{ key?: string; offset: number; top: number; innerTop?: number; groups: Set<string> } | null>(null);
  const returning = useRef(false);
  const historyLookups = useRef(0);
  function bookmark(messageId: string, save: boolean) {
    setBookmarks(setMessageBookmark(messageScope, { assistant, threadId: thread.id, messageId }, save));
  }
  const focusedId = jump?.found ? jump.id : undefined;
  const candidates = useMemo(() => !antigravity && !selectedAgentId ? questionGroups(messages) : [],
    [antigravity, selectedAgentId, messages]);
  const questions = useMemo(() => candidates.map(group => group.filter(item =>
    !closedQuestion(questionOutcomes.get(questionKey(item))?.state))).filter(group => group.length), [candidates, questionOutcomes]);
  const { answer, showExpiry, dismissExpiry } = useQuestionFeedback(
    !antigravity && !selectedAgentId && phase === 'connected' ? thread.id : undefined, questionOutcomes, onAnswerQuestions,
  );
  const questionIds = useMemo(() => new Set(questions.flatMap(group => group.map(item => item.id))), [questions]);
  const visibleMessages = useMemo(() => withCompletedCompaction(
    messages.filter(message => (message.status === 'failed' || !isContextMessage(message) || (message.turnId && message.content.trim()))
      && (!questionIds.size || !pendingTranscript(message, questionIds))),
    compaction,
  ), [messages, compaction, questionIds]);
  const executing = phase === 'connected' && thread.state === 'running';
  const inputApproval = approvals.find(item => item.method === 'item/tool/requestUserInput' && item.questions?.length);
  const answerKey = questions[0]?.[0] ? questionGroupKey(questions[0][0]) : inputApproval?.id;
  const stopOnly = sharedControlFor(thread, currentTurnId) === 'stopOnly';
  const control = conversationControl(thread, currentTurnId, { connected: phase === 'connected', running,
    canInterrupt, canSteer, loginPending, readOnly, unavailable: controlUnavailable });
  const controlHint = selectedAgentId ? undefined : control.label;
  const blockComposer = control.blocked && !control.steerOnly;
  const executingMessage = useMemo(() => {
    if (!executing || !currentTurnId) return;
    for (let i = visibleMessages.length - 1; i >= 0; --i) {
      const msg = visibleMessages[i];
      if (msg.role === 'user' && msg.turnId === currentTurnId && msg.status !== 'failed'
          && (!msg.id.startsWith('local_') || msg.deliveryAcknowledged)) return msg.id;
    }
  }, [executing, currentTurnId, visibleMessages]);
  const reasoning = useMemo(() => executing ? latestReasoning(messages, currentTurnId) : undefined, [currentTurnId, executing, messages]);
  const conversationView = useMemo(createConversationView, [thread.id]);
  const conversationEntries = useMemo(
    () => conversationView(visibleMessages, executing ? currentTurnId : undefined, threadSubagents),
    [conversationView, threadSubagents, visibleMessages, executing, currentTurnId],
  );
  const anchoredEntryEnd = useMemo(() => frozenEntryEnd?.key
    ? conversationEntries.findIndex(entry => conversationEntryKey(entry) === frozenEntryEnd.key) + 1 : 0,
  [conversationEntries, frozenEntryEnd?.key]);
  const effectiveFrozenEntryEnd = frozenEntryEnd ? anchoredEntryEnd || frozenEntryEnd.index : null;
  const effectiveRenderedEntryLimit = renderedEntryLimit + (frozenEntryEnd && anchoredEntryEnd
    ? Math.max(0, anchoredEntryEnd - frozenEntryEnd.index) : 0);
  const renderedWindow = useMemo(
    () => conversationEntryWindow(
      conversationEntries,
      effectiveRenderedEntryLimit,
      effectiveFrozenEntryEnd ?? conversationEntries.length,
    ),
    [conversationEntries, effectiveFrozenEntryEnd, effectiveRenderedEntryLimit],
  );
  const parsedSubagents = useMemo(() => subagentsFromConversationEntries(conversationEntries), [conversationEntries]);
  const subagents = useMemo(() => {
    const combined = new Map<string, { id: string; label: string; state: string; thread?: RemoteThread }>();
    for (const agent of threadSubagents) {
      combined.set(agent.id, {
        id: agent.id,
        label: agent.agentNickname || agent.title || 'Subagent',
        state: agent.state === 'running' ? 'active' : agent.state === 'error' ? 'failed' : agent.state === 'idle' ? 'complete' : agent.state,
        thread: agent,
      });
    }
    for (const activity of parsedSubagents) {
      const existing = combined.get(activity.id);
      const activityTerminal = /complete|completed|fail|failed|error|errored|cancel|interrupt|shutdown|notfound/.test(activity.state.toLowerCase());
      const existingNeedsEvidence = existing?.state === 'not_loaded' || existing?.state === 'unknown';
      combined.set(activity.id, {
        ...activity,
        thread: existing?.thread,
        label: existing?.label || activity.label,
        state: !existing || (existingNeedsEvidence && activityTerminal) ? activity.state : existing.state,
      });
    }
    return [...combined.values()];
  }, [parsedSubagents, threadSubagents]);
  const displayedSubagents = agentsExpanded ? subagents : subagents.slice(0, 6);
  const hiddenSubagentCount = Math.max(0, subagents.length - displayedSubagents.length);
  const selectedAgent = subagents.find((agent) => agent.id === selectedAgentId) ?? null;
  useEffect(() => {
    const dialog = agentDialogRef.current;
    if (selectedAgent && dialog && !dialog.open) dialog.showModal();
  }, [selectedAgent?.id]);

  const contentKey = useMemo(
    () => visibleConversationContentKey(renderedWindow.entries, expandedToolGroupIds, approvals),
    [approvals, expandedToolGroupIds, renderedWindow.entries],
  );

  useLayoutEffect(() => {
    if (effectiveRenderedEntryLimit !== renderedEntryLimit) setRenderedEntryLimit(effectiveRenderedEntryLimit);
    if (frozenEntryEnd && anchoredEntryEnd && frozenEntryEnd.index !== anchoredEntryEnd) {
      setFrozenEntryEnd({ ...frozenEntryEnd, index: anchoredEntryEnd });
    }
  }, [anchoredEntryEnd, effectiveRenderedEntryLimit, frozenEntryEnd, renderedEntryLimit]);

  useLayoutEffect(() => {
    initializedRef.current = false;
    previousContentKeyRef.current = '';
    followingRef.current = true;
    scrollTopRef.current = 0;
    scrollIntentRef.current = null;
    touchOriginRef.current = null;
    olderRequestedRef.current = false;
    setHasNewContent(false);
    setAgentsExpanded(false);
    setRenderedEntryLimit(DEFAULT_RENDERED_ENTRY_LIMIT);
    setFrozenEntryEnd(null);
    setExpandedToolGroupIds(new Set());
    if (followScrollFrameRef.current != null) {
      window.cancelAnimationFrame(followScrollFrameRef.current);
      followScrollFrameRef.current = null;
    }
  }, [thread.id]);

  useLayoutEffect(() => {
    const stream = streamRef.current;
    const content = contentRef.current;
    return () => {
      if (!stream || !content || restore.current) return;
      readingPositions.delete(readingKey);
      if (followingRef.current || nearBottom(stream)) return;
      const top = stream.getBoundingClientRect().top;
      for (const row of Array.from(content.children)) {
        const key = row.getAttribute('data-reading-key');
        if (!key) continue;
        const rect = row.getBoundingClientRect();
        if (rect.bottom <= top) continue;
        readingPositions.set(readingKey, { key, offset: rect.top - top });
        if (readingPositions.size > 32) readingPositions.delete(readingPositions.keys().next().value!);
        break;
      }
    };
  }, [readingKey]);

  const scrollToBottom = () => {
    restore.current = undefined;
    const stream = streamRef.current;
    if (!stream) return;
    historyAnchorRef.current = null;
    scrollIntentRef.current = null;
    if (followScrollFrameRef.current != null) {
      window.cancelAnimationFrame(followScrollFrameRef.current);
      followScrollFrameRef.current = null;
    }
    if (renderedEntryLimit !== DEFAULT_RENDERED_ENTRY_LIMIT) setRenderedEntryLimit(DEFAULT_RENDERED_ENTRY_LIMIT);
    if (frozenEntryEnd != null) setFrozenEntryEnd(null);
    stream.scrollTop = stream.scrollHeight;
    scrollTopRef.current = stream.scrollTop;
    followingRef.current = true;
    setHasNewContent(false);
  };

  function pauseFollowing() {
    if (!followingRef.current) return;
    followingRef.current = false;
    if (followScrollFrameRef.current != null) {
      window.cancelAnimationFrame(followScrollFrameRef.current);
      followScrollFrameRef.current = null;
    }
    const last = renderedWindow.entries.at(-1);
    setFrozenEntryEnd({ index: renderedWindow.end, key: last ? conversationEntryKey(last) : undefined });
  }

  function noteUserScroll(direction: 'older' | 'newer') {
    scrollIntentRef.current = { direction, until: performance.now() + 900 };
    if (direction === 'older') pauseFollowing();
    else if (!followingRef.current && streamRef.current && nearBottom(streamRef.current)) resumeFollowing();
  }

  function resumeFollowing() {
    if (followingRef.current) return;
    followingRef.current = true;
    setHasNewContent(false);
    if (frozenEntryEnd != null) {
      // Preserve the mounted rows while a touch scroll settles at the end.
      setRenderedEntryLimit(Math.max(DEFAULT_RENDERED_ENTRY_LIMIT, renderedWindow.entries.length));
      setFrozenEntryEnd(null);
    }
  }

  function loadOlder(fromSearch = false) {
    const stream = streamRef.current;
    if (!stream || historyAnchorRef.current || historyLoading || (renderedWindow.hiddenCount === 0 && !historyHasMore)) return;
    pauseFollowing();
    const streamTop = stream.getBoundingClientRect().top;
    const row = Array.from(contentRef.current?.children ?? []).find(child =>
      child.matches('.message-row, .tool-call-group') && child.getBoundingClientRect().bottom > streamTop);
    historyAnchorRef.current = { height: stream.scrollHeight, top: stream.scrollTop, row,
      offset: row ? row.getBoundingClientRect().top - streamTop : undefined };
    if (!fromSearch && renderedWindow.hiddenCount > 0) setRenderedEntryLimit(current => current + RENDERED_ENTRY_CHUNK);
    else if (!onLoadOlderHistory()) historyAnchorRef.current = null;
  }

  // Browser anchoring covers images inside the stream. The agent strip is
  // outside it and can arrive after the reader has scrolled back.
  const hasAgents = subagents.length > 0;
  useLayoutEffect(() => {
    const height = agentStrip.current?.offsetHeight ?? 0;
    const delta = height - stripHeight.current;
    stripHeight.current = height;
    const stream = streamRef.current;
    if (!stream || !delta || followingRef.current || stream.scrollTop === 0) return;
    const before = stream.scrollTop;
    stream.scrollTop += delta;
    scrollTopRef.current = stream.scrollTop;
    const anchor = historyAnchorRef.current;
    if (anchor?.offset !== undefined) anchor.offset -= stream.scrollTop - before;
  }, [hasAgents]);

  const scheduleFollowScroll = () => {
    if (followScrollFrameRef.current != null) return;
    followScrollFrameRef.current = window.requestAnimationFrame(() => {
      followScrollFrameRef.current = null;
      const stream = streamRef.current;
      if (!stream || !followingRef.current) return;
      stream.scrollTop = stream.scrollHeight;
      scrollTopRef.current = stream.scrollTop;
    });
  };

  useLayoutEffect(() => {
    const stream = streamRef.current;
    if (!stream) return;

    const contentChanged = previousContentKeyRef.current !== contentKey;
    previousContentKeyRef.current = contentKey;
    const suppressNotification = suppressNextContentNotificationRef.current;
    suppressNextContentNotificationRef.current = false;
    const historyAnchor = historyAnchorRef.current;
    if (historyAnchor && !historyLoading) {
      if (historyAnchor.row?.isConnected && historyAnchor.offset !== undefined) {
        // New replies may arrive during the history request. Only compensate for movement of the old row.
        const offset = historyAnchor.row.getBoundingClientRect().top - stream.getBoundingClientRect().top;
        stream.scrollTop += offset - historyAnchor.offset;
      } else {
        stream.scrollTop = historyAnchor.top + (stream.scrollHeight - historyAnchor.height);
      }
      scrollTopRef.current = stream.scrollTop;
      historyAnchorRef.current = null;
      return;
    }

    if (!initializedRef.current) {
      if (historyLoading && conversationEntries.length === 0) return;
      const saved = restore.current;
      if (saved && !attention) {
        if (!conversationEntries.length) return;
        const index = conversationEntries.findIndex(entry => conversationEntryKey(entry) === saved.key);
        if (index >= 0 && index < renderedWindow.start && conversationEntries.length - index <= 500) {
          setRenderedEntryLimit(conversationEntries.length - index + 5);
          return;
        }
        const row = Array.from(contentRef.current?.children ?? []).find(el => el.getAttribute('data-reading-key') === saved.key);
        if (row) {
          restore.current = undefined;
          initializedRef.current = true;
          pauseFollowing();
          stream.scrollTop += row.getBoundingClientRect().top - stream.getBoundingClientRect().top -
            Math.max(saved.offset, 1 - row.getBoundingClientRect().height);
          scrollTopRef.current = stream.scrollTop;
          return;
        }
      }
      initializedRef.current = true;
      scrollToBottom();
      return;
    }
    if (!contentChanged || suppressNotification) return;

    if (followingRef.current) {
      scheduleFollowScroll();
      setHasNewContent(false);
    } else {
      setHasNewContent(true);
    }
  }, [contentKey, historyLoading, renderedWindow.start]);

  useEffect(() => {
    const content = contentRef.current;
    const stream = streamRef.current;
    if (!content || !stream || typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver(() => {
      // Follow image decode and composer changes before the next paint.
      if (!followingRef.current || !initializedRef.current) return;
      if (stream.scrollHeight - stream.scrollTop - stream.clientHeight > 1) {
        stream.scrollTop = stream.scrollHeight;
        scrollTopRef.current = stream.scrollTop;
      }
    });
    observer.observe(content);
    observer.observe(stream);
    return () => {
      observer.disconnect();
      if (followScrollFrameRef.current != null) {
        window.cancelAnimationFrame(followScrollFrameRef.current);
        followScrollFrameRef.current = null;
      }
    };
  }, []);

  useVisibleNotifications(notificationView, thread.id, streamRef, followingRef,
    phase !== 'connected' || historyLoading || !!selectedAgentId || searchOpen || !!actionMessage
      || !(visibleMessages.length || approvals.length || questions.length || promptQueue.length || compaction || attentionStatus),
    !!frozenEntryEnd || !!jump || hasNewContent);

  const activeModel = useMemo(
    () => models.find((model) => model.model === selectedModel || model.id === selectedModel),
    [models, selectedModel],
  );
  const effortOptions = activeModel?.supportedReasoningEfforts ?? [];
  const antigravityModelLabel = antigravityModels.options.find(option => option.model === selectedModel)?.displayName
    || selectedModel || '跟随 CLI';
  const needsDesktop = attentionStatus?.handling === 'desktop' && attention?.kind === attentionStatus.kind;
  useEffect(() => {
    if (!attention || focusedAttention.current === attention) return;
    const frame = window.requestAnimationFrame(() => {
      const target = Array.from(screenRef.current?.querySelectorAll<HTMLElement>('[data-attention-kind]') ?? []).find(element =>
        element.dataset.attentionKind === attention.kind &&
        (attention.id === undefined || element.dataset.attentionId === attention.id));
      if (!target) return;
      focusedAttention.current = attention;
      if (streamRef.current?.contains(target)) followingRef.current = false;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'nearest' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [attention, approvals, questions, promptQueue, needsDesktop]);

  function locateMessage(id: string) {
    historyLookups.current = 0;
    setJump({ id, found: false });
    setSearchOpen(false);
  }

  useEffect(() => {
    if (focusMessageId && !attention) locateMessage(focusMessageId);
  }, [focusMessageId]);

  useLayoutEffect(() => {
    if (!jump || jump.found) return;
    const stream = streamRef.current;
    const content = contentRef.current;
    if (!stream || !content) return;
    const index = conversationEntries.findIndex(entry => entry.type === 'message'
      ? entry.message.id === jump.id : entry.messages.some(item => item.id === jump.id));
    if (index < 0) return;
    if (!original.current) {
      const top = stream.getBoundingClientRect().top;
      const row = Array.from(content.children).find(item => item.hasAttribute('data-reading-key') && item.getBoundingClientRect().bottom > top);
      original.current = { key: row?.getAttribute('data-reading-key') ?? undefined, offset: row ? row.getBoundingClientRect().top - top : 0,
        top: stream.scrollTop, innerTop: row?.querySelector('.process-scroll')?.scrollTop, groups: expandedToolGroupIds };
    }
    scrollIntentRef.current = null;
    historyAnchorRef.current = null;
    pauseFollowing();
    const entry = conversationEntries[index];
    const expand = entry.type !== 'message' && !expandedToolGroupIds.has(entry.id);
    suppressNextContentNotificationRef.current = expand || index < renderedWindow.start;
    if (index < renderedWindow.start) setRenderedEntryLimit(current => Math.max(current, conversationEntries.length - index + 2));
    if (expand) setExpandedToolGroupIds(prev => new Set([...prev, entry.id]));
    setJump({ id: jump.id, found: true });
  }, [jump, conversationEntries, renderedWindow.start, expandedToolGroupIds]);

  // A saved location can predate this page. Bound automatic lookups and stop if the oldest ID didn't change.
  const oldestId = conversationEntries[0] && conversationEntryKey(conversationEntries[0]);
  useEffect(() => {
    if (!jump || jump.found || historyLoading || !historyHasMore || !oldestId || phase !== 'connected' || historyLookups.current >= 3) return;
    if (conversationEntries.some(entry => entry.type === 'message' ? entry.message.id === jump.id : entry.messages.some(item => item.id === jump.id))) return;
    historyLookups.current++;
    loadOlder(true);
  }, [jump, oldestId, phase, historyHasMore]);

  useLayoutEffect(() => {
    if (!focusedId) return;
    const target = Array.from(contentRef.current?.querySelectorAll<HTMLElement>('[data-message-id]') ?? [])
      .find(node => node.dataset.messageId === focusedId);
    if (!target) return;
    const align = () => target.scrollIntoView({ block: 'start', inline: 'nearest' });
    align();
    // WebView may initially position an off-screen row using its intrinsic placeholder height.
    const frame = window.requestAnimationFrame(align);
    return () => window.cancelAnimationFrame(frame);
  }, [focusedId]);

  function returnToReading() {
    if (original.current) {
      returning.current = true;
      pauseFollowing();
      scrollIntentRef.current = null;
      historyAnchorRef.current = null;
      setExpandedToolGroupIds(original.current.groups);
    }
    setJump(undefined);
  }

  useLayoutEffect(() => {
    const stream = streamRef.current;
    const anchor = original.current;
    if (!returning.current || !stream || !anchor) return;
    returning.current = false;
    original.current = null;
    const row = Array.from(contentRef.current?.children ?? []).find(item => item.getAttribute('data-reading-key') === anchor.key);
    const inner = row?.querySelector('.process-scroll');
    if (inner && anchor.innerTop !== undefined) inner.scrollTop = anchor.innerTop;
    stream.scrollTop = row ? stream.scrollTop + row.getBoundingClientRect().top - stream.getBoundingClientRect().top - anchor.offset : anchor.top;
    scrollTopRef.current = stream.scrollTop;
    if (nearBottom(stream)) resumeFollowing();
  }, [jump]);

  useMenuSource(streamRef, actionMessage?.id, 'message');
  const sendOrigin = useChatArrival(streamRef, followingRef, readingKey, chatTail(visibleMessages.at(-1)),
    !!(jump || historyLoading || searchOpen || actionMessage || selectedAgentId || phase !== 'connected'));

  return (
    <main ref={screenRef} className="app-screen conversation-screen">
      <header className="top-bar conversation-top-bar">
        <button className="back-button nav-icon-button" type="button" onClick={onBack} aria-label="返回任务列表"><ArrowLeftIcon /></button>
        <div className="conversation-title"><h1 title={thread.title}>{thread.title}</h1></div>
        <div className="conversation-actions">
          <ConnectionStatus phase={phase} detail={phaseDetail} onReconnect={onReconnect} />
          <button className="nav-icon-button conversation-more" type="button"
            aria-label="对话操作" aria-haspopup="dialog" onClick={() => actionsRef.current?.showModal()}><MoreIcon /></button>
        </div>
        <div className="session-controls">
          <span key={controlHint ?? 'project'} className="session-project" data-control={controlHint ? control.tone : undefined}>
            {controlHint ?? (thread.projectless || !thread.cwd ? '无项目对话' : thread.projectLabel || thread.cwd.split(/[\\/]/).filter(Boolean).at(-1))}
          </span>
          <button className="session-summary" type="button" aria-label={antigravity ? 'Antigravity 对话设置' : '模型、权限与额度'} aria-haspopup="dialog" onClick={openSettings}>
            <b>{antigravity ? antigravityModelLabel : activeModel?.displayName || selectedModel || '模型未读取'}</b>
            <ChevronDownIcon className="session-chevron" />
            {!antigravity && selectedPermissionMode === 'full-access' && <ShieldIcon aria-label="完全访问" />}
          </button>
        </div>
      </header>



      {hasAgents && (
        <nav ref={agentStrip} className="agent-strip" aria-label="协作 Subagent">
          {displayedSubagents.map((agent, index) => {
            const presentation = agentStatePresentation(agent.state);
            return (
              <button
                className={`agent-chip agent-state-${presentation.className}`}
                key={agent.id}
                type="button"
                title={agent.id}
                onClick={() => onSelectAgent(agent.id)}
              >
                <i style={{ '--agent-hue': (index * 67 + 250) % 360 } as React.CSSProperties} />
                <strong>{agent.label}</strong>
                <small>{presentation.label}</small>
              </button>
            );
          })}
          {subagents.length > 6 && (
            <button className="agent-overflow-toggle" type="button" onClick={() => setAgentsExpanded((current) => !current)}>
              {agentsExpanded ? '收起' : `+${hiddenSubagentCount}`}
            </button>
          )}
        </nav>
      )}

      {jump && <MessageLocation found={jump.found} hasMore={historyHasMore} loading={historyLoading}
        onMore={phase === 'connected' ? () => loadOlder(true) : undefined} onSearch={() => setSearchOpen(true)}
        onReturn={returnToReading} onClose={() => { original.current = null; setJump(undefined); }} />}
      {searchOpen && <MessageSearchSheet beforeId={focusedId} messages={visibleMessages} bookmarks={threadBookmarks}
        options={searchOptions} onChange={setSearchOptions} hasMore={historyHasMore} loading={historyLoading}
        onSelect={locateMessage} onMore={phase === 'connected' ? () => loadOlder(true) : undefined}
        onRemove={id => bookmark(id, false)} onClose={() => setSearchOpen(false)} />}
      {actionMessage && <MessageActionsSheet message={actionMessage} assistant={assistant} messageScope={messageScope}
        onReviewDraft={!readOnly ? onReviewDraft : undefined} reviewTargets={reviewTargets}
        bookmarked={saved.has(actionMessage.id)} onBookmark={bookmark} onClose={() => setActionMessage(undefined)} />}
      <div className="conversation-body">
        <section
          ref={streamRef}
          className="message-stream"
          aria-live="off"
          onWheel={event => {
            if (isInsideScrollableProcess(event.target)) { pauseFollowing(); return; }
            if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) noteUserScroll(event.deltaY < 0 ? 'older' : 'newer');
          }}
          onKeyDown={event => {
            if (event.target !== event.currentTarget) return;
            if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey)) noteUserScroll('older');
            else if (['ArrowDown', 'PageDown', 'End', ' '].includes(event.key)) noteUserScroll('newer');
          }}
          onTouchStart={event => {
            if (isInsideScrollableProcess(event.target)) {
              touchOriginRef.current = null;
              pauseFollowing();
              return;
            }
            const touch = event.touches.length === 1 ? event.touches[0] : undefined;
            touchOriginRef.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
            olderRequestedRef.current = false;
          }}
          onTouchMove={event => {
            const start = touchOriginRef.current;
            const touch = event.touches.length === 1 ? event.touches[0] : undefined;
            if (!start || !touch) return;
            const distanceY = touch.clientY - start.y;
            if (Math.abs(distanceY) < 8 || Math.abs(distanceY) < Math.abs(touch.clientX - start.x)) return;
            touchOriginRef.current = { x: touch.clientX, y: touch.clientY };
            noteUserScroll(distanceY > 0 ? 'older' : 'newer');
            if (distanceY > 0 && event.currentTarget.scrollTop <= 3 && !olderRequestedRef.current) {
              olderRequestedRef.current = true;
              loadOlder();
            }
          }}
          onScroll={(event) => {
            const previousTop = scrollTopRef.current;
            const stream = event.currentTarget;
            const top = stream.scrollTop;
            scrollTopRef.current = top;
            const intent = scrollIntentRef.current;
            const direction = intent && performance.now() < intent.until ? intent.direction : undefined;
            const historyAnchor = historyAnchorRef.current;
            if (direction && historyLoading && historyAnchor?.row?.isConnected) {
              historyAnchor.offset = historyAnchor.row.getBoundingClientRect().top - stream.getBoundingClientRect().top;
            }
            if (direction === 'older' && top <= 3 && top < previousTop - 1 && !olderRequestedRef.current && !nearBottom(stream)) {
              olderRequestedRef.current = true;
              loadOlder();
            }
            if (top > 24) olderRequestedRef.current = false;
            if (direction === 'newer' && !followingRef.current && top >= previousTop && nearBottom(stream)) resumeFollowing();
          }}
        >
          <div ref={contentRef} className="message-stream-content">
            {renderedWindow.hiddenCount > 0 && (
              <button
                className="history-load-button"
                type="button"
                onClick={() => loadOlder()}
              >
                显示更早的已载入记录（{Math.min(RENDERED_ENTRY_CHUNK, renderedWindow.hiddenCount)} 条）
              </button>
            )}
            {historyHasMore && renderedWindow.hiddenCount === 0 && (
              <button
                className="history-load-button"
                type="button"
                disabled={historyLoading || phase !== 'connected'}
                onClick={() => loadOlder()}
              >
                {historyLoading ? '正在载入更早记录…' : '载入更早记录'}
              </button>
            )}
            {visibleMessages.length === 0 && approvals.length === 0 && questions.length === 0 && (historyLoading ?
              <div className="conversation-empty"><p className="initial-read" role="status">正在读取对话…</p></div> :
              <div className="conversation-empty">
                <AssistantIllustration assistant={assistant} />
                <h2>{readOnly ? '暂无对话记录' : '开始对话'}</h2>
                {!readOnly && <p>输入指令，{assistantName} 将在电脑上的当前任务中执行。输入 / 可查看手机命令。</p>}
              </div>
            )}
            {renderedWindow.entries.map((entry) => entry.type === 'message' ? (
              <MessageBubble readingKey={conversationEntryKey(entry)} key={conversationEntryKey(entry)} message={entry.message} assistantName={assistantName}
                executing={entry.message.id === executingMessage}
                onMessageActions={setActionMessage} focused={focusedId === entry.message.id} bookmarked={saved.has(entry.message.id)}
                agentTargets={entry.agentTargets} onOpenAgent={onOpenThread} onLoadAttachment={onLoadAttachment} onDownloadAttachment={onDownloadAttachment} onDiscardLocalMessage={onDiscardLocalMessage} />
            ) : entry.messages.length === 0 ? (
              <div key={entry.id} data-reading-key={conversationEntryKey(entry)} className="process-label" data-active>{processLabel(entry, currentTurnId, thread.state)}</div>
            ) : (
              <details
                className={`tool-call-group${entry.type === 'process' ? ' turn-process' : ''}${entry.messages.some((message) => message.status === 'streaming') ? ' is-streaming' : ''}`}
                key={entry.id}
                data-reading-key={conversationEntryKey(entry)}
                open={expandedToolGroupIds.has(entry.id)}
                onToggle={(event) => {
                  if (event.target !== event.currentTarget) return;
                  const open = event.currentTarget.open;
                  if (open && !expandedToolGroupIds.has(entry.id) && entry.type === 'process') pauseFollowing();
                  setExpandedToolGroupIds((current) => {
                    if (current.has(entry.id) === open) return current;
                    suppressNextContentNotificationRef.current = true;
                    const next = new Set(current);
                    if (open) next.add(entry.id);
                    else next.delete(entry.id);
                    return next;
                  });
                }}
              >
                <summary>
                  {entry.type === 'process' ? <>
                    <span className="process-label" data-active={executing && entry.turnSummary?.turnId === currentTurnId || undefined}>
                      {processLabel(entry, phase === 'connected' ? currentTurnId : undefined, thread.state)}
                    </span>
                    <span className="process-count">{entry.messages.length} 项</span>
                    <ChevronRightIcon className="tool-group-disclosure" />
                  </> : <>
                    <ChevronRightIcon className="tool-group-disclosure" />
                    <strong>工具调用 · {entry.messages.length}</strong>
                    <small>{entry.messages.slice(0, 3).map((message) => message.toolName || '工具').join('、')}{entry.messages.length > 3 ? '…' : ''}</small>
                    <span className="tool-group-summary-actions">
                      <span className="tool-group-action">展开</span>
                    </span>
                  </>}
                </summary>
                {expandedToolGroupIds.has(entry.id) && (() => {
                  const renderItem = (message: RemoteMessage) => isContextCompactionItem({ type: message.itemType })
                    ? <p className="process-compaction" key={message.id} data-message-id={message.id} data-located={focusedId === message.id || undefined}>{message.content}</p>
                    : <MessageBubble key={message.id} message={message} assistantName={assistantName}
                      onMessageActions={setActionMessage} focused={focusedId === message.id} bookmarked={saved.has(message.id)}
                      agentTargets={entry.agentTargetsByMessage[message.id] ?? []} onOpenAgent={onOpenThread} onLoadAttachment={onLoadAttachment} onDownloadAttachment={onDownloadAttachment} />;
                  return entry.type === 'process' ? <ProcessWindow items={entry.messages} focusedId={focusedId}>{renderItem}</ProcessWindow>
                    : <div className="tool-call-group-items">{entry.messages.map(renderItem)}</div>;
                })()}
              </details>
            ))}
            {needsDesktop && <p className="attention-target desktop-attention" tabIndex={-1}
              data-attention-kind={attention.kind}>此项需要在电脑上的 Codex 对话中处理。</p>}
          </div>
        </section>
        {(hasNewContent || frozenEntryEnd != null) && (
          <button className="new-content-button" type="button" onClick={() => { original.current = null; setJump(undefined); scrollToBottom(); }}>
            <ChevronDownIcon aria-hidden="true" />
            <strong>{hasNewContent ? '查看新内容' : '回到最新'}</strong>
          </button>
        )}
      </div>

      <TransientActivity running={executing} assistantName={assistantName} content={reasoning?.content} summaryId={reasoning?.id} startedAt={thread.currentTurnStartedAt} />
      <CompactionStatusBar status={compaction?.phase === 'succeeded' ? null : compaction} onDismiss={onDismissCompaction} />
      <ConversationContextPanel key={thread.id} thread={thread} messages={messages} />
      {!control.blocked && <PromptQueuePanel items={promptQueue} attention={attention?.kind === 'queue' ? attention : undefined}
        onCancel={onCancelQueuedPrompt} onPromote={onPromoteQueuedPrompt} onResume={onResumePromptQueue} running={running} />}
      <AssistantSettingsSheet dialogRef={settingsRef} titleId="session-options" title="对话设置" closeLabel="关闭对话设置"
        onClosed={() => setSettingsOpen(false)}>
        {settingsOpen && <>
          {modelProblem && <p className="model-problem" role="alert">{modelProblem}</p>}
          {antigravity ? <AntigravityModelPicker catalog={antigravityModels} value={selectedModel} onChange={onSelectModel}
            disabled={readOnly || phase !== 'connected'} pending={modelPending} running={running || approvals.length > 0} /> :
            <section className="assistant-model-fields" aria-label="任务设置">
              <label className="assistant-model-field">
                <span>Codex 模型</span>
                <AssistantSelect aria-label="Codex 模型" value={selectedModel} onValueChange={onSelectModel} disabled={control.blocked || modelPending}>
                  <option value="" disabled>模型未读取</option>
                  {selectedModel && !activeModel && <option value={selectedModel}>{selectedModel}</option>}
                  {models.filter((model) => !model.hidden).map((model) => <option key={model.id} value={model.model}>{model.displayName || model.model}</option>)}
                </AssistantSelect>
              </label>
              <label className="assistant-model-field">
                <span>思考强度</span>
                <AssistantSelect aria-label="思考强度" value={selectedEffort} onValueChange={onSelectEffort} disabled={control.blocked || modelPending || effortOptions.length === 0}>
                  <option value="" disabled>桌面默认</option>
                  {selectedEffort && !effortOptions.some(e => e.reasoningEffort === selectedEffort) && <option value={selectedEffort}>{selectedEffort}</option>}
                  {effortOptions.map((effort) => <option key={effort.reasoningEffort} value={effort.reasoningEffort}>{effort.reasoningEffort}</option>)}
                </AssistantSelect>
              </label>
              {canChangePermissionMode && !control.blocked && <label className="assistant-model-field">
                <span>权限 / 审阅</span>
                <AssistantSelect aria-label="权限 / 审阅" value={selectedPermissionMode} onValueChange={value => {
                  const mode = value as PermissionMode;
                  if (mode === 'full-access' && mode !== selectedPermissionMode) setConfirmFullAccess(true);
                  else void onSelectPermissionMode(mode);
                }} disabled={phase !== 'connected'}>
                  <option value="auto">自动 · 工作区</option>
                  <option value="granular">严格确认</option>
                  <option value="read-only">严格审阅 · 只读</option>
                  <option value="guardian-approvals">替我审阅</option>
                  <option value="full-access">完全访问</option>
                </AssistantSelect>
              </label>}
              {permissionModeStatus && <div className="permission-mode-status" role="status" aria-live="polite">{permissionModeStatus}</div>}
            </section>}
          {stopOnly && canInterrupt && !readOnly &&
            <p className="session-settings-note">原窗口已断开。可停止原轮次，或在电脑任务中心的「占用诊断」中用原账号接回服务。停止本轮不会提交新任务。</p>}
          {thread.sharedTurnId && thread.sharedTurnId === currentTurnId && canSteer && !control.blocked &&
            <p className="session-settings-note">已连接桌面当前轮次。可引导或手动停止，断线不会停止任务。</p>}
          {thread.mobileManaged && !thread.sharedTurnId && <p className="session-settings-note">模型与思考强度在手机发起的下一轮生效。</p>}
          {thread.mobileManaged && !thread.sharedTurnId && onHandoff && !readOnly && !selectedAgentId && <>
            <button type="button" className="secondary-button" disabled={handingOff || running || control.blocked}
              onClick={async () => {
                setHandingOff(true);
                try { await onHandoff(thread.id); } finally { setHandingOff(false); }
              }}>{handingOff ? '正在移交…' : '转到电脑继续'}</button>
            {!handoffStatus && <p className="session-settings-note" role="status">{running
              ? '请先处理待确认事项，等任务结束后再移交。'
              : '空闲时自动释放占用。点此在电脑上打开原对话。'}</p>}
          </>}
          {handoffStatus && !selectedAgentId && <p className="session-settings-note" role="status">{handoffStatus}</p>}
          {thread.mobileSendOnly && <p className="session-settings-note">模型与思考强度仅用于手机普通发送。</p>}
          {accountPanel}
          <GitDiffPanel snapshot={gitDiff} onRefresh={onRefreshGitDiff} />
          {notice}
        </>}
      </AssistantSettingsSheet>
      {confirmFullAccess && settingsOpen && !stopOnly && <ConfirmationDialog title="允许完全访问？" icon={<ShieldIcon />}
        confirmLabel="允许完全访问" pendingLabel="正在应用…" disabled={phase !== 'connected'} onClose={() => setConfirmFullAccess(false)}
        onConfirm={async () => {
          if (!await onSelectPermissionMode('full-access')) throw new Error('电脑未确认权限变更，请检查连接或在桌面核对后重试。');
        }}>
        <p>Codex 在这段对话中可以访问工作区以外的文件、运行命令，执行时不会弹出常规审批。</p>
        <p>你可以在对话设置里切回其他权限模式。</p>
      </ConfirmationDialog>}
      <dialog className="session-dialog conversation-actions-dialog" ref={actionsRef} data-draggable-sheet aria-labelledby="conversation-actions-title"
        onClick={event => { if (event.target === event.currentTarget) actionsRef.current?.close(); }}>
        <SheetGrip dialogRef={actionsRef} />
        <div className="session-sheet">
          <header className="sheet-title-row">
            <div className="action-sheet-heading">
              <h2 id="conversation-actions-title">对话操作</h2>
              <p>{thread.title}</p>
            </div>
            <button className="icon-button nav-icon-button" type="button" aria-label="关闭对话操作" onClick={() => actionsRef.current?.close()}><CloseIcon /></button>
          </header>
          <div className="conversation-action-list">
            <button className="conversation-action-row" type="button" onClick={() => {
              closeDialogForHandoff(actionsRef.current);
              setSearchOpen(true);
            }}>
              <span className="management-icon" aria-hidden="true"><SearchIcon /></span>
              <span><strong>查找消息与收藏</strong><small>按发言人、文件或失败状态查找 · {saved.size} 条收藏</small></span>
              <ChevronRightIcon aria-hidden="true" />
            </button>
            {onNotificationSettings && <button className="conversation-action-row" type="button" onClick={() => {
              closeDialogForHandoff(actionsRef.current);
              onNotificationSettings(thread.id);
            }}>
              <span className="management-icon" aria-hidden="true"><BellIcon /></span>
              <span><strong>此对话通知</strong><small>选择需要提醒的事件</small></span>
              <ChevronRightIcon aria-hidden="true" />
            </button>}
            {running && onTaskPower && <button className="conversation-action-row" type="button" disabled={phase !== 'connected'} onClick={() => {
              closeDialogForHandoff(actionsRef.current);
              onTaskPower();
            }}>
              <span className="management-icon" aria-hidden="true"><MonitorIcon /></span>
              <span><strong>熄屏挂机</strong><small>让电脑保持唤醒，直到本轮结束</small></span>
              <ChevronRightIcon aria-hidden="true" />
            </button>}
            {onArchive && <button className="conversation-action-row" type="button" disabled={running || approvals.length > 0 || phase !== 'connected'} onClick={() => {
              closeDialogForHandoff(actionsRef.current);
              onArchive();
            }}>
              <span className="management-icon" aria-hidden="true"><ArchiveIcon /></span>
              <span><strong>归档这段对话</strong><small>{running || approvals.length ? '本轮结束后可归档' : '从对话列表移到已归档'}</small></span>
              <ChevronRightIcon aria-hidden="true" />
            </button>}
          </div>
        </div>
      </dialog>
      {(phase !== 'connected' || (thread.state === 'waiting_input' && !candidates.length && !answerKey) || (thread.state === 'waiting_approval' && !approvals.length) ||
        (!running && !['idle', 'not_loaded'].includes(thread.state))) && <div key={phase + ':' + thread.state} className="composer-status" role="status">
        {phase !== 'connected' ? '连接中断，等待恢复' :
          thread.state === 'waiting_input' ? (questions.length || approvals.some(approval => approval.method === 'item/tool/requestUserInput') ? '等待输入' : '等待在电脑端回答') :
          thread.state === 'waiting_approval' ? '等待审批' :
          thread.state === 'quota_limited' ? <span className="quota-status">
            <span>Codex 额度已达到上限</span>
            <button type="button" className="secondary-button" onClick={openSettings}>查看额度</button>
          </span> : thread.state === 'error' ? '执行异常' : '等待同步'}
      </div>}
      {!settingsOpen && notice}
      {showExpiry && <div className="composer-status question-expired" role="status">
        <span>原问题已过期，请查看最新对话。</span>
        <button type="button" className="nav-icon-button" aria-label="关闭问题过期提示" onClick={dismissExpiry}><CloseIcon /></button>
      </div>}
      {stopOnly && !readOnly && canInterrupt && <div className="composer-status" role="status">原窗口已断开。可停止本轮或保存草稿。</div>}
      {!stopOnly && (questions.length > 0 || approvals.length > 0) && (
        <section className="conversation-attention" aria-label="待处理事项">
          {approvals.map(approval => (
            <div key={approval.id} className="attention-target" tabIndex={-1}
              data-attention-kind={approvalAttention(approval.method, approvalKey(approval.wireId)).kind} data-attention-id={approvalKey(approval.wireId)}>
              <fieldset className="approval-connection" disabled={phase !== 'connected'}>
                <ApprovalCard approval={approval} permissionMode={selectedPermissionMode} onResolve={onResolveApproval} />
              </fieldset>
            </div>
          ))}
          {questions.map(group => (
            <div key={questionGroupKey(group[0]!)} className="attention-target" tabIndex={-1} data-attention-kind="input" data-attention-id={group[0]!.id}>
              <AsyncQuestionCard questions={group} disabled={control.blocked || modelPending}
                outcomes={questionOutcomes} onAnswer={answer} />
            </div>
          ))}
        </section>
      )}
      {readOnly ? <p className="composer-status device-read-only" role="status">此设备可查看对话。发送消息需要在电脑端授权。</p>
        : <Composer draftKey={draftKey} answerKey={answerKey} assistantName={assistantName} waitForIdle={antigravity || blockComposer} modelSwitchPending={antigravity && modelPending}
        sendBlocked={blockComposer} steerOnly={control.steerOnly} allowDisconnectedDraft
        allowAttachments={!stopOnly && canTransfer && (!antigravity || antigravityAttachments === true)} inboxFile={!stopOnly && canTransfer ? inboxFile : undefined} loadInboxPreview={loadInboxPreview}
        onClearInboxFile={onClearInboxFile} connected={phase === 'connected'} running={running || stopOnly} canInterrupt={canInterrupt}
        canSteer={canSteer && !blockComposer} models={models} skills={skills} onSend={(...args) => {
          if (blockComposer || (control.steerOnly && args[2] !== 'steer')) return false;
          sendOrigin.current = args[2] === 'queue' ? undefined : composerOrigin(streamRef.current);
          if (args[2] !== 'queue' && (!followingRef.current || renderedEntryLimit > DEFAULT_RENDERED_ENTRY_LIMIT)) scrollToBottom();
          return onSend(...args);
        }} onInterrupt={onInterrupt} />}
      {selectedAgent && (
        <dialog ref={agentDialogRef} className="session-dialog agent-sheet" data-draggable-sheet
          aria-label={`${selectedAgent.label} Subagent 详情`}
          onClose={event => afterDialogClose(event, () => onSelectAgent(null))}
          onClick={event => { if (event.target === event.currentTarget) agentDialogRef.current?.close(); }}>
          <SheetGrip dialogRef={agentDialogRef} />
          <section className="session-sheet">
            <header className="agent-sheet-heading">
              <span className={`agent-detail-state agent-state-${agentStatePresentation(selectedAgent.state).className}`} />
              <div><strong>{selectedAgent.label}</strong><small>{agentStatePresentation(selectedAgent.state).label}</small></div>
              <button type="button" onClick={() => agentDialogRef.current?.close()} className="nav-icon-button" aria-label="关闭 Subagent 详情"><CloseIcon /></button>
            </header>
            <dl>
              {selectedAgent.thread?.agentRole && <><dt>角色</dt><dd>{selectedAgent.thread.agentRole}</dd></>}
              {selectedAgent.thread?.preview && <><dt>最近任务</dt><dd>{selectedAgent.thread.preview}</dd></>}
              {selectedAgent.thread?.model && <><dt>模型</dt><dd>{selectedAgent.thread.model}{selectedAgent.thread.effort ? ` · ${selectedAgent.thread.effort}` : ''}</dd></>}
              <dt>任务 ID</dt><dd><code>{selectedAgent.id}</code></dd>
            </dl>
            <button className="primary-button agent-open-thread" type="button" onClick={() => {
              closeDialogForHandoff(agentDialogRef.current);
              onOpenThread(selectedAgent.id);
            }}>
              {selectedAgent.thread ? '打开 Subagent 任务' : '按任务 ID 直接打开'}
            </button>
            {!selectedAgent.thread && (
              <p className="agent-not-loaded">该 Subagent 尚未进入任务索引；客户端会使用活动记录中的任务 ID 直接向 Host 请求。</p>
            )}
          </section>
        </dialog>
      )}
    </main>
  );
}
