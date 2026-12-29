export const WIRE_PROTOCOL = 'codex-mobile-v1' as const;

export type Assistant = "codex" | "antigravity";
export type MessageAttachment = { type: "image" | "file"; uploadId: string; fileName: string; mimeType: string; localPath?: string };

export type ApprovalDecision =
  | { kind: "answerQuestions"; answers: Record<string, string> }
  | "accept"
  | "acceptForSession"
  | "decline"
  | "cancel"
  | { kind: "acceptWithExecpolicyAmendment"; execpolicyAmendment: unknown }
  | { kind: "applyNetworkPolicyAmendment"; networkPolicyAmendment: unknown };

export interface AccountUsage {
  plan: string | null;
  checkedAt: number;
  windows: { group: string; limitId?: string; minutes: number | null; remainingPercent: number; resetsAt: number | null }[];
  resetCredits?: { availableCount: number; cards: UsageResetCard[] };
}

export interface UsageResetCard {
  id: string;
  title: string | null;
  expiresAt: number | null;
}

export type UsageResetOutcome = "reset" | "alreadyRedeemed" | "nothingToReset" | "noCredit";

/** Complete local project catalog, with the primary folder first. */
export interface DesktopProject {
  id: string;
  name: string;
  rootPaths: string[];
}

export interface ThreadSummary {
  assistant?: Assistant;
  projectless?: boolean;
  projectLabel?: string;
  projectId?: string;
  projectRoot?: string;
  mobileManaged?: boolean;
  model?: string | null;
  effort?: string | null;
  id: string;
  name: string | null;
  preview: string;
  cwd: string;
  modelProvider: string;
  updatedAt: number;
  status: unknown;
  parentThreadId: string | null;
  agentNickname: string | null;
  agentRole: string | null;
  source: unknown;
}

export interface ModelOption {
  id: string;
  model: string;
  displayName: string;
  description: string;
  hidden: boolean;
  isDefault: boolean;
  defaultReasoningEffort: string | null;
  supportedReasoningEfforts: Array<{ reasoningEffort: string; description?: string }>;
}


export type PermissionMode = "auto" | "granular" | "read-only" | "guardian-approvals" | "full-access";
export type PromptDeliveryMode = "auto" | "steer" | "queue";
export type PromptQueueStatus = "queued" | "sending" | "paused" | "failed" | "uncertain";

export interface PromptQueueItem {
  id: string;
  threadId: string;
  clientUserMessageId: string;
  text: string;
  createdAt: number;
  updatedAt: number;
  status: PromptQueueStatus;
  fileNames: string[];
  error?: string;
}


export interface GitDiffSnapshot {
  threadId: string;
  cwd: string;
  repositoryRoot: string;
  diff: string;
  files: number;
  additions: number;
  deletions: number;
  truncated: boolean;
  generatedAt: number;
  error?: string;
}

export interface SkillOption {
  cwd: string;
  name: string;
  description: string;
  shortDescription?: string;
  path: string;
  scope: unknown;
  enabled: boolean;
}

export interface ThreadHistoryPageInfo {
  nextCursor: string | null;
  backwardsCursor: string | null;
  hasMore: boolean;
  legacyFullHistory?: boolean;
}

export interface SyncMetadata {
  syncVersion?: string;
  syncCursor?: number;
}

export interface WireApprovalRequest {
  requestId: number | string;
  method: string;
  threadId?: string;
  turnId?: string;
  itemId?: string;
  title: string;
  detail?: string;
  command?: string;
  cwd?: string;
  reason?: string;
  availableDecisions: ApprovalDecision[];
  raw: unknown;
}

export type ArchiveRequest =
  | { type: "archive.list"; cursor?: string }
  | { type: "archive.set"; threadId: string; archived: boolean };

export type ArchiveResult = { type: "archive.result"; requestId: string; threads?: ThreadSummary[]; nextCursor?: string | null; threadId?: string; archived?: boolean };

export type CompletionEvent = {
  sequence: number;
  observedAt: number;
  threadId: string;
  turnId: string;
  status: "completed" | "failed" | "interrupted" | "quota_limited";
};

export type CodexCompatibility = {
  appServer: "ready" | "offline";
  desktopIpc: "disabled" | "offline" | "ready" | "incompatible";
  desktopIpcIssue?: "missing" | "denied" | "timeout" | "disconnected";
  desktopReadMode?: "standby" | "native" | "history" | "unavailable";
  desktopVersion?: string;
  cliVersion?: string;
  streamVersion?: number;
  readCheck?: "checking" | "passed" | "failed";
  diagnostics?: {
    sharedControl: "available" | "unavailable" | "unknown";
    sharedReconnect?: "supported" | "legacy";
    nativeTools?: { send: boolean; create: boolean; open: boolean };
    launcher?: { shortcut: boolean; cli: boolean; newerDesktop: boolean };
    checkedAt?: number;
    loginPending: boolean;
    archiveCheck?: { at: number; state: "ok" | "unavailable" };
  };
};

export type DevicePermission = "chat" | "approvals" | "files" | "control";
export type DeviceAccess = { label: string; permissions: DevicePermission[] };

export type ClientMessage =
  | { type: "completion.resume"; generation?: string; after?: number }
  | (ArchiveRequest & { requestId: string })
  | { type: "usage.read"; requestId: string }
  | { type: "ping"; id?: string }
  | { type: "threads.list"; requestId?: string; limit?: number }
  | { type: "threads.sync"; requestId?: string; knownVersion?: number }
  | { type: "sync.resume"; requestId?: string; syncVersion?: string; cursor?: number; threadIds?: string[]; historyDetails?: boolean }
  | { type: "models.list"; requestId?: string }
  | { type: "projects.list"; requestId?: string }
  | { type: "skills.list"; requestId?: string; cwd?: string }
  | { type: "thread.open"; requestId?: string; threadId: string; historyLimit?: number; knownTurnIds?: string[]; historyDetails?: boolean }
  | { type: "thread.close"; requestId?: string; threadId: string }
  | { type: "thread.history"; requestId?: string; threadId: string; cursor?: string | null; limit?: number; knownTurnIds?: string[]; historyDetails?: boolean }
  | { type: "thread.item"; requestId: string; threadId: string; key: string; offset: number }
  | { type: "thread.start"; requestId?: string; cwd?: string; destination?: "projectless" | "newProject"; projectName?: string; model?: string; modelProvider?: string; prompt?: string; mobileManaged?: boolean; preferDesktop?: boolean; assistant?: Assistant; attachments?: MessageAttachment[] }
  | { type: "thread.handoff"; requestId: string; threadId: string }
  | { type: "thread.compact"; requestId?: string; threadId: string }
  | { type: "thread.settings"; requestId?: string; threadId: string; model?: string; effort?: string; summary?: "auto" | "concise" | "detailed" | "none"; permissionMode?: PermissionMode; collaborationMode?: unknown }
  | { type: "prompt.queue.list"; requestId?: string; threadId?: string }
  | { type: "prompt.queue.cancel"; requestId?: string; itemId: string }
  | { type: "prompt.queue.promote"; requestId?: string; itemId: string }
  | { type: "prompt.queue.resume"; requestId?: string; threadId: string }
  | { type: "thread.diff.get"; requestId?: string; threadId: string }
  | {
      type: "turn.start";
      sharedControl?: boolean;
      requestId?: string;
      threadId: string;
      text: string;
      clientUserMessageId?: string;
      deliveryMode?: PromptDeliveryMode;
      expectedTurnId?: string;
      questionTurnId?: string;
      model?: string;
      effort?: string;
      summary?: "auto" | "concise" | "detailed" | "none";
      skill?: { name: string; path: string };
      permissionMode?: PermissionMode;
      collaborationMode?: unknown;
      attachments?: MessageAttachment[];
    }
  | { type: "turn.interrupt"; sharedControl?: boolean; requestId?: string; threadId: string; turnId: string }
  | { type: "approval.resolve"; requestId?: string; approvalRequestId: number | string; scope?: Pick<WireApprovalRequest, 'threadId' | 'turnId' | 'itemId' | 'method'>; decision: ApprovalDecision };

export type EmqxTraffic = { month: string; day: number; bytes: number; today: number };

export type ServerMessagePayload =
  | ArchiveResult
  | { type: "welcome"; emqxTraffic?: EmqxTraffic; version: string; serverId: string; codexReady: boolean; codexAccountSwitching?: boolean; desktopOnly?: boolean; desktopIpcReady?: boolean; projectCreation?: boolean; mobileManagedThreads?: boolean; threadHandoff?: boolean; archiveManagement?: boolean; attachmentCleanup?: boolean; antigravityAvailable?: boolean; antigravityAttachments?: boolean; syncVersion?: string; latestCursor?: number; threadIndexVersion?: number; completionReplay?: boolean; codexCompatibility?: CodexCompatibility; deviceAccess?: DeviceAccess }
  | { type: "completion.events"; generation: string; events: CompletionEvent[]; replay?: boolean }
  | { type: "codex.compatibility"; status: CodexCompatibility }
  | { type: "pong"; emqxTraffic?: EmqxTraffic; id?: string }
  | { type: "sync.replay"; requestId?: string; syncVersion: string; fromCursor: number; toCursor: number; events: ServerMessage[] }
  | { type: "sync.reset"; requestId?: string; syncVersion: string; latestCursor: number; reason: string }
  | { type: "threads"; requestId?: string; threads: ThreadSummary[]; nextCursor?: string | null; desktopProjectMap?: DesktopProject[] }
  | { type: "threads.snapshot"; requestId?: string; version: number; threads: ThreadSummary[]; desktopProjectMap?: DesktopProject[] }
  | { type: "threads.delta"; requestId?: string; baseVersion: number; version: number; upserts: ThreadSummary[]; removedIds: string[]; desktopProjectMap?: DesktopProject[] }
  | { type: "models"; requestId?: string; models: ModelOption[] }
  | { type: "projects"; requestId?: string; projects: { path: string; name: string }[] }
  | { type: "skills"; requestId?: string; skills: SkillOption[] }
  | { type: "thread"; requestId?: string; thread: unknown; history?: ThreadHistoryPageInfo }
  | { type: "thread.history"; requestId?: string; threadId: string; turns: unknown[]; history: ThreadHistoryPageInfo }
  | { type: "thread.item"; requestId: string; threadId: string; key: string; offset: number; bytes: number; data: string }
  | { type: "thread.handoff.done"; requestId: string; threadId: string; opened: boolean }
  | { type: "thread.compaction.accepted"; requestId?: string; threadId: string }
  | { type: "thread.settings.updated"; requestId?: string; threadId: string; settings?: { model: string | null; effort: string | null; mobileSendOnly?: boolean } }
  | { type: "usage.result"; requestId: string; usage: AccountUsage }
  | { type: "prompt.queue"; requestId?: string; items: PromptQueueItem[] }
  | { type: "prompt.queued"; requestId?: string; threadId: string; item: PromptQueueItem }
  | { type: "prompt.desktopQueued"; requestId?: string; threadId: string; queueId: string }
  | { type: "prompt.queue.updated"; threadId: string; items: PromptQueueItem[] }
  | { type: "prompt.queue.cancelled"; requestId?: string; threadId: string; itemId: string }
  | { type: "thread.diff"; requestId?: string; snapshot: GitDiffSnapshot }
  | { type: "turn.started"; requestId?: string; threadId: string; turn: unknown }
  | { type: "approval"; approval: WireApprovalRequest }
  | { type: "approvals.snapshot"; approvals: WireApprovalRequest[] }
  | { type: "approval.resolved"; requestId?: string; approvalRequestId: number | string }
  | { type: "event"; method: string; params: unknown }
  | { type: "status"; codexReady: boolean; detail?: string; desktopIpcReady?: boolean }
  | { type: "error"; requestId?: string; threadId?: string; code: string; message: string; detail?: unknown };

export type ServerMessage = ServerMessagePayload & SyncMetadata;


export type ConnectionPhase =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'offline'
  | 'error';

export type ThreadState = 'unknown' | 'not_loaded' | 'idle' | 'running' | 'waiting_approval' | 'waiting_input' | 'quota_limited' | 'error';
export type CompactionPhase = 'requested' | 'running' | 'retrying' | 'succeeded' | 'failed';
export interface CompactionStatus {
  threadId: string;
  phase: CompactionPhase;
  startedAt: number;
  updatedAt: number;
  turnId?: string;
  message?: string;
  automatic?: boolean;
}

export type MessageRole = 'user' | 'assistant' | 'system' | 'tool';

export interface RemoteThread {
  assistant?: Assistant;
  projectless?: boolean;
  projectLabel?: string;
  projectId?: string;
  projectRoot?: string;
  mobileManaged?: boolean;
  mobileRuntimeActive?: boolean;
  desktopControlTurnId?: string | null;
  sharedTurnId?: string;
  sharedDetached?: boolean;
  mobileSendOnly?: boolean;
  id: string;
  title: string;
  preview: string;
  updatedAt: number;
  state: ThreadState;
  unread: number;
  cwd: string;
  modelProvider: string;
  parentThreadId: string | null;
  agentNickname: string | null;
  agentRole: string | null;
  source: unknown;
  model?: string;
  effort?: string;
  permissionMode?: PermissionMode;
  currentTurnStartedAt?: number;
  lastTurnDurationMs?: number;
  tokenUsage?: { totalTokens: number; inputTokens: number; outputTokens: number; reasoningOutputTokens: number };
}

export interface RemoteAttachment {
  type: 'image' | 'file';
  name: string;
  path: string;
  mimeType?: string;
}

export interface RemoteMessage {
  deliveryAcknowledged?: boolean;
  deliveryState?: 'uploading' | 'sending' | 'unconfirmed';
  asyncAnswerIds?: string[];
  id: string;
  threadId: string;
  turnId?: string;
  role: MessageRole;
  content: string;
  attachments?: RemoteAttachment[];
  createdAt: number;
  /** Provenance for createdAt. Turn timestamps are ordering-only and must not be rendered as item times. */
  timestampSource?: 'item' | 'live' | 'observed' | 'turn';
  completedAt?: number;
  durationMs?: number;
  turnDurationMs?: number;
  assistantPhase?: 'commentary' | 'final_answer';
  status: 'streaming' | 'complete' | 'failed';
  toolName?: string;
  itemType?: string;
  detail?: unknown;
  collapsible?: boolean;
}

export interface ApprovalRequest {
  questions?: { id: string; question: string; options: string[]; secret: boolean }[];
  id: string;
  wireId: number | string;
  itemId?: string;
  threadId?: string;
  turnId?: string;
  title: string;
  method: string;
  description?: string;
  command?: string;
  cwd?: string;
  availableDecisions: ApprovalDecision[];
  createdAt: number;
}

export function isServerMessage(value: unknown): value is ServerMessage {
  if (!value || typeof value !== 'object') return false;
  return typeof (value as { type?: unknown }).type === 'string';
}

export function createRequestId(prefix = 'req'): string {
  const random = Math.random().toString(36).slice(2, 9);
  return `${prefix}_${Date.now().toString(36)}_${random}`;
}
