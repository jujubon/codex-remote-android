import type { IncomingMessage } from "node:http";
import { emqxTraffic } from "./emqx-traffic.js";
import { createHash, randomUUID } from "node:crypto";
import { DesktopSync, historySnapshot, nativeSnapshot, type DesktopReadMode, type DesktopSnapshot } from "./desktop-sync.js";
import { desktopAction, DesktopActionError } from "./windows-desktop.js";
import { mkdir, stat } from "node:fs/promises";
import { readdirSync, watchFile, unwatchFile } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { basename, dirname, join } from "node:path";
import type { Duplex } from "node:stream";
import { WebSocket } from "ws";
import type { SharedTurns } from "./shared-turns.js";
import { GatewayHistory } from "./gateway-history.js";
import { GatewayProjects } from "./gateway-projects.js";
import { GatewayTransport } from "./gateway-transport.js";
import { GatewayAppServerTurns } from "./gateway-app-server-turns.js";
import { MobileDispatch, type PendingLogin } from "./mobile-dispatch.js";
import { inspectQuestions, isQuestionError, questionBatch, questionError, QuestionReceipts, type QuestionBatch, type QuestionContext } from './async-questions.js';
import { GatewayTurnSubmissions } from "./gateway-turn-submissions.js";
import type { MailAlert } from "./campus-mail.js";
import {
  type AccountUsage,
  type ApprovalDecision,
  type ApprovalRequest,
  type ClientMessage,
  type CompletionEvent,
  type MessageAttachment,
  type ModelOption,
  type ServerMessage,
  type CodexCompatibility,
  type SkillOption,
  type ThreadSummary,
} from "@codex-mobile/protocol";
import { HOST_VERSION, type ServerConfig } from "./config.js";
import { AppServerBridge } from "./app-server-bridge.js";
import { codexCompatibility } from "./codex-compatibility.js";
import type { CompletionJournal } from "./completion-journal.js";
import { hasPermission, type PairedDevices } from "./paired-devices.js";
import { auditSocketAction, canReceiveMessage, canSendRequest } from "./device-permissions.js";
import {
  DesktopIpcBridge,
  activeConversationTurnId,
  canonicalTurns,
  conversationIsActive,
  isExplicitInactiveSteerError,
  isUncertainDesktopSubmissionError,
} from "./desktop-ipc-bridge.js";
import type { FileTransferManager, StoredUpload } from "./file-transfer.js";
import { GitDiffError, readGitDiff, type GitDiffSnapshot } from "./git-diff.js";
import { PromptQueueStore, type StoredPromptQueueItem } from "./prompt-queue.js";
import { SyncJournal, ThreadIndexStore } from "./sync-state.js";
import { HistoryWire, historyPayload } from "./history-wire.js";
import { isUsageLimitError, USAGE_LIMIT_MESSAGE } from "./usage-limit.js";
import { isAntigravityApproval, isAntigravityThread, type AntigravitySessions } from "./antigravity.js";
import { GatewayRequestError, asRecord, isAbsoluteHostPath, requiredAbsolutePath, requiredString } from './gateway-values.js';
import { accountUsage, flattenSkills, permissionSettings, toModelOption, type SkillsListResult } from './gateway-model-options.js';
import { approvalResult, desktopApprovalKey, isApprovalMethod, normalizeApproval, sameApprovalScope, type RpcEnvelope } from './gateway-approvals.js';
import { MOBILE_PROJECTLESS_SOURCE, MOBILE_THREAD_SOURCE, activeFlags, attachmentTurnId, boundedHistoryLimit, completedAttachmentTurn, desktopAttachmentPaths, isFinishedAttachmentTurn, isLoadedStatus, isMobileHistoryPending, isMobileThreadSource, isThreadContentEvent, mergeTurns, nativeSnapshotStatus, projectDesktopLiveThread, statusType, threadMetadataFromPayload, toThreadSummary, turnKey, turnReferencesAttachment } from './gateway-thread-projection.js';

export { isAbsoluteHostPath } from './gateway-values.js';
export { completedAttachmentTurn, desktopAttachmentPaths, projectDesktopLiveThread } from './gateway-thread-projection.js';
export { accountUsage } from './gateway-model-options.js';

interface ThreadListResult {
  data?: Array<Record<string, unknown>>;
  nextCursor?: string | null;
}

interface MobileThreadStart {
  thread: Record<string, unknown>;
  turn: Record<string, unknown>;
  expiresAt: number;
}

interface ModelListResult {
  data?: Array<Record<string, unknown>>;
}

const EMPTY_THREAD_INDEX_TTL_MS = 5_000;
const THREAD_INDEX_TTL_MS = 60_000;
const RECENT_TURNS_TO_REPLAY = 3;
const MOBILE_THREAD_CONFIG = { thread_unload_delay_secs: 1 };
const THREAD_SOURCE_KINDS = [
  "cli", "vscode", "exec", "appServer", "subAgent", "subAgentReview",
  "subAgentCompact", "subAgentThreadSpawn", "subAgentOther", "unknown",
];

export class MobileGateway {
  mailAlerts?: (routine?: boolean) => MailAlert[];

  publishMail() {
    const event = this.mailEvent();
    for (const socket of this.transport.clients) this.send(socket, event);
  }

  private mailEvent(): ServerMessage {
    return { type: "event", method: "mail/changed", params: { alerts: this.mailAlerts?.() ?? [], newAlerts: this.mailAlerts?.(true) ?? [] } };
  }
  private pendingUsage?: Promise<AccountUsage>;
  private accountSwitching = false;
  private verifyUsageAccount?: () => Promise<boolean>;
  private loginSuperseded = false;

  readAccountUsage(): Promise<AccountUsage> {
    if (this.accountSwitching) return Promise.reject(new GatewayRequestError("account_switching", "正在切换 Codex 账号，稍后会自动读取新额度。"));
    if (this.pendingUsage) return this.pendingUsage;
    const verify = this.verifyUsageAccount;
    const request = Promise.resolve().then(async () => {
      if (verify && !await verify()) {
        throw new GatewayRequestError("account_unverified", "尚未确认新账号，额度暂不可用。请重新打开 Codex 桌面后刷新。");
      }
      if (this.pendingUsage !== request) throw new GatewayRequestError("account_switching", "当前账号已变化，请刷新额度。");
      this.verifyUsageAccount = undefined;
      let raw: unknown;
      try {
        raw = await this.bridge.request("account/rateLimits/read", {});
      } catch (error) {
        if (this.pendingUsage !== request) throw new GatewayRequestError("account_switching", "当前账号已变化，请刷新额度。");
        if (error instanceof Error && /\b(?:token_revoked|token_expired)\b|\b401 Unauthorized\b/i.test(error.message)) {
          throw new GatewayRequestError("usage_login_required", "Codex 登录已失效，请在电脑上的 Codex 重新登录，再刷新额度。");
        }
        throw error;
      }
      if (this.pendingUsage !== request) throw new GatewayRequestError("account_switching", "当前账号已变化，请刷新额度。");
      const usage = accountUsage(raw);
      if (usage.plan) return usage;
      // Some app-server versions only expose the tier on account/read. Never
      // refresh credentials or combine a response from a different login.
      const info = await this.bridge.request("account/read", { refreshToken: false }, 2500).catch(() => undefined);
      if (this.pendingUsage !== request) throw new GatewayRequestError("account_switching", "当前账号已变化，请刷新额度。");
      return accountUsage(raw, asRecord(asRecord(info)?.account)?.planType);
    }).finally(() => { if (this.pendingUsage === request) this.pendingUsage = undefined; });
    this.pendingUsage = request;
    return request;
  }

  async deleteAntigravityThread(threadId: string): Promise<void> {
    await this.antigravitySessionStore().deleteConversation(threadId);
    for (const socket of this.transport.clients) this.socketThreads.get(socket)?.delete(threadId);
    this.updateThreadIndexFromNotification("thread/deleted", { threadId });
    this.broadcast({ type: "event", method: "antigravity/threadDeleted", params: { threadId } });
  }

  async renameThread(threadId: string, title: string) {
    if (this.hostUpdating) throw new Error("电脑配套服务正在更新，请稍后再保存标题。");
    if (this.renamingThreads.has(threadId)) throw new Error("正在保存这段对话的标题，请稍候。");
    this.renamingThreads.add(threadId);
    try {
      if (isAntigravityThread(threadId)) {
        const updated = await this.antigravitySessionStore().renameConversation(threadId, title);
        this.upsertThreadSummary(updated);
        return { threadId, title: updated.name, scope: "companion" as const };
      }

      if (this.config.desktopOnly) {
        await this.requireConnectedWriter(threadId);
        try {
          const result = await this.runDesktopAction({ action: "native-rename", threadId, title });
          if (result.thread_id !== threadId || result.title !== title)
            throw new Error("桌面回读未确认改名，请刷新对话核对结果。");
          this.publishThreadName(threadId, title);
          return { threadId, title, scope: "desktop" as const };
        } catch (error) {
          if (!(error instanceof DesktopActionError) || error.outcomeUnknown || error.code !== "desktop_rename_unavailable") throw error;
        }
      }

      const read = async () => asRecord(asRecord(await this.bridge.request("thread/read", { threadId, includeTurns: false }, 6500))?.thread);
      if ((await read())?.id !== threadId) throw new Error("电脑未确认这段对话，请刷新后重试。");
      await this.bridge.request("thread/name/set", { threadId, name: title }, 6500);
      const after = await read();
      if (after?.id !== threadId || after.name !== title) throw new Error("电脑未确认新标题，请刷新对话核对结果。");
      this.publishThreadName(threadId, title);
      return { threadId, title, scope: "desktop" as const };
    } finally { this.renamingThreads.delete(threadId); }
  }

  private readonly transport: GatewayTransport;
  private readonly historyWire = new HistoryWire();
  private readonly detailClients = new WeakSet<WebSocket>();
  private readonly approvals = new Map<number | string, RpcEnvelope>();
  private readonly desktopApprovalKeys = new Set<number | string>();
  private readonly archivedIds = new Set<string>();
  private archiveScan?: Promise<void>;
  private archiveCheck?: { at: number; state: "ok" | "unavailable" };
  private sharedControl: "available" | "unavailable" | "unknown" = "unknown";
  private sharedProbe?: Promise<void>;
  private sharedReconnect?: "supported" | "legacy";
  private nativeTools?: NonNullable<CodexCompatibility["diagnostics"]>["nativeTools"];
  private launcher?: NonNullable<CodexCompatibility["diagnostics"]>["launcher"];
  private launcherProbe?: () => Promise<NonNullable<CodexCompatibility["diagnostics"]>["launcher"]>;
  private checkedAt?: number;
  private lastManualCheck = 0;
  private archiveRevision = 0;
  private readonly changingArchive = new Set<string>();
  private readonly renamingThreads = new Set<string>();
  private readonly turnDiffs = new Map<string, string>();
  private readonly desktopThreads = new Map<string, Record<string, unknown>>();
  private readonly threadCwds = new Map<string, string>();
  private readonly questionReceipts = new QuestionReceipts();
  private readonly turnSubmissions = new GatewayTurnSubmissions();
  private readonly appServerTurns = new GatewayAppServerTurns();
  private readonly recentMobileStarts = new Map<string, MobileThreadStart>();
  private readonly queueDrains = new Map<string, Promise<void>>();
  private hostUpdating = false;
  private taskRequests = 0;
  private readonly desktopQueuedFollowUps = new Map<string, number>();
  private readonly gitDiffs = new Map<string, GitDiffSnapshot>();
  private readonly syncJournal = new SyncJournal();
  private readonly threadIndex = new ThreadIndexStore();
  private readonly socketThreads = new WeakMap<WebSocket, Set<string>>();
  private readonly nativeDesktopTurns = new Set<string>();
  private readonly desktopSync: DesktopSync;
  private desktopReadMode?: DesktopReadMode;
  private desktopReaderAvailable = false;
  private lastReaderCheck = 0;
  private readonly projectMembershipPath: string;
  private readonly onProjectMembershipChange = () => { void this.membership.refreshProjectMembership(); };
  private readonly mobileProjectlessIds = new Set<string>();
  private readonly pages: GatewayHistory;
  private readonly membership: GatewayProjects;
  private cleaningAttachments = false;
  private readonly nativeDesktopModelOverrides = new Map<string, { model: string; effort: string | null }>();
  private readonly mobileThreads = new Set<string>();
  private readonly detachedTurns = new Map<string, string>();
  private readonly sharedTurnIds = new Map<string, string>();
  // threadSource records who created a conversation, not who may write it now.
  private readonly handoffDirectory: string;
  private readonly desktopHandoffs = new Set<string>();
  private ownershipUnavailable = false;
  private readonly mobileDispatch = new MobileDispatch(() => {
    this.drainMobileQueues();
    this.publishCodexCompatibility();
  }, () => this.accountSwitching);
  private readonly subscribedMobileThreads = new Set<string>();
  private readonly releaseRetries = new Map<string, NodeJS.Timeout>();
  private readonly compactingMobileThreads = new Set<string>();
  private readonly desktopThreadIds = new Set<string>();
  private readonly mobileOperations = new Map<string, Promise<unknown>>();
  private readonly mobileModelOverrides = new Map<string, { model: string; effort: string | null }>();
  private threadIndexLoad: Promise<void> | null = null;
  private threadIndexLoadedAt = 0;
  private readonly completionSubscribers = new WeakSet<WebSocket>();
  private codexReadCheck: "checking" | "passed" | "failed" | undefined;
  private codexReadCheckEpoch = 0;

  constructor(
    private readonly bridge: AppServerBridge,
    private readonly config: ServerConfig,
    private readonly desktopIpc?: DesktopIpcBridge,
    private readonly files?: FileTransferManager,
    private readonly promptQueue?: PromptQueueStore,
    private readonly runDesktopAction = desktopAction,
    private readonly antigravity?: AntigravitySessions,
    private readonly completions?: CompletionJournal,
    private cliVersion?: string,
    private readonly devices?: PairedDevices,
    private readonly shared?: SharedTurns,
  ) {
    this.projectMembershipPath = join(config.codexHome, ".codex-global-state.json");
    this.handoffDirectory = join(dirname(config.promptQueueFile), "desktop-handoffs");
    if (config.desktopOnly) {
      try {
        for (const key of readdirSync(this.handoffDirectory)) this.desktopHandoffs.add(key);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.ownershipUnavailable = true;
      }
    }
    this.pages = new GatewayHistory(bridge, (socket, message) => this.send(socket, message));
    this.membership = new GatewayProjects(this.projectMembershipPath, !!config.desktopOnly, this.threadIndex,
      this.mobileThreads, this.mobileProjectlessIds, message => this.broadcast(message));
    this.transport = new GatewayTransport(config, devices);
    this.desktopSync = new DesktopSync({
      home: config.codexHome,
      selected: () => {
        const selected = new Set<string>();
        for (const socket of this.transport.clients) {
          if (socket.readyState !== WebSocket.OPEN) continue;
          const id = [...(this.socketThreads.get(socket) ?? [])].at(-1);
          if (id) selected.add(id);
        }
        return selected;
      },
      eligible: id => !this.accountSwitching && !this.archivedIds.has(id) && !this.nativeDesktopTurns.has(id)
        && !this.desktopIpc?.hasOwner(id) && !this.subscribedMobileThreads.has(id) && !isAntigravityThread(id),
      submitting: id => this.nativeDesktopTurns.has(id),
      read: id => this.readDesktopSnapshot(id),
      history: async (id, activeId) => {
        if (!bridge.ready) return;
        const meta = await bridge.request("thread/read", { threadId: id, includeTurns: false }, 3500);
        if (asRecord(asRecord(meta)?.thread)?.id !== id) return;
        const page = await bridge.request("thread/turns/list", {
          threadId: id, limit: activeId ? 3 : 1, sortDirection: "desc", itemsView: "full",
        }, 4500);
        return historySnapshot(id, meta, page, activeId);
      },
      publish: (id, data, complete, valid) => this.publishDesktopRead(id, data, complete, valid),
      mode: mode => {
        if (this.desktopReadMode === mode) return;
        if (mode) this.desktopReaderAvailable = mode === "native";
        this.desktopReadMode = mode;
        this.publishCodexCompatibility();
      },
    });
    if (config.desktopOnly) {
      watchFile(this.projectMembershipPath, { persistent: false, interval: 500 }, this.onProjectMembershipChange);
    }
    bridge.on("ready", () => {
      this.threadIndexLoadedAt = 0;
      this.broadcast({ type: "status", codexReady: true });
      this.publishCodexCompatibility();
    });
    bridge.on("offline", (error: Error) => {
      this.codexReadCheckEpoch++;
      this.codexReadCheck = undefined;
      this.nativeTools = this.launcher = this.checkedAt = undefined;
      this.desktopReaderAvailable = false;
      for (const [requestId, approval] of this.approvals) {
        if (approval.params?._desktopOrigin === true) continue;
        this.approvals.delete(requestId);
        this.broadcast({
          type: "approval.resolved",
          approvalRequestId: requestId,
        });
      }
      this.turnDiffs.clear();
      this.appServerTurns.resetRuntime();
      this.subscribedMobileThreads.clear();
      this.clearReleaseTimers();
      this.broadcast({
        type: "status",
        codexReady: false,
        detail: error.message,
      });
      this.publishCodexCompatibility();
    });
    bridge.on(
      "notification",
      (message: { method: string; params?: unknown }) => {
        const params = asRecord(message.params);
        // Register the original Codex payload before wire previews, journal replay or phone delivery.
        if (message.method === "item/completed" && typeof params?.threadId === "string")
          this.files?.assistantImages?.rememberItem(params.threadId, params.item);
        if (message.method === "thread/closed" && typeof params?.threadId === "string") {
          this.subscribedMobileThreads.delete(params.threadId);
          this.clearReleaseTimers(params.threadId);
        }
        if (
          message.method === "thread/status/changed" &&
          typeof params?.threadId === "string"
        ) {
          this.appServerTurns.observeStatus(params.threadId, params.status);
          if (statusType(params.status) === "idle" && this.compactingMobileThreads.delete(params.threadId))
            this.scheduleMobileThreadRelease(params.threadId);
        }
        if (message.method === "turn/started" && typeof params?.threadId === "string") {
          this.appServerTurns.started(params.threadId, params.turn);
        }
        if (
          message.method === "turn/diff/updated" &&
          typeof params?.threadId === "string" &&
          typeof params.turnId === "string" &&
          typeof params.diff === "string"
        ) {
          this.turnDiffs.set(
            turnKey(params.threadId, params.turnId),
            params.diff,
          );
          for (const pending of this.approvals.values()) {
            const approvalParams = pending.params ?? {};
            const matchesTurn =
              approvalParams.threadId === params.threadId &&
              approvalParams.turnId === params.turnId;
            const isFileApproval =
              pending.method === "item/fileChange/requestApproval" ||
              pending.method === "applyPatchApproval";
            if (matchesTurn && isFileApproval) {
              this.broadcast({
                type: "approval",
                approval: normalizeApproval(pending, params.diff),
              });
            }
          }
        }
        if (
          message.method === "turn/completed" &&
          typeof params?.threadId === "string"
        ) {
          const turn = asRecord(params.turn);
          this.files?.assistantImages?.rememberTurns(params.threadId, [turn]);
          if (turn && typeof turn.id === "string" && isUsageLimitError(turn.error) && this.appServerTurns.markQuotaFailure(params.threadId, turn.id)) {
            turn.quotaLimited = true;
          }
          if (turn?.id && this.appServerTurns.quotaFailureId(params.threadId) === turn.id) turn.quotaLimited = true;
          this.clearAppServerApprovals(params.threadId);
          if (typeof turn?.id === "string") this.turnDiffs.delete(turnKey(params.threadId, turn.id));
          this.appServerTurns.completed(params.threadId, turn);
          this.compactingMobileThreads.delete(params.threadId);
          const completedStatus = String(turn?.status ?? params.status ?? "").toLowerCase();
          void this.recordCompletion(params.threadId, turn);
          if (this.appServerTurns.hasQuotaFailure(params.threadId)) {
            void this.pausePromptQueue(params.threadId, USAGE_LIMIT_MESSAGE);
          } else if (completedStatus.includes("interrupt")) {
            void this.pausePromptQueue(params.threadId, "队列已暂停，可手动恢复。");
          } else {
            this.scheduleQueueDrain(params.threadId);
          }
          this.scheduleMobileThreadRelease(params.threadId);
          void this.refreshThreadDiff(params.threadId, true);
        }
        if (message.method === "error" && params?.willRetry === false && typeof params.threadId === "string" &&
            typeof params.turnId === "string" && isUsageLimitError(params.error) && this.appServerTurns.markQuotaFailure(params.threadId, params.turnId)) {
          params.quotaLimited = true;
          void this.recordCompletion(params.threadId, { id: params.turnId, quotaLimited: true });
          this.appServerTurns.completed(params.threadId, { id: params.turnId });
          this.compactingMobileThreads.delete(params.threadId);
          this.upsertThreadStatus(params.threadId, { type: "quotaLimited" });
          this.clearAppServerApprovals(params.threadId, { turnId: params.turnId });
          void this.pausePromptQueue(params.threadId, USAGE_LIMIT_MESSAGE);
          this.scheduleMobileThreadRelease(params.threadId);
        }
        if (
          (message.method === "item/completed" ||
            message.method === "item/commandExecution/completed" ||
            message.method === "item/fileChange/completed") &&
          typeof params?.threadId === "string"
        ) {
          const item = asRecord(params.item);
          const itemId =
            typeof params.itemId === "string"
              ? params.itemId
              : typeof item?.id === "string"
                ? item.id
                : undefined;
          const turnId = typeof params.turnId === "string" ? params.turnId : undefined;
          this.clearAppServerApprovals(params.threadId, { turnId, itemId });
        }
        if (
          message.method === "serverRequest/resolved" &&
          (typeof params?.requestId === "string" ||
            typeof params?.requestId === "number")
        ) {
          if (this.approvals.delete(params.requestId))
            this.broadcast({
              type: "approval.resolved",
              approvalRequestId: params.requestId,
            });
        }
        if (message.method === "thread/started" && params?.thread && this.config.desktopOnly) {
          void this.publishStartedThread(params);
          return;
        }
        this.updateThreadIndexFromNotification(message.method, params);
        const eventParams = message.method === "thread/status/changed" && typeof params?.threadId === "string"
          ? { ...params, status: this.mergedThreadStatus(params.threadId, params.status) }
          : message.method === "turn/started" && typeof params?.threadId === "string" && this.mobileThreads.has(params.threadId)
            ? { ...params, mobileRuntimeActive: true }
            : message.params ?? null;
        const eventMessage: ServerMessage = {
          type: "event",
          method: message.method,
          params: eventParams,
        };
        const contentThreadId = typeof params?.threadId === "string" ? params.threadId : undefined;
        if (contentThreadId && isThreadContentEvent(message.method)) this.broadcastThread(contentThreadId, eventMessage);
        else this.broadcast(eventMessage);
      },
    );
    bridge.on("serverRequest", (message: RpcEnvelope) =>
      this.onServerRequest(message),
    );
    desktopIpc?.on("snapshot", (thread: Record<string, unknown>) => {
      const id = typeof thread.id === "string" ? thread.id : null;
      if (!id || this.archivedIds.has(id)) return;
      const wasDesktopActive = conversationIsActive(this.desktopThreads.get(id)) || this.desktopSync.active(id);
      this.desktopSync.forget(id);
      this.desktopThreads.set(id, thread);
      if (!conversationIsActive(thread)) {
        const latestTurn = asRecord(canonicalTurns(thread).at(-1));
        if (wasDesktopActive) void this.recordCompletion(id, latestTurn, toThreadSummary(thread));
        const latestStatus = String(latestTurn?.status ?? "").toLowerCase();
        if (wasDesktopActive && latestStatus.includes("interrupt")) {
          void this.pausePromptQueue(id, "队列因当前 turn 被中断而暂停；确认后可恢复。");
        } else if (!this.isThreadActive(id)) {
          this.scheduleQueueDrain(id);
        }
        if (wasDesktopActive && !this.isThreadActive(id)) void this.refreshThreadDiff(id, true);
      }
      if (typeof thread.cwd === "string" && isAbsoluteHostPath(thread.cwd)) this.threadCwds.set(id, thread.cwd);
      this.upsertThreadSummary({ ...toThreadSummary(thread), status: this.mergedThreadStatus(id, thread.threadRuntimeStatus ?? thread.status) });
      this.syncDesktopApprovals(id, thread);
      const liveThread = projectDesktopLiveThread(this.projectThreadRuntimeStatus(thread));
      void Promise.all([
        this.trustDesktopAttachments(id, liveThread),
        this.membership.known ? undefined : this.membership.refreshProjectMembership(),
      ]).then(() => {
        if (this.desktopThreads.get(id) !== thread) return;
        this.broadcastThread(id, {
          type: "event",
          method: "desktop/threadSnapshot",
          params: { thread: this.membership.withDesktopSnapshotMembership(this.projectOwnership(liveThread)) },
        });
      });
    });
    desktopIpc?.on("queuedFollowUps", (event: { conversationId?: unknown; messages?: unknown }) => {
      if (typeof event.conversationId !== "string" || !Array.isArray(event.messages)) return;
      this.desktopQueuedFollowUps.set(event.conversationId, event.messages.length);
      if (event.messages.length === 0) this.scheduleQueueDrain(event.conversationId);
    });
    desktopIpc?.on("ready", () => {
      this.publishCodexCompatibility();
      if (this.config.desktopOnly) this.broadcast({ type: "status", codexReady: this.bridge.ready, desktopIpcReady: true });
      for (const socket of this.transport.clients)
        for (const threadId of this.socketThreads.get(socket) ?? [])
          void this.restoreDesktopSubscription(socket, threadId);
    });
    desktopIpc?.on("unavailable", () => {
      this.publishCodexCompatibility();
    });
    desktopIpc?.on("offline", () => {
      this.clearDesktopState();
      this.publishCodexCompatibility();
      if (this.config.desktopOnly) this.broadcast({ type: "status", codexReady: this.bridge.ready, desktopIpcReady: false });
    });
    desktopIpc?.on("reset", () => this.clearDesktopState());
    desktopIpc?.on("compatibility", () => {
      this.publishCodexCompatibility();
      if (this.config.desktopOnly) this.broadcast({ type: "status", codexReady: this.bridge.ready, desktopIpcReady: desktopIpc.ready });
    });
    desktopIpc?.on("ownerLost", (threadId: string) => {
      this.desktopSync.lostOwner(threadId, activeConversationTurnId(this.desktopThreads.get(threadId)));
      this.desktopThreads.delete(threadId);
      this.desktopQueuedFollowUps.delete(threadId);
      this.clearDesktopApprovalsForThread(threadId);
      const change = this.threadIndex.remove(threadId);
      if (change)
        this.broadcast({
          type: "threads.delta",
          baseVersion: change.version - 1,
          version: change.version,
          upserts: [],
          removedIds: [threadId],
        });
      void this.refreshThreadIndexBroadcast().catch((error) =>
        console.warn("[desktop-ipc] failed to refresh after owner loss", error),
      );
    });
    desktopIpc?.on("threadArchived", (params: Record<string, unknown>) => {
      const threadId = typeof params.conversationId === "string"
        ? params.conversationId
        : typeof params.threadId === "string"
          ? params.threadId
          : null;
      if (!threadId) return;
      this.markArchived(threadId);
    });
    desktopIpc?.on("threadUnarchived", (params: Record<string, unknown>) => {
      const id = params.conversationId ?? params.threadId;
      if (typeof id === "string") this.markUnarchived(id);
      void this.refreshThreadIndexBroadcast().catch((error) =>
        console.warn("[desktop-ipc] failed to refresh unarchived thread", error),
      );
    });
    desktopIpc?.on("diagnostic", (error: unknown) =>
      console.warn("[desktop-ipc]", error),
    );
    if (config.desktopOnly) this.desktopSync.start();
  }

  private async restoreDesktopSubscription(
    socket: WebSocket,
    threadId: string,
  ): Promise<void> {
    if (isAntigravityThread(threadId)) return;
    if (!this.desktopIpc?.ready) return;
    try {
      const thread = await this.desktopIpc.openConversation(
        threadId,
        "local",
        2_500,
        false,
      );
      if (!thread || this.archivedIds.has(threadId) || !this.desktopIpc.hasOwner(threadId)) return;
      this.desktopThreads.set(threadId, thread);
      const liveThread = projectDesktopLiveThread(
        this.projectThreadRuntimeStatus(thread),
      );
      // A restored subscription can arrive before the first threads.sync.
      await Promise.all([this.trustDesktopAttachments(threadId, liveThread), this.membership.refreshProjectMembership()]);
      if (this.socketThreads.get(socket)?.has(threadId))
        this.send(socket, {
          type: "event",
          method: "desktop/threadSnapshot",
          params: { thread: this.membership.withDesktopSnapshotMembership(this.projectOwnership(liveThread)) },
        });
    } catch (error) {
      console.warn(`[desktop-ipc] failed to restore ${threadId}`, error);
    }
  }

  private clearDesktopApprovalsForThread(threadId: string): void {
    const prefix = `desktop:${threadId}:`;
    for (const wireId of [...this.desktopApprovalKeys]) {
      if (!String(wireId).startsWith(prefix)) continue;
      this.desktopApprovalKeys.delete(wireId);
      if (this.approvals.delete(wireId))
        this.broadcast({
          type: "approval.resolved",
          approvalRequestId: wireId,
        });
    }
  }

  private clearDesktopState(): void {
    for (const [threadId, thread] of this.desktopThreads) {
      this.desktopSync.lostOwner(threadId, activeConversationTurnId(thread));
      this.threadIndex.remove(threadId);
    }
    this.desktopThreads.clear();
    this.desktopQueuedFollowUps.clear();
    for (const wireId of [...this.desktopApprovalKeys]) {
      this.desktopApprovalKeys.delete(wireId);
      if (this.approvals.delete(wireId))
        this.broadcast({
          type: "approval.resolved",
          approvalRequestId: wireId,
        });
    }
    void this.refreshThreadIndexBroadcast().catch((error) =>
      console.warn("[desktop-ipc] failed to refresh after reset", error),
    );
  }

  private async refreshThreadIndexBroadcast(): Promise<void> {
    this.threadIndexLoadedAt = 0;
    await this.ensureThreadIndex();
    this.broadcast({
      type: "threads.snapshot",
      desktopProjectMap: this.membership.catalog,
      version: this.threadIndex.currentVersion,
      threads: this.membership.withMembership(this.threadIndex.snapshot()),
    });
  }

  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    this.transport.handleUpgrade(request, socket, head, ws => this.onConnection(ws));
  }

  disconnectDevice(id: string, revoked: boolean): void { this.transport.disconnectDevice(id, revoked); }

  close(): void {
    this.mobileDispatch.replace();
    this.codexReadCheckEpoch++;
    this.subscribedMobileThreads.clear();
    this.clearReleaseTimers();
    this.antigravity?.close();
    if (this.config.desktopOnly) unwatchFile(this.projectMembershipPath, this.onProjectMembershipChange);
    this.desktopSync.close();
    this.sharedProbe = undefined;
    this.shared?.close();
    this.nativeDesktopTurns.clear();
    this.transport.close();
    this.historyWire.clear();
    this.files?.assistantImages?.clear();
  }

  private onConnection(socket: WebSocket): void {
    const actor = this.transport.actor(socket)!;
    this.socketThreads.set(socket, new Set());
    void this.checkStandbyReader();
    if (actor.kind === "owner") void this.checkSharedControl();
    socket.on("error", () => undefined);
    socket.on("message", (data, isBinary) => {
      if (isBinary || Buffer.byteLength(data.toString()) > 1_000_000) {
        this.send(socket, {
          type: "error",
          code: "invalid_message",
          message: "Only JSON messages up to 1 MB are accepted.",
        });
        return;
      }
      void this.handleClientMessage(socket, data.toString("utf8"));
    });
    socket.on(
      "pong",
      () => ((socket as WebSocket & { isAlive?: boolean }).isAlive = true),
    );
    (socket as WebSocket & { isAlive?: boolean }).isAlive = true;

    this.send(socket, {
      type: "welcome",
      emqxTraffic: emqxTraffic(),
      desktopOnly: this.config.desktopOnly,
      desktopIpcReady: this.config.desktopOnly ? this.desktopIpc?.ready === true : undefined,
      projectCreation: this.config.desktopOnly && hasPermission(actor, "chat"),
      mobileManagedThreads: this.config.desktopOnly,
      threadHandoff: this.config.desktopOnly,
      archiveManagement: true,
      attachmentCleanup: Boolean(this.files) && hasPermission(actor, "files"),
      antigravityAvailable: this.antigravity?.available,
      antigravityAttachments: this.antigravity?.available && Boolean(this.files) && hasPermission(actor, "files"),
      version: HOST_VERSION,
      serverId: this.config.serverId,
      codexReady: this.bridge.ready,
      codexAccountSwitching: actor.kind === "owner" ? this.accountSwitching : undefined,
      codexCompatibility: this.codexCompatibilityStatus(actor.kind === "owner"),
      completionReplay: Boolean(this.completions),
      syncVersion: this.syncJournal.version,
      latestCursor: this.syncJournal.latestCursor,
      threadIndexVersion: this.threadIndex.currentVersion,
      deviceAccess: actor.kind === "device" ? { label: actor.label, permissions: actor.permissions } : undefined,
    });
    const pendingApprovals: ApprovalRequest[] = this.antigravity?.approvals() ?? [];
    for (const approval of pendingApprovals) this.send(socket, { type: "approval", approval });
    for (const approval of this.approvals.values()) {
      const params = approval.params ?? {};
      const diff =
        typeof params.threadId === "string" && typeof params.turnId === "string"
          ? this.turnDiffs.get(turnKey(params.threadId, params.turnId))
          : undefined;
      const normalized = normalizeApproval(approval, diff);
      pendingApprovals.push(normalized);
      this.send(socket, {
        type: "approval",
        approval: normalized,
      });
    }
    // This is the authoritative reconciliation boundary for reconnects. Individual
    // approval messages stay for backwards compatibility; the snapshot lets new
    // clients remove approvals whose resolved event was missed while offline.
    this.send(socket, { type: "approvals.snapshot", approvals: hasPermission(actor, "approvals") ? pendingApprovals : [] });
    if (this.mailAlerts) this.send(socket, this.mailEvent());
    // Large task indexes and histories are client-requested after welcome so a
    // reconnect can resume from its persisted cursor without a duplicate dump.
  }

  startHeartbeat(): NodeJS.Timeout {
    const timer = setInterval(() => {
      if (this.transport.clients.size) void this.reconcileDesktopArchives();
      if (this.launcherProbe && this.checkedAt && Date.now() - this.checkedAt >= 15 * 60_000
          && [...this.transport.clients].some(socket => this.transport.actor(socket)?.kind === "owner"))
        void this.recheckCompatibility();
      if (this.transport.clients.size && this.config.desktopOnly && !this.desktopIpc?.ready) {
        void this.checkStandbyReader();
        if ([...this.transport.clients].some(socket => this.transport.actor(socket)?.kind === "owner")) void this.checkSharedControl();
        void this.refreshRecentDesktopThreads().catch(() => { /* Retry on the next heartbeat. */ });
      }
      for (const socket of this.transport.clients) {
        const tracked = socket as WebSocket & { isAlive?: boolean };
        if (tracked.isAlive === false) {
          socket.terminate();
          continue;
        }
        tracked.isAlive = false;
        socket.ping();
      }
    }, 30_000);
    timer.unref();
    return timer;
  }

  private async handleClientMessage(
    socket: WebSocket,
    raw: string,
  ): Promise<void> {
    let message: ClientMessage;
    try {
      message = JSON.parse(raw) as ClientMessage;
      if (!message || typeof message.type !== "string") throw new Error("Missing message type");
    } catch {
      this.send(socket, {
        type: "error",
        code: "invalid_json",
        message: "Message must be valid JSON.",
      });
      return;
    }

    const actor = this.transport.actor(socket);
    if (!actor) return;
    if (!canSendRequest(actor, message)) {
      this.send(socket, { type: "error", requestId: "requestId" in message ? message.requestId : undefined,
        code: "forbidden", message: "这台设备没有执行此操作的权限。" });
      return;
    }
    const startsWork = ["thread.start", "thread.handoff", "thread.compact", "thread.settings", "turn.start",
      "prompt.queue.resume", "prompt.queue.promote", "archive.set"].includes(message.type);
    if (startsWork) this.taskRequests++;
    try {
      const action = auditSocketAction(message);
      if (actor.kind === "device" && action) await this.devices?.record(actor, action);
      const steeringExistingTurn = this.accountSwitching && message.type === "turn.start"
        && message.deliveryMode === "steer" && message.expectedTurnId
        && this.mobileThreads.has(message.threadId) && this.appServerTurns.currentId(message.threadId) === message.expectedTurnId;
      if (startsWork && this.hostUpdating && !steeringExistingTurn)
        throw new GatewayRequestError("host_updating", "电脑正在更新服务或切换账号，请稍后再发送。");
      // A request from a stale phone may omit sharedControl entirely. Validate
      // the destination before touching uploads, preferences or either queue.
      if (this.shared && this.config.desktopOnly && ((startsWork && message.type !== "thread.start" && "threadId" in message)
        || (message.type === "turn.interrupt" && message.sharedControl !== true))) {
        await this.requireConnectedWriter(requiredString(message.threadId, "threadId"));
      }
      if ((message.type === "sync.resume" || message.type === "thread.open" || message.type === "thread.history")
          && message.historyDetails === true) this.detailClients.add(socket);
      switch (message.type) {
        case "ping":
          this.send(socket, { type: "pong", id: message.id, emqxTraffic: emqxTraffic() });
          break;
        case "completion.resume": {
          if (!this.completions) break;
          this.completionSubscribers.add(socket);
          this.send(socket, { type: "completion.events", ...this.completions.replay(message.generation, message.after), replay: true });
          break;
        }
        case "sync.resume": {
          const afterCursor = typeof message.cursor === "number" ? message.cursor : undefined;
          const threadIds = Array.isArray(message.threadIds)
            ? message.threadIds.filter((value): value is string => typeof value === "string").slice(0, 20)
            : [];
          const subscriptions = this.socketThreads.get(socket);
          for (const threadId of threadIds) subscriptions?.add(threadId);
          const replay = this.syncJournal.replay(message.syncVersion, afterCursor, threadIds);
          if (replay.reset) {
            this.send(socket, {
              type: "sync.reset",
              requestId: message.requestId,
              syncVersion: this.syncJournal.version,
              latestCursor: replay.latestCursor,
              reason: "服务器同步版本已变化或断线期间事件超出保留窗口。",
            });
          } else {
            this.send(socket, {
              type: "sync.replay",
              requestId: message.requestId,
              syncVersion: this.syncJournal.version,
              fromCursor: afterCursor ?? 0,
              toCursor: replay.latestCursor,
              events: replay.events.filter(event => canReceiveMessage(actor, event))
                .map(event => this.detailClients.has(socket) ? this.projectEvent(event) : event),
            });
          }
          for (const threadId of threadIds)
            void this.restoreDesktopSubscription(socket, threadId);
          break;
        }
        case "threads.sync":
          await this.syncThreads(socket, message.requestId, message.knownVersion);
          break;
        case "threads.list":
          await this.listThreads(socket, message.requestId, message.limit);
          break;
        case "usage.read": {
          const usage = await this.readAccountUsage();
          this.send(socket, { type: "usage.result", requestId: message.requestId, usage });
          break;
        }
        case "models.list": {
          this.send(socket, {
            type: "models",
            requestId: message.requestId,
            models: await this.listModels(),
          });
          break;
        }
        case "skills.list": {
          const cwd =
            typeof message.cwd === "string" && message.cwd.trim()
              ? requiredAbsolutePath(message.cwd, "cwd")
              : undefined;
          const result = (await this.bridge.request(
            "skills/list",
            cwd ? { cwds: [cwd] } : {},
          )) as SkillsListResult;
          this.send(socket, {
            type: "skills",
            requestId: message.requestId,
            skills: flattenSkills(result),
          });
          break;
        }
        case "archive.list": {
          const page = await this.bridge.request("thread/list", { archived: true, limit: 50,
            cursor: message.cursor ?? null, sourceKinds: THREAD_SOURCE_KINDS, sortKey: "updated_at", sortDirection: "desc" }) as ThreadListResult;
          const threads = (page.data ?? []).map(row => this.projectSummary(toThreadSummary(row)));
          this.send(socket, { type: "archive.result", requestId: message.requestId, threads: this.membership.withMembership(threads), nextCursor: page.nextCursor ?? null });
          break;
        }
        case "archive.set": {
          const id = requiredString(message.threadId, "threadId");
          if (isAntigravityThread(id)) throw new Error("这段 Antigravity 对话暂不支持归档。");
          if (typeof message.archived !== "boolean") throw new Error("无效的归档操作。");
          if (this.changingArchive.has(id)) throw new Error("电脑正在处理这段对话的归档操作。");
          this.changingArchive.add(id);
          try {
            await this.withMobileThread(id, async () => {
              const result = await this.setArchiveState(id, message.archived);
              if (message.archived) this.markArchived(id);
              else {
                this.markUnarchived(id);
                const thread = asRecord(asRecord(result)?.thread);
                if (thread) this.upsertThreadSummary(toThreadSummary(thread));
              }
            });
            this.threadIndexLoadedAt = 0;
            this.desktopIpc?.announceArchiveState(id, message.archived);
            this.send(socket, { type: "archive.result", requestId: message.requestId, threadId: id, archived: message.archived });
          } finally {
            this.changingArchive.delete(id);
          }
          break;
        }
        case "thread.open": {
          const threadId = requiredString(message.threadId, "threadId");
          this.socketThreads.get(socket)?.delete(threadId);
          this.socketThreads.get(socket)?.add(threadId);
          if (isAntigravityThread(threadId)) {
            this.openAntigravityThread(socket, threadId, message.requestId, message.historyLimit);
            break;
          }
          try {
            await this.desktopSync.duringOpen(threadId, () =>
              this.openThreadPage(socket, threadId, message.requestId, message.historyLimit, message.knownTurnIds));
          } catch (error) {
            if (!isMobileHistoryPending(error) || !this.sendMobileThreadStart(socket, threadId, message.requestId)) throw error;
          }
          break;
        }
        case "thread.close": {
          const threadId = requiredString(message.threadId, "threadId");
          this.socketThreads.get(socket)?.delete(threadId);
          break;
        }
        case "thread.item": {
          const threadId = requiredString(message.threadId, "threadId");
          const key = requiredString(message.key, "key");
          const requestId = requiredString(message.requestId, "requestId");
          if (!this.socketThreads.get(socket)?.has(threadId) || this.archivedIds.has(threadId) || this.accountSwitching)
            throw new GatewayRequestError("item_unavailable", "请先重新打开这段对话。");
          const part = this.historyWire.chunk(threadId, key, message.offset);
          this.send(socket, { type: "thread.item", threadId, requestId, key, offset: message.offset, ...part });
          break;
        }
        case "thread.history": {
          const threadId = requiredString(message.threadId, "threadId");
          this.socketThreads.get(socket)?.add(threadId);
          if (isAntigravityThread(threadId)) {
            const page = this.antigravitySessionStore().page(threadId, boundedHistoryLimit(message.limit), message.cursor);
            this.send(socket, { type: "thread.history", threadId, requestId: message.requestId, ...page });
            break;
          }
          await this.sendThreadHistoryPage(
            socket,
            threadId,
            message.requestId,
            message.cursor,
            message.limit,
            message.knownTurnIds,
          );
          break;
        }
        case "projects.list": {
          if (!this.config.desktopOnly) throw new Error("当前连接不支持桌面项目目录。");
          const source = await this.desktopProjectSource();
          const result = await this.runDesktopAction({ action: "projects", threadId: source.id });
          this.send(socket, { type: "projects", requestId: message.requestId, projects: result.projects ?? [] });
          break;
        }
        case "thread.start": {
          if (message.assistant === "antigravity") {
            const store = this.antigravitySessionStore();
            if (!store.available) throw new Error("电脑未安装 Antigravity CLI（agy）。");
            const text = requiredString(message.prompt, "首条消息");
            if (text.length > 20_000) throw new Error("首条消息过长。");
            if (message.destination === "newProject") throw new Error("请选择已有项目或使用无项目对话。");
            const { cwd } = await this.mobileWorkspace(message);
            await this.withAntigravityUploads(message.attachments, async files => {
              const created = await store.create(cwd, message.destination === "projectless", text, this.antigravityCallbacks, files, message.model);
              this.socketThreads.get(socket)?.add(created.id);
              this.openAntigravityThread(socket, created.id, message.requestId);
              this.publishAntigravityTurn(created.id, created.turn);
              await this.retainAntigravityUploads(files, created.id, created.turn.id);
            });
            break;
          }
          if (message.assistant !== undefined && message.assistant !== "codex") throw new Error("未知的 AI 助手。");
          if (message.attachments?.length)
            throw new GatewayRequestError("creation_attachments_unsupported", "Codex 首条消息暂不支持附件。请先新建对话，再发送附件。");
          if (this.config.desktopOnly) {
            const prompt = requiredString(message.prompt, "首条任务");
            if (message.destination !== undefined && !["projectless", "newProject"].includes(message.destination)) throw new Error("未知的对话位置。");
            const cwd = message.destination ? undefined : requiredAbsolutePath(message.cwd, "cwd");
            // An unavailable desktop never grants permission to start a second writer.
            if (message.mobileManaged === true && (message.preferDesktop === false || message.preferDesktop === undefined)) {
              await this.startMobileThread(socket, message);
              break;
            }
            const source = message.preferDesktop ? await this.probeDesktopCreation(message, cwd) : await this.desktopProjectSource(cwd);
            if (!source) throw new GatewayRequestError("desktop_create_unavailable",
              "暂时无法通过 Codex 桌面新建对话。请检查电脑连接，或明确选择手机托管。");
            const created = await this.runDesktopAction({ action: "create", threadId: source.id, cwd, prompt, destination: message.destination, projectName: message.projectName });
            if (!created.thread_id) throw new Error("桌面未返回新对话编号，请刷新列表核对。");
            this.threadIndexLoadedAt = 0;
            if (message.destination === "projectless") {
              await this.membership.refreshProjectMembership();
              this.membership.markProjectless(created.thread_id);
            }
            try {
              await this.openThreadPage(socket, created.thread_id, message.requestId);
            } catch {
              throw new GatewayRequestError("created_not_loaded", "桌面已创建对话，暂时无法读取。请刷新列表打开原对话，不要重复提交。");
            }
            break;
          }
          const cwd = requiredAbsolutePath(message.cwd, "cwd");
          this.mobileDispatch.requireReady();
          const result = await this.bridge.request("thread/start", {
            cwd,
            ...(message.model ? { model: message.model } : {}),
            ...(message.modelProvider
              ? { modelProvider: message.modelProvider }
              : {}),
            approvalPolicy: "on-request",
            sandbox: "workspace-write",
            threadSource: "codex-mobile-remote",
          });
          const startedThread = asRecord(asRecord(result)?.thread);
          const startedId =
            typeof startedThread?.id === "string" ? startedThread.id : null;
          if (startedId) this.threadCwds.set(startedId, cwd);
          this.send(socket, {
            type: "thread",
            requestId: message.requestId,
            thread: result,
          });
          break;
        }
        case "thread.handoff": {
          const threadId = requiredString(message.threadId, "threadId");
          if (isAntigravityThread(threadId) || !await this.isMobileThread(threadId))
            throw new Error("只有手机托管的 Codex 对话需要移交。");
          const opened = await this.withMobileThread(threadId, async () => {
            if (this.mobileThreadBusy(threadId) || this.promptQueue?.list(threadId).some(item =>
              ["queued", "sending", "paused", "uncertain"].includes(item.status)))
              throw new GatewayRequestError("thread_busy", "请先处理审批并等任务和队列结束，再转到电脑。");
            await this.releaseMobileThread(threadId);
            await this.waitForMobileUnload(threadId);
            await this.recordDesktopHandoff(threadId);
            return this.runDesktopAction({ action: "open", threadId }).then(() => true, () => false);
          });
          this.send(socket, { type: "thread.handoff.done", requestId: message.requestId, threadId, opened });
          break;
        }
        case "thread.compact": {
          const threadId = requiredString(message.threadId, "threadId");
          if (isAntigravityThread(threadId)) throw new Error("请在电脑端管理 Antigravity 的上下文。");
          if (await this.isMobileThread(threadId)) {
            await this.withMobileThread(threadId, async () => {
              this.mobileDispatch.requireReady();
              await this.loadMobileThread(threadId);
              try {
                this.mobileDispatch.requireReady();
                this.compactingMobileThreads.add(threadId);
                await this.bridge.request("thread/compact/start", { threadId });
              } catch (error) {
                this.compactingMobileThreads.delete(threadId);
                this.scheduleMobileThreadRelease(threadId);
                throw error;
              }
            });
            this.send(socket, { type: "thread.compaction.accepted", requestId: message.requestId, threadId });
            break;
          }
          await this.ensureDesktopOwner(threadId);
          if (this.desktopIpc?.hasOwner(threadId))
            await this.desktopIpc.compactThread(threadId);
          else if (this.config.desktopOnly) throw new Error("桌面对话已断开。");
          else await this.bridge.request("thread/compact/start", { threadId });
          this.send(socket, {
            type: "thread.compaction.accepted",
            requestId: message.requestId,
            threadId,
          });
          break;
        }
        case "thread.settings": {
          const threadId = requiredString(message.threadId, "threadId");
          if (isAntigravityThread(threadId)) {
            if (typeof message.model !== "string" || message.effort || message.permissionMode || message.summary || message.collaborationMode)
              throw new Error("此处可修改 Antigravity 对话的模型。");
            const store = this.antigravitySessionStore();
            const settings = await store.updateModel(threadId, message.model);
            this.upsertThreadSummary(store.summary(threadId));
            this.send(socket, { type: "thread.settings.updated", requestId: message.requestId, threadId, settings });
            break;
          }
          const mobile = await this.isMobileThread(threadId);
          const modelOnly = (message.model || message.effort)
            && !message.permissionMode && !message.collaborationMode && !message.summary;
          if (mobile && modelOnly) {
            const settings = await this.withMobileThread(threadId, async () => {
              // This preference is local only. It must not survive a concurrent transfer.
              if (!this.mobileThreads.has(threadId)) throw new GatewayRequestError("desktop_owns_thread", "该对话已移交电脑。");
              const confirmed = await this.validateModelSelection(threadId, this.mobileModelOverrides.get(threadId)?.model, message.model, message.effort);
              this.mobileModelOverrides.set(threadId, confirmed);
              return confirmed;
            });
            this.send(socket, { type: "thread.settings.updated", requestId: message.requestId, threadId, settings });
            break;
          }
          if (!mobile && this.useNativeDesktop(threadId) && modelOnly) {
            const settings = await this.setNativeModelOverride(threadId, message.model, message.effort);
            this.send(socket, { type: "thread.settings.updated", requestId: message.requestId, threadId, settings: { ...settings, mobileSendOnly: true } });
            break;
          }
          const threadSettings = {
            ...(message.model ? { model: message.model } : {}),
            ...(message.effort ? { effort: message.effort } : {}),
            ...(message.summary ? { summary: message.summary } : {}),
            ...(message.permissionMode
              ? permissionSettings(
                  message.permissionMode,
                  this.permissionCwd(threadId, message.permissionMode),
                )
              : {}),
            ...(message.collaborationMode
              ? { collaborationMode: message.collaborationMode }
              : {}),
          };
          if (mobile) {
            const settings = await this.withMobileThread(threadId, async () => {
              await this.loadMobileThread(threadId);
              this.mobileDispatch.requireReady();
              await this.bridge.request("thread/settings/update", { threadId, ...threadSettings });
              if (!message.model && !message.effort) return undefined;
              const latest = threadMetadataFromPayload(await this.bridge.request("thread/read", { threadId, includeTurns: false }), threadId);
              const current = asRecord(latest.latestThreadSettings);
              if (typeof current?.model !== "string" || (message.model && current.model !== message.model)
                  || (message.effort && current.effort !== message.effort)) {
                throw new GatewayRequestError("settings_unconfirmed", "电脑未确认模型设置，请刷新后再试。");
              }
              const confirmed = { model: current.model, effort: typeof current.effort === "string" ? current.effort : null };
              this.mobileModelOverrides.set(threadId, confirmed);
              return confirmed;
            }).finally(() => this.scheduleMobileThreadRelease(threadId));
            this.send(socket, { type: "thread.settings.updated", requestId: message.requestId, threadId, settings });
            break;
          }
          await this.ensureDesktopOwner(threadId);
          if (this.config.desktopOnly && !message.permissionMode && !message.collaborationMode && (message.model || message.effort)) {
            if (!this.desktopIpc?.hasOwner(threadId)) throw new Error("桌面对话已断开。");
            const settings = await this.desktopIpc.updateModelSettings(threadId, message.model, message.effort);
            this.send(socket, { type: "thread.settings.updated", requestId: message.requestId, threadId, settings });
            break;
          }
          if (this.desktopIpc?.hasOwner(threadId))
            await this.desktopIpc.updateThreadSettings(
              threadId,
              threadSettings,
            );
          else if (this.config.desktopOnly) throw new Error("桌面对话已断开。");
          else
            await this.bridge.request("thread/settings/update", {
              threadId,
              ...threadSettings,
            });
          this.send(socket, {
            type: "thread.settings.updated",
            requestId: message.requestId,
            threadId,
          });
          break;
        }
        case "thread.diff.get": {
          const threadId = requiredString(message.threadId, "threadId");
          const snapshot = await this.refreshThreadDiff(threadId, false);
          this.send(socket, { type: "thread.diff", requestId: message.requestId, snapshot });
          break;
        }
        case "prompt.queue.list": {
          if (!this.promptQueue) throw new GatewayRequestError("queue_unavailable", "提示词队列未启用。");
          const threadId = typeof message.threadId === "string" ? requiredString(message.threadId, "threadId") : undefined;
          this.send(socket, { type: "prompt.queue", requestId: message.requestId, items: this.promptQueue.list(threadId) });
          break;
        }
        case "prompt.queue.resume": {
          if (!this.promptQueue) throw new GatewayRequestError("queue_unavailable", "提示词队列未启用。");
          const threadId = requiredString(message.threadId, "threadId");
          if (this.config.desktopOnly) await this.requireMobileQueue(threadId);
          await this.promptQueue.resumeThread(threadId);
          this.broadcastQueue(threadId);
          this.scheduleQueueDrain(threadId, true);
          break;
        }
        case "prompt.queue.cancel": {
          if (!this.promptQueue) throw new GatewayRequestError("queue_unavailable", "提示词队列未启用。");
          const itemId = requiredString(message.itemId, "itemId");
          const stored = this.promptQueue.get(itemId);
          if (!stored) throw new GatewayRequestError("queue_item_not_found", "排队提示词不存在或已经投递。");
          if (stored.status === "sending") throw new GatewayRequestError("queue_item_sending", "提示词正在投递，不能取消。");
          await this.promptQueue.cancel(itemId);
          this.releaseQueueUploads(stored);
          this.send(socket, { type: "prompt.queue.cancelled", requestId: message.requestId, threadId: stored.threadId, itemId });
          this.broadcastQueue(stored.threadId);
          break;
        }
        case "prompt.queue.promote": {
          if (!this.promptQueue) throw new GatewayRequestError("queue_unavailable", "提示词队列未启用。");
          const itemId = requiredString(message.itemId, "itemId");
          const stored = this.promptQueue.get(itemId);
          if (!stored) throw new GatewayRequestError("queue_item_not_found", "排队提示词不存在或已经投递。");
          if (stored.status === "sending") throw new GatewayRequestError("queue_item_sending", "提示词正在投递。");
          if (stored.status === "paused") throw new GatewayRequestError("queue_paused", "队列已暂停，请先恢复队列。");
          if (this.desktopIpc?.hasOwner(stored.threadId) && !this.isThreadActive(stored.threadId)) {
            throw new GatewayRequestError("desktop_queue_coordination_required", "电脑端 GUI 正在管理该空闲会话；当前协议没有共享队列锁，不能安全地从手机强制启动下一轮。请在任务执行中使用立即引导，或关闭电脑端会话后再发送。");
          }
          if (this.config.desktopOnly) {
            await this.requireConnectedWriter(stored.threadId);
            await this.requireMobileQueue(stored.threadId);
          }
          if (!this.isThreadActive(stored.threadId)) this.mobileDispatch.requireReady();
          const item = await this.promptQueue.claim(itemId);
          if (!item) throw new GatewayRequestError("queue_item_not_found", "排队提示词不存在或已经投递。");
          this.broadcastQueue(item.threadId);
          this.turnSubmissions.forget(item.threadId, item.clientUserMessageId);
          const result = await this.deliverClaimedQueueItem(item, "promote");
          const turnResult = asRecord(result);
          this.send(socket, { type: "turn.started", requestId: message.requestId, threadId: item.threadId, turn: turnResult?.turn ?? result });
          break;
        }
        case "turn.start": {
          if (this.changingArchive.has(message.threadId) || this.archivedIds.has(message.threadId))
            throw new Error("对话已归档或正在更改归档状态，请刷新后再发送。");
          const threadId = requiredString(message.threadId, "threadId");
          const text = requiredString(message.text, "text");
          const question = questionBatch(text, message.questionTurnId);
          if (question && (isAntigravityThread(threadId) || message.deliveryMode === "queue" || message.attachments?.length || message.skill))
            throw questionError();
          if (isAntigravityThread(threadId)) {
            if (message.deliveryMode && message.deliveryMode !== "auto")
              throw new Error("请等当前轮结束后再发送 Antigravity 消息。");
            const store = this.antigravitySessionStore();
            await this.withAntigravityUploads(message.attachments, async files => {
              const turn = await store.start(threadId, text, this.antigravityCallbacks, message.clientUserMessageId, files);
              this.socketThreads.get(socket)?.add(threadId);
              this.send(socket, { type: "turn.started", requestId: message.requestId, threadId, turn });
              if (turn.status === "inProgress") this.publishAntigravityTurn(threadId, turn);
              else this.openAntigravityThread(socket, threadId);
              await this.retainAntigravityUploads(files, threadId, turn.id);
            });
            break;
          }
          if (message.deliveryMode != null && !["auto", "steer", "queue"].includes(message.deliveryMode))
            throw new Error("无效的消息发送方式。");
          const mobile = await this.isMobileThread(threadId);
          const desktopFallback = this.useNativeDesktop(threadId);
          const shared = message.sharedControl === true;
          if (shared && (!this.shared || !this.canUseSharedThread(threadId) || !this.socketThreads.get(socket)?.has(threadId)
              || message.deliveryMode !== "steer" || !message.expectedTurnId || !message.clientUserMessageId))
            throw new GatewayRequestError("no_active_turn", "共享轮次未确认，请重新打开对话。");
          if (this.config.desktopOnly && !mobile && !shared && (desktopFallback || message.deliveryMode === "queue")) {
            if (message.deliveryMode === "steer") {
              throw new GatewayRequestError("desktop_steer_unavailable", "当前桌面连接无法确认并引导指定轮次。可选择排队下一轮。");
            }
            if (message.skill || message.model || message.effort || message.summary || message.permissionMode || message.collaborationMode) {
              throw new GatewayRequestError("desktop_route_limited", "当前发送方式无法随消息应用技能或设置。请先在对话设置里修改模型。");
            }
            const queued = message.deliveryMode === "queue";
            const receipt = await this.submitNativeDesktopPrompt(threadId, text,
              requiredString(message.clientUserMessageId, "clientUserMessageId"),
              [...new Set(message.attachments?.map(attachment => requiredString(attachment.uploadId, "attachment.uploadId")) ?? [])], queued, question);
            if (queued && receipt.queueId) {
              this.send(socket, { type: "prompt.desktopQueued", requestId: message.requestId, threadId, queueId: receipt.queueId });
            } else {
              this.send(socket, { type: "turn.started", requestId: message.requestId, threadId, turn: receipt.turn });
            }
            break;
          }
          if (!mobile && !shared) await this.ensureDesktopOwner(threadId);
          const input: Array<Record<string, unknown>> = [];
          const queuedUploadIds: string[] = [];
          const queuedFileNames: string[] = [];
          const queuedFilePaths: string[] = [];
          if (message.skill) {
            input.push({
              type: "skill",
              name: requiredString(message.skill.name, "skill.name"),
              path: requiredAbsolutePath(message.skill.path, "skill.path"),
            });
          }
          for (const attachment of message.attachments ?? []) {
            if (!this.files) throw new Error("File transfer is unavailable.");
            const uploadId = requiredString(attachment.uploadId, "attachment.uploadId");
            const upload = await this.files.getUpload(uploadId);
            queuedUploadIds.push(uploadId);
            queuedFileNames.push(upload.fileName);
            queuedFilePaths.push(upload.path);
            if (
              attachment.type === "image" ||
              upload.mimeType.startsWith("image/")
            ) {
              input.push({ type: "localImage", path: upload.path });
            } else {
              input.push({
                type: "mention",
                name: upload.fileName,
                path: upload.path,
              });
            }
          }
          input.push({ type: "text", text, text_elements: [] });
          const turnParams = {
            threadId,
            input,
            ...(message.deliveryMode === "steer" && message.expectedTurnId !== undefined
              ? { expectedTurnId: requiredString(message.expectedTurnId, "expectedTurnId") } : {}),
            ...(message.clientUserMessageId
              ? {
                  clientUserMessageId: requiredString(
                    message.clientUserMessageId,
                    "clientUserMessageId",
                  ),
                }
              : {}),
            ...(message.model ? { model: message.model } : {}),
            ...(message.effort ? { effort: message.effort } : {}),
            ...(message.summary ? { summary: message.summary } : {}),
            ...(message.permissionMode
              ? permissionSettings(
                  message.permissionMode,
                  this.permissionCwd(threadId, message.permissionMode),
                )
              : {}),
            ...(message.collaborationMode
              ? { collaborationMode: message.collaborationMode }
              : {}),
          };
          const clientUserMessageId = typeof turnParams.clientUserMessageId === "string"
            ? turnParams.clientUserMessageId
            : undefined;
          const deliveryMode = message.deliveryMode ?? "auto";
          if (deliveryMode === "queue") {
            if (this.config.desktopOnly) this.requireMobileOwner(threadId);
            if (!this.promptQueue || !clientUserMessageId) throw new GatewayRequestError("queue_unavailable", "提示词队列不可用或缺少 clientUserMessageId。");
            for (const uploadId of queuedUploadIds) this.files?.pinUpload(uploadId);
            let item: StoredPromptQueueItem;
            try {
              item = await this.promptQueue.enqueue({
                threadId,
                clientUserMessageId,
                text,
                turnParams,
                fileNames: queuedFileNames,
                filePaths: queuedFilePaths,
                uploadIds: queuedUploadIds,
              });
            } catch (error) {
              for (const uploadId of queuedUploadIds) this.files?.releaseUpload(uploadId);
              if (String(error).includes("idempotency_conflict")) {
                throw new GatewayRequestError("idempotency_conflict", "同一个 clientUserMessageId 被用于不同的排队内容。");
              }
              throw error;
            }
            if (!mobile && this.desktopIpc?.hasOwner(threadId)) {
              await this.promptQueue.requeue(item.id, "电脑端 GUI 正在作为会话 owner。当前 Desktop IPC 没有可供外部 follower 参与的原生队列锁；为避免双 start，手机队列不会自动启动。执行中可点“立即引导”。");
            }
            this.send(socket, { type: "prompt.queued", requestId: message.requestId, threadId, item: this.promptQueue.list(threadId).find((candidate) => candidate.id === item.id)! });
            this.broadcastQueue(threadId);
            this.scheduleQueueDrain(threadId, true);
            break;
          }
          const result = await this.questionReceipts.submit(threadId, question, async () => {
            const verified = question ? await this.latestQuestionContext(threadId, question, false) : undefined;
            if (question && !verified) throw questionError();
            if (verified && turnParams.expectedTurnId && verified.turnId !== turnParams.expectedTurnId)
              throw questionError("question_expired");
            if (shared && this.shared) {
              const service = this.shared;
              const clientId = requiredString(clientUserMessageId, "clientUserMessageId");
              const turnId = requiredString(turnParams.expectedTurnId, "expectedTurnId");
              return this.turnSubmissions.submit(threadId, clientId, JSON.stringify(turnParams), async () => {
                await service.control(threadId, turnId, { input, clientUserMessageId: clientId });
                return { turnId };
              });
            }
            return this.submitPreparedTurn(threadId, turnParams, deliveryMode, verified);
          });
          const turnId = attachmentTurnId(result, turnParams.expectedTurnId);
          await Promise.all(queuedUploadIds.map((uploadId) => this.files?.commitUpload(uploadId, threadId, turnId)));
          const turnResult = asRecord(result);
          this.send(socket, {
            type: "turn.started",
            requestId: message.requestId,
            threadId,
            turn: turnResult?.turn ?? result,
          });
          break;
        }
        case "turn.interrupt": {
          const threadId = requiredString(message.threadId, "threadId");
          const turnId = requiredString(message.turnId, "turnId");
          if (message.sharedControl === true) {
            const detached = this.detachedTurns.get(threadId);
            if (!this.shared || !this.canUseSharedThread(threadId) || isAntigravityThread(threadId)
              || (detached && detached !== turnId)
              || !this.socketThreads.get(socket)?.has(threadId))
              throw new GatewayRequestError("no_active_turn", "共享轮次未确认，未停止任务。");
            await this.shared.control(threadId, turnId);
            break;
          }
          if (isAntigravityThread(threadId)) {
            this.antigravitySessionStore().stop(threadId, turnId);
            break;
          }
          if (await this.isMobileThread(threadId)) {
            if (this.appServerTurns.currentId(threadId) !== turnId)
              throw new GatewayRequestError("no_active_turn", "手机服务当前没有运行这一轮。");
            await this.bridge.request("turn/interrupt", { threadId, turnId });
            break;
          }
          await this.ensureDesktopOwner(threadId);
          if (this.desktopIpc?.hasOwner(threadId)) {
            const activeTurnId = activeConversationTurnId(
              this.desktopIpc.getConversation(threadId),
            );
            if (!activeTurnId)
              throw new Error("Desktop task has no active turn to interrupt.");
            if (activeTurnId !== turnId)
              throw new Error("The requested turn is no longer the active Desktop turn.");
            await this.desktopIpc.interruptTurn(threadId, this.config.desktopOnly ? "user-stop" : "user", turnId);
          } else {
            if (this.config.desktopOnly) throw new Error("桌面对话已断开。");
            await this.bridge.request("turn/interrupt", { threadId, turnId });
          }
          break;
        }
        case "approval.resolve":
          // Older clients send only the wire ID. New clients bind their decision
          // to the exact card, including the turn to which the user responded.
          if (message.scope !== undefined) {
            const id = message.approvalRequestId;
            const pending = this.approvals.get(id);
            const current = isAntigravityApproval(id)
              ? this.antigravitySessionStore().approvals().find(entry => entry.requestId === id)
              : pending && normalizeApproval(pending);
            if (!sameApprovalScope(current, message.scope)) {
              throw new GatewayRequestError("approval_changed", "审批已变更，请核对当前对话和轮次后再操作。");
            }
          }
          if (isAntigravityApproval(message.approvalRequestId)) {
            this.antigravitySessionStore().resolveApproval(message.approvalRequestId, message.decision);
            break;
          }
          await this.resolveApproval(
            socket,
            message.approvalRequestId,
            message.decision,
            message.requestId,
          );
          break;
        default:
          this.send(socket, {
            type: "error",
            code: "unknown_message",
            message: "Unsupported message type.",
          });
      }
    } catch (error) {
      const quotaLimited = isUsageLimitError(error);
      const code = quotaLimited ? "usage_limit_reached" : error instanceof GatewayRequestError ? error.code : "request_failed";
      this.send(socket, {
        type: "error",
        requestId: "requestId" in message ? message.requestId : undefined,
        code,
        ...(message.type === "turn.start" ? { threadId: message.threadId } : {}),
        message: quotaLimited ? USAGE_LIMIT_MESSAGE : error instanceof Error ? error.message : "Request failed",
      });
    } finally {
      if (startsWork) this.taskRequests--;
    }
  }

  // This process owns mobile turns, independently of the shared desktop.
  // Restarting its bridge mid-turn would terminate the worker.
  canReloadCodexBridge(): boolean {
    return !this.taskRequests && !this.queueDrains.size && !this.mobileOperations.size && !this.renamingThreads.size &&
      !this.appServerTurns.hasCurrentTurns && !this.compactingMobileThreads.size &&
      ![...this.approvals.values()].some(request => request.params?._desktopOrigin !== true);
  }

  pauseForHostUpdate(): boolean {
    // Only a service replacement would lose the pending login guard. The
    // bridge reload that resolves it and a new manual switch must remain usable.
    return !this.mobileDispatch.blocked && this.pauseIdleBridge();
  }

  private pauseIdleBridge(): boolean {
    if (this.hostUpdating || !this.canReloadCodexBridge() || this.antigravity?.hasActiveTurns) return false;
    this.hostUpdating = true;
    return true;
  }

  pauseForAccountSwitch(switchDuringTasks = false): boolean {
    if (switchDuringTasks) {
      // A confirmed manual switch takes precedence over work, never another
      // switch or an installation. Pause new submissions until the receipt.
      if (this.hostUpdating || this.accountSwitching) return false;
      this.hostUpdating = true;
    } else {
      if (this.nativeDesktopTurns.size || this.desktopSync.activeIds().length || this.approvals.size ||
        [...this.desktopThreads.values()].some(conversationIsActive)) return false;
      if (!this.pauseIdleBridge()) return false;
    }
    this.accountSwitching = true;
    this.pendingUsage = undefined;
    this.announceAccountSwitch(true);
    return true;
  }

  resumeAfterAccountSwitch(verifyUsageAccount?: () => Promise<boolean>, applied = false, pending?: PendingLogin): void {
    if (applied) {
      this.loginSuperseded = false;
      this.mobileDispatch.replace(pending);
    }
    this.finishLoginChange(verifyUsageAccount ?? (applied ? undefined : this.verifyUsageAccount), applied);
  }

  pauseForLoginReload(deferred: boolean): boolean {
    if (this.accountSwitching || this.hostUpdating) return false;
    if (!deferred && this.mobileDispatch.blocked && !this.loginSuperseded) {
      // A second switch outside RoveDock supersedes the phone's target. A
      // delayed verification for the first account must not release the queue.
      this.loginSuperseded = true;
      this.pendingUsage = undefined;
      this.verifyUsageAccount = async () => false;
      this.mobileDispatch.replace({ deferred: true });
    }
    return deferred || this.loginSuperseded
      ? this.canReloadCodexBridge() && this.pauseForAccountSwitch(true)
      : this.pauseForAccountSwitch();
  }

  async confirmLoginReload(confirmed: () => Promise<boolean>) {
    if (!this.loginSuperseded) return true;
    if (!await confirmed()) return false;
    const queued = this.promptQueue?.list().filter(item => item.status === "queued") ?? [];
    for (const threadId of new Set(queued.map(item => item.threadId)))
      await this.pausePromptQueue(threadId, "电脑再次切换了账号，请核对当前账号后再恢复队列。");
    return true;
  }

  resumeAfterLoginReload(applied: boolean): void {
    if (applied) {
      this.loginSuperseded = false;
      this.mobileDispatch.reloaded();
    }
    this.finishLoginChange(this.mobileDispatch.blocked ? this.verifyUsageAccount : undefined, applied);
  }

  private finishLoginChange(verifyUsageAccount: (() => Promise<boolean>) | undefined, applied: boolean) {
    this.accountSwitching = false;
    if (applied) {
      this.historyWire.clear();
      this.files?.assistantImages?.clear();
    }
    this.verifyUsageAccount = verifyUsageAccount;
    if (applied) this.desktopIpc?.reconnect();
    this.resumeAfterHostUpdate();
    this.announceAccountSwitch(false, applied);
  }

  private announceAccountSwitch(switching: boolean, applied = false) {
    this.sharedControl = "unknown";
    this.sharedReconnect = undefined;
    this.sharedProbe = undefined;
    this.publishCodexCompatibility();
    if (!switching && this.transport.clients.size) void this.checkSharedControl();
    for (const socket of this.transport.clients) this.send(socket, { type: "event", method: "codex/accountSwitch", params: { switching, applied } });
  }

  resumeAfterHostUpdate(): void {
    this.hostUpdating = false;
    this.drainMobileQueues();
  }

  private drainMobileQueues(): void {
    if (this.mobileDispatch.blocked) return;
    for (const threadId of this.mobileThreads) {
      if (this.config.desktopOnly && !this.subscribedMobileThreads.has(threadId))
        void this.pausePromptQueue(threadId, "手机已释放这段对话，请确认后手动恢复队列。");
      else this.scheduleQueueDrain(threadId);
    }
  }

  private async refreshThreadDiff(threadId: string, broadcast: boolean): Promise<GitDiffSnapshot> {
    const cwd = this.threadCwds.get(threadId)
      ?? (typeof this.desktopThreads.get(threadId)?.cwd === "string" ? this.desktopThreads.get(threadId)!.cwd as string : undefined);
    if (!cwd) {
      const snapshot = emptyGitDiff(threadId, "", "任务工作目录尚未同步。");
      if (broadcast) this.broadcastThread(threadId, { type: "thread.diff", snapshot });
      return snapshot;
    }
    try {
      const snapshot = await readGitDiff(threadId, cwd);
      this.gitDiffs.set(threadId, snapshot);
      if (broadcast) this.broadcastThread(threadId, { type: "thread.diff", snapshot });
      return snapshot;
    } catch (error) {
      const message = error instanceof GitDiffError ? error.message : `读取 Git Diff 失败：${error instanceof Error ? error.message : String(error)}`;
      const snapshot = emptyGitDiff(threadId, cwd, message);
      this.gitDiffs.set(threadId, snapshot);
      if (broadcast) this.broadcastThread(threadId, { type: "thread.diff", snapshot });
      return snapshot;
    }
  }

  private async setArchiveState(threadId: string, archived: boolean): Promise<unknown> {
    if (!archived) return this.bridge.request("thread/unarchive", { threadId });
    const read = async () => asRecord(asRecord(await this.bridge.request("thread/read", { threadId, includeTurns: false }))?.thread);
    const current = await read();
    if (current?.id !== threadId) throw new Error("电脑未确认目标对话，请刷新后再试。");
    if (conversationIsActive(current) || this.isThreadActive(threadId) || (this.desktopQueuedFollowUps.get(threadId) ?? 0) > 0
        || this.promptQueue?.list(threadId).some(item => ["queued", "sending", "paused", "uncertain"].includes(item.status))
        || [...this.approvals.values()].some(request => request.params?.threadId === threadId)) {
      throw new Error("请在任务和待处理操作结束后归档。");
    }
    let childBusy: GatewayRequestError | undefined;
    try {
      return await this.bridge.request("thread/archive", { threadId });
    } catch (error) {
      if (!(error instanceof Error) || !/already has an active writer/i.test(error.message)) throw error;
      const writer = /\bthread ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}) already has an active writer/i.exec(error.message)?.[1];
      if (writer && writer.toLowerCase() !== threadId.toLowerCase()) {
        childBusy = new GatewayRequestError("archive_child_busy", "关联的子对话仍被 Codex 占用。请等相关任务结束、共享服务释放后再归档。");
      }
      if (!this.config.desktopOnly) throw childBusy ?? new Error("对话仍被 Codex 占用，释放后可重试归档。");
    }

    try {
      const result = await this.runDesktopAction({ action: "native-archive", threadId });
      if (result.thread_id === threadId) return result;
    } catch (error) {
      if (childBusy && error instanceof DesktopActionError && error.code === "desktop_archive_occupied" && !error.outcomeUnknown) throw childBusy;
      if (!(error instanceof DesktopActionError) || !error.outcomeUnknown) throw error;
    }
    // If the receipt was lost, verify the persisted state without dispatching a second write.
    const after = await read().catch(() => null);
    if (after?.id === threadId && typeof after.path === "string" && basename(dirname(after.path)) === "archived_sessions") return {};
    throw new GatewayRequestError("archive_unconfirmed", "电脑未确认归档。请在已归档列表核对后再试。");
  }

  private async probeDesktopCreation(message: Extract<ClientMessage, { type: "thread.start" }>, cwd?: string) {
    if (!message.preferDesktop || message.modelProvider || message.attachments?.length) return;
    try {
      const source = await this.desktopProjectSource(cwd);
      await this.runDesktopAction({ action: "native-create-check", threadId: source.id, cwd, destination: message.destination });
      return source;
    } catch {
      return undefined;
    }
  }

  private async desktopProjectSource(cwd?: string) {
    await this.ensureThreadIndex();
    const threads = this.threadIndex.snapshot().filter(row => !row.parentThreadId);
    const source = threads.find(row => this.desktopIpc?.hasOwner(row.id)) ?? threads.find(row => row.cwd === cwd)
      ?? threads.find(row => !row.mobileManaged && !row.projectless) ?? threads[0];
    if (!source) throw new Error("请先在电脑 Codex 中打开一个对话。");
    return source;
  }

  private handoffKey(threadId: string) {
    return createHash("sha256").update(threadId).digest("hex");
  }

  private handedOff(threadId: string) {
    return this.desktopHandoffs.size > 0 && this.desktopHandoffs.has(this.handoffKey(threadId));
  }

  private async recordDesktopHandoff(threadId: string) {
    // The desktop can accept "open" even if its reply is lost. Persist the
    // transfer first so a reconnect or restart cannot restore the old writer.
    const key = this.handoffKey(threadId);
    await mkdir(join(this.handoffDirectory, key), { recursive: true });
    this.desktopHandoffs.add(key);
    this.mobileThreads.delete(threadId);
    this.desktopThreadIds.add(threadId);
    this.recentMobileStarts.delete(threadId);
    this.mobileModelOverrides.delete(threadId);
    const current = this.threadIndex.get(threadId);
    if (current) this.upsertThreadSummary({ ...current, mobileManaged: false });
  }

  private projectOwnership(thread: Record<string, unknown>): Record<string, unknown> {
    // A healthy IPC handshake says nothing about who owns this turn. Send an
    // explicit null on history-only reads so stale controls also disappear.
    if (this.config.desktopOnly && typeof thread.id === "string") {
      const current = this.desktopIpc?.ready && this.desktopIpc.hasOwner(thread.id)
        ? activeConversationTurnId(this.desktopIpc.getConversation(thread.id)) : undefined;
      thread = { ...thread, desktopControlTurnId: current ?? null };
    }
    if (typeof thread.id !== "string" || (!this.handedOff(thread.id) && !thread.sharedTurnId && !this.sharedTurnIds.has(thread.id))) return thread;
    // Older phones also infer ownership from the original source tag.
    return { ...thread, ...(isMobileThreadSource(thread.threadSource) ? { threadSource: undefined } : {}),
      mobileManaged: false, mobileRuntimeActive: false, mobileActiveTurnId: undefined };
  }

  private rememberThreadSource(thread: Record<string, unknown>, authoritative = false) {
    if (typeof thread.id !== "string") return false;
    if (thread.threadSource === MOBILE_PROJECTLESS_SOURCE) this.mobileProjectlessIds.add(thread.id);
    const mobile = this.mobileThreads.has(thread.id) || (isMobileThreadSource(thread.threadSource) && !this.handedOff(thread.id));
    if (mobile) {
      this.mobileThreads.add(thread.id);
      this.desktopThreadIds.delete(thread.id);
    } else if (authoritative) {
      // The lightweight list can omit threadSource even for a mobile-owned thread.
      this.desktopThreadIds.add(thread.id);
    }
    return mobile;
  }

  private async isMobileThread(threadId: string): Promise<boolean> {
    if (!this.config.desktopOnly) return false;
    if (this.mobileThreads.has(threadId)) return true;
    if (this.desktopThreadIds.has(threadId) || this.handedOff(threadId)) return false;
    const result = await this.bridge.request("thread/read", { threadId, includeTurns: false }).catch(() => undefined);
    const thread = asRecord(asRecord(result)?.thread);
    return thread?.id === threadId && this.rememberThreadSource(thread, true);
  }

  private withMobileThread<T>(threadId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.mobileOperations.get(threadId);
    const next = (previous ? previous.catch(() => {}) : Promise.resolve()).then(operation);
    this.mobileOperations.set(threadId, next);
    return next.finally(() => {
      if (this.mobileOperations.get(threadId) === next) this.mobileOperations.delete(threadId);
    });
  }

  private requireMobileOwner(threadId: string) {
    if (!this.mobileThreads.has(threadId) || this.desktopIpc?.hasOwner(threadId)
      || (this.ownershipUnavailable && !this.subscribedMobileThreads.has(threadId)))
      throw new GatewayRequestError("desktop_owns_thread", "无法确认手机仍在托管这段对话，请在 Codex 桌面查看。");
  }

  private async requireMobileQueue(threadId: string) {
    await this.isMobileThread(threadId);
    this.requireMobileOwner(threadId);
  }

  private async loadMobileThread(threadId: string): Promise<void> {
    this.requireMobileOwner(threadId);
    this.mobileDispatch.requireReady();
    if (this.subscribedMobileThreads.has(threadId)) return;
    // Idle is still a loaded desktop writer. An unavailable/malformed reader
    // (including a missing receipt) is never permission to resume.
    const snapshot = await this.readDesktopSnapshot(threadId, true).catch(() => undefined);
    const status = snapshot?.thread.threadRuntimeStatus ?? snapshot?.thread.status;
    if (!snapshot || statusType(status) !== "notloaded" || activeFlags(status).length
      || conversationIsActive({ ...snapshot.thread, turns: snapshot.turns })
      || snapshot.turns.some(turn => turn.status === "interrupted" && !(Number(turn.completedAt ?? turn.completedAtMs) > 0)))
      throw new GatewayRequestError("desktop_owns_thread", "未确认桌面已释放这段对话，手机没有接管。请在 Codex 桌面查看。");
    this.requireMobileOwner(threadId);
    this.mobileDispatch.requireReady();
    try {
      const result = asRecord(await this.bridge.request("thread/resume", { threadId, excludeTurns: true, config: MOBILE_THREAD_CONFIG }));
      if (asRecord(result?.thread)?.id !== threadId) throw new Error("thread id mismatch");
    } catch (error) {
      if (/writ(?:er|ing)|locked|in use/i.test(String(error))) {
        throw new GatewayRequestError("desktop_owns_thread", "这段对话正在由桌面使用，请退出桌面上的这段对话后再试。");
      }
      throw error;
    }
    this.subscribedMobileThreads.add(threadId);
  }

  private clearReleaseTimers(threadId?: string): void {
    if (threadId) {
      clearTimeout(this.releaseRetries.get(threadId));
      this.releaseRetries.delete(threadId);
      this.compactingMobileThreads.delete(threadId);
      return;
    }
    for (const timer of this.releaseRetries.values()) clearTimeout(timer);
    this.releaseRetries.clear();
    this.compactingMobileThreads.clear();
  }

  private mobileThreadBusy(threadId: string): boolean {
    return this.appServerTurns.isActive(threadId) || this.compactingMobileThreads.has(threadId)
      || this.queueDrains.has(threadId)
      || [...this.approvals.values()].some(approval => approval.params?.threadId === threadId);
  }

  private async releaseMobileThread(threadId: string): Promise<void> {
    if (!this.subscribedMobileThreads.has(threadId)) return;
    await this.bridge.request("thread/unsubscribe", { threadId });
    this.subscribedMobileThreads.delete(threadId);
    this.clearReleaseTimers(threadId);
  }

  private async waitForMobileUnload(threadId: string): Promise<void> {
    // Unsubscribe acknowledges the subscription, not the writer. Read without resuming.
    for (const wait of [0, 400, 850, 1250]) {
      if (wait) await delay(wait);
      const result = await this.bridge.request("thread/read", { threadId, includeTurns: false }, 2000);
      const thread = asRecord(asRecord(result)?.thread);
      if (thread?.id !== threadId || this.mobileThreadBusy(threadId) || statusType(thread.status) === "active")
        throw new GatewayRequestError("handoff_busy", "无法确认对话空闲，请稍后再试。");
      if (statusType(thread.status) === "notloaded") return;
    }
    throw new GatewayRequestError("handoff_pending", "电脑仍在释放对话，请稍后再试。");
  }

  private scheduleMobileThreadRelease(threadId: string, attempt = 0): void {
    if (!this.mobileThreads.has(threadId) || !this.subscribedMobileThreads.has(threadId)) return;
    void Promise.resolve().then(async () => {
      await this.queueDrains.get(threadId)?.catch(() => {});
      await this.withMobileThread(threadId, async () => {
        if (!this.mobileThreadBusy(threadId)) await this.releaseMobileThread(threadId);
      });
    }).catch(() => {
      if (!this.subscribedMobileThreads.has(threadId) || this.releaseRetries.has(threadId)) return;
      if (attempt >= 3) return console.warn("[mobile-thread] unable to release idle subscription");
      const timer = setTimeout(() => {
        this.releaseRetries.delete(threadId);
        this.scheduleMobileThreadRelease(threadId, attempt + 1);
      }, 1000 * 3 ** attempt);
      this.releaseRetries.set(threadId, timer.unref());
    });
  }

  private async mobileWorkspace(message: Extract<ClientMessage, { type: "thread.start" }>): Promise<{ cwd: string; projectId?: string }> {
    if (message.destination === "projectless") {
      const cwd = join(dirname(this.config.promptQueueFile), "mobile-workspaces", randomUUID());
      await mkdir(cwd, { recursive: true });
      return { cwd };
    }
    if (message.destination === "newProject") {
      const name = requiredString(message.projectName, "项目名称");
      const source = await this.desktopProjectSource();
      const result = await this.runDesktopAction({ action: "native-project-create", threadId: source.id, projectName: name });
      return { cwd: requiredAbsolutePath(result.project?.path, "项目目录"), ...(result.project?.id ? { projectId: result.project.id } : {}) };
    }
    if (message.destination !== undefined) throw new Error("未知的对话位置。");
    const cwd = requiredAbsolutePath(message.cwd, "cwd");
    if (!(await stat(cwd)).isDirectory()) throw new Error("电脑工作目录不存在。");
    return { cwd };
  }

  private antigravitySessionStore() {
    if (!this.antigravity) throw new Error("电脑上的 Antigravity 会话存储暂不可用。");
    return this.antigravity;
  }

  private async withAntigravityUploads<T>(attachments: MessageAttachment[] | undefined,
    handle: (files: StoredUpload[]) => Promise<T>): Promise<T> {
    if (attachments === undefined || (Array.isArray(attachments) && !attachments.length)) return handle([]);
    if (!Array.isArray(attachments) || attachments.length > 10) throw new Error("Antigravity 每条消息最多可附带 10 个文件。");
    const manager = this.files;
    if (!manager) throw new Error("电脑文件传输暂不可用。");
    const ids = [...new Set(attachments.map(file => requiredString(file?.uploadId, "attachment.uploadId")))];
    const pinned: string[] = [];
    try {
      const files: StoredUpload[] = [];
      for (const id of ids) {
        if (!manager.pinUpload(id)) throw new Error("附件已失效，请重新选择。");
        pinned.push(id);
        files.push(await manager.getUpload(id));
      }
      return await handle(files);
    } finally {
      for (const id of pinned) manager.releaseUpload(id);
    }
  }

  private async retainAntigravityUploads(files: StoredUpload[], threadId: string, turnId: string) {
    const outcomes = await Promise.allSettled(files.map(file => this.files!.commitUpload(file.uploadId, threadId, turnId)));
    if (outcomes.some(result => result.status === "rejected" || !result.value))
      console.warn("[antigravity] could not retain an upload");
  }

  private openAntigravityThread(socket: WebSocket, id: string, requestId?: string, limit?: number) {
    const store = this.antigravitySessionStore();
    const page = store.page(id, boundedHistoryLimit(limit));
    this.send(socket, { type: "thread", requestId, thread: { ...store.summary(id), turns: page.turns }, history: page.history });
  }

  private publishAntigravityTurn(threadId: string, turn: { id: string; items: unknown[] }) {
    this.upsertThreadSummary(this.antigravitySessionStore().summary(threadId));
    this.broadcastThread(threadId, { type: "event", method: "turn/started", params: { threadId, turn } });
    this.broadcastThread(threadId, { type: "event", method: "item/completed", params: { threadId, turnId: turn.id, item: turn.items[0] } });
  }

  private readonly antigravityCallbacks = (threadId: string, turnId: string) => ({
    approval: (approval: ApprovalRequest) => {
      this.upsertThreadSummary(this.antigravitySessionStore().summary(threadId));
      this.broadcast({ type: "approval", approval });
    },
    approvalResolved: (requestId: string) => {
      this.upsertThreadSummary(this.antigravitySessionStore().summary(threadId));
      this.broadcast({ type: "approval.resolved", approvalRequestId: requestId });
    },
    delta: (itemId: string, delta: string) => this.broadcastThread(threadId, {
      type: "event", method: "item/agentMessage/delta", params: { threadId, turnId, itemId, delta },
    }),
    completed: (turn: { id: string; items: unknown[] }) => {
      this.upsertThreadSummary(this.antigravitySessionStore().summary(threadId));
      for (const item of turn.items.slice(1)) {
        this.broadcastThread(threadId, { type: "event", method: "item/completed", params: { threadId, turnId, item } });
      }
      this.broadcastThread(threadId, { type: "event", method: "turn/completed", params: { threadId, turn } });
    },
  });

  private async startMobileThread(socket: WebSocket, message: Extract<ClientMessage, { type: "thread.start" }>): Promise<void> {
    this.mobileDispatch.requireReady();
    const prompt = requiredString(message.prompt, "首条任务");
    if (prompt.length > 4000) throw new Error("首条消息最多 4000 个字符。");
    const { cwd, projectId } = await this.mobileWorkspace(message);
    const projectless = message.destination === "projectless";
    this.mobileDispatch.requireReady();
    const first = asRecord(await this.bridge.request("thread/start", {
      cwd, ...(message.model ? { model: message.model } : {}),
      ...(projectId ? { projectId } : {}),
      ...(message.modelProvider ? { modelProvider: message.modelProvider } : {}),
      approvalPolicy: "on-request",
      sandbox: "workspace-write",
      threadSource: projectless ? MOBILE_PROJECTLESS_SOURCE : MOBILE_THREAD_SOURCE,
      config: MOBILE_THREAD_CONFIG,
    }));
    const thread = asRecord(first?.thread);
    const id = requiredString(thread?.id, "新对话编号");
    this.mobileThreads.add(id);
    if (projectless) this.mobileProjectlessIds.add(id);
    this.subscribedMobileThreads.add(id);
    this.threadCwds.set(id, cwd);
    this.socketThreads.get(socket)?.add(id);
    try {
      const clientUserMessageId = randomUUID();
      const result = await this.withMobileThread(id, async () => {
        this.mobileDispatch.requireReady();
        const started = asRecord(await this.bridge.request("turn/start", {
          threadId: id,
          clientUserMessageId,
          input: [{ type: "text", text: prompt, text_elements: [] }],
        }));
        this.appServerTurns.started(id, started);
        return started;
      });
      const turn = asRecord(result?.turn) ?? result ?? {};
      const turnId = requiredString(turn.id ?? turn.turnId, "首轮任务编号");
      const items = Array.isArray(turn.items) ? turn.items : [];
      const userItem = {
        id: `local_start_${turnId}`, type: "userMessage", deliveryAcknowledged: true, clientUserMessageId,
        content: [{ type: "text", text: prompt }],
      };
      this.recentMobileStarts.set(id, {
        thread: { ...threadMetadataFromPayload(first, id), cwd, preview: thread?.preview || prompt,
          updatedAt: thread?.updatedAt ?? Math.floor(Date.now() / 1000), mobileManaged: true, projectless },
        turn: { ...turn, id: turnId, startedAt: turn.startedAt ?? Math.floor(Date.now() / 1000),
          items: items.some(item => String(asRecord(item)?.type).toLowerCase() === "usermessage") ? items : [userItem, ...items] },
        expiresAt: Date.now() + 120_000,
      });
      if (this.recentMobileStarts.size > 128)
        this.recentMobileStarts.delete(this.recentMobileStarts.keys().next().value!);
      this.threadIndexLoadedAt = 0;
      this.sendMobileThreadStart(socket, id, message.requestId);
      void this.syncNewMobileHistory(socket, id);
    } catch (error) {
      this.scheduleMobileThreadRelease(id);
      throw error;
    }
  }

  private sendMobileThreadStart(socket: WebSocket, threadId: string, requestId?: string): boolean {
    const start = this.recentMobileStarts.get(threadId);
    if (!start) return false;
    if (start.expiresAt <= Date.now() || this.archivedIds.has(threadId)) {
      this.recentMobileStarts.delete(threadId);
      return false;
    }
    const activeTurn = this.appServerTurns.currentId(threadId);
    const status = this.mergedThreadStatus(threadId, { type: "idle" });
    const initialStatus = String(start.turn.status);
    const statusWhenInactive = ["completed", "failed", "interrupted"].includes(initialStatus) ? initialStatus : undefined;
    const turn = { ...start.turn, status: activeTurn === start.turn.id ? "inProgress" : statusWhenInactive };
    const thread = { ...start.thread, status, threadRuntimeStatus: status, turns: [turn],
      mobileRuntimeActive: Boolean(activeTurn), mobileActiveTurnId: activeTurn };
    this.upsertThreadSummary(toThreadSummary(thread));
    this.send(socket, { type: "thread", requestId, thread: { thread } });
    return true;
  }

  private async syncNewMobileHistory(socket: WebSocket, threadId: string): Promise<void> {
    for (const wait of [250, 750, 1500, 3000]) {
      await delay(wait, undefined, { ref: false });
      if (socket.readyState !== WebSocket.OPEN || !this.socketThreads.get(socket)?.has(threadId) ||
          !this.recentMobileStarts.has(threadId) || this.archivedIds.has(threadId)) return;
      try {
        await this.openThreadPage(socket, threadId);
        return;
      } catch (error) {
        if (!isMobileHistoryPending(error)) return;
      }
    }
  }

  private async ensureDesktopOwner(threadId: string): Promise<void> {
    if (!this.config.desktopOnly || this.desktopIpc?.hasOwner(threadId)) return;
    if (!this.desktopIpc?.ready) throw new Error("电脑 Codex Desktop 当前离线。");
    await this.desktopIpc.openConversation(threadId, "local", 8_000, false);
    if (!this.desktopIpc.hasOwner(threadId)) throw new Error("桌面尚未加载此对话，请稍后再试。");
  }

  private async listModels(): Promise<ModelOption[]> {
    const result = (await this.bridge.request("model/list", { limit: 100, includeHidden: false })) as ModelListResult;
    return (result.data ?? []).map(toModelOption);
  }

  private async validateModelSelection(threadId: string, currentModel?: string, model?: string, effort?: string) {
    let selected = model ?? currentModel;
    if (!selected) {
      const metadata = threadMetadataFromPayload(await this.bridge.request("thread/read", { threadId, includeTurns: false }), threadId);
      const stored = asRecord(metadata.latestThreadSettings)?.model;
      if (typeof stored !== "string") throw new Error("请先选择本对话的模型，再调整思考强度。");
      selected = stored;
    }
    const option = (await this.listModels()).find(entry => entry.model === selected && !entry.hidden);
    if (!option) throw new Error("电脑当前的模型列表中没有这个模型，请重新选择。");
    if (effort && !option.supportedReasoningEfforts.some(entry => entry.reasoningEffort === effort))
      throw new Error("这个模型不支持所选思考强度。");
    return { model: option.model, effort: effort ?? null };
  }

  private async setNativeModelOverride(threadId: string, model?: string, effort?: string) {
    const settings = await this.validateModelSelection(threadId, this.nativeDesktopModelOverrides.get(threadId)?.model, model, effort);
    await this.runDesktopAction({ action: "native-model-check", threadId, model: settings.model,
      ...(settings.effort ? { thinking: settings.effort } : {}) });
    this.nativeDesktopModelOverrides.delete(threadId);
    this.nativeDesktopModelOverrides.set(threadId, settings);
    if (this.nativeDesktopModelOverrides.size > 1_000)
      this.nativeDesktopModelOverrides.delete(this.nativeDesktopModelOverrides.keys().next().value!);
    return settings;
  }

  // Desktop read_thread may flatten async questions into an ordinary agentMessage.
  // Only the paired App Server supplies metadata. Never take it from the phone.
  private async latestQuestionContext(threadId: string, batch: QuestionBatch, native: boolean) {
    // Read-only evidence. History can trail an actively compacting desktop;
    // never use a read failure as a reason to re-dispatch a mutation.
    const page = await this.pages.readTurnsPage(threadId, null, 8, undefined, 8, 3500).catch(() => undefined);
    const history = page?.turns.slice(-8) ?? [];
    const context = inspectQuestions(threadId, batch, history, true);
    if (!native && this.desktopIpc?.hasOwner(threadId)) {
      const live = canonicalTurns(this.desktopIpc.getConversation(threadId) ?? {}).slice(-8)
        .map(raw => asRecord(raw)).filter((turn): turn is Record<string, unknown> => !!turn);
      const mirror = inspectQuestions(threadId, batch, live, true);
      if (mirror && batch.answers.every(answer => mirror.items.some(item => item.id === answer.itemId))) return mirror;
    }
    if (context && batch.answers.every(answer => context.items.some(item => item.id === answer.itemId))) return context;
    if (this.shared && this.canUseSharedThread(threadId)) {
      const shared = await this.readSharedThread(threadId).catch(() => undefined);
      this.checkDetachedTurn(threadId);
      if (shared?.thread.id === threadId) {
        const verified = inspectQuestions(threadId, batch, shared.turns, true);
        if (verified && batch.answers.every(answer => verified.items.some(item => item.id === answer.itemId))) return verified;
      }
    }
    if (native) return context; // Python still verifies every answer against the live turn.
    return inspectQuestions(threadId, batch, history);
  }

  private async submitNativeDesktopPrompt(threadId: string, text: string, messageId: string, uploadIds: string[], queued: boolean, question?: QuestionBatch) {
    const receipt = await this.turnSubmissions.submit(threadId, messageId, JSON.stringify(["native-desktop", queued, text, uploadIds, question?.turnId]), async () => {
      if (!queued && (this.nativeDesktopTurns.has(threadId) || this.desktopSync.hasPending(threadId)))
        throw new GatewayRequestError("desktop_turn_pending", "上次发送还在确认，请稍候。");
      if (!queued) this.nativeDesktopTurns.add(threadId);
      const pinned: string[] = [];
      let retainUploads = false;
      let submittedTurnId: string | undefined;
      try {
        const paths: string[] = [];
        for (const id of uploadIds) {
          if (!this.files) throw new Error("电脑未启用上传。");
          const upload = await this.files.getUpload(id);
          if (!this.files.pinUpload(id)) throw new Error("上传已过期，请重新选择文件。");
          pinned.push(id);
          paths.push(upload.path);
        }
        const prompt = paths.length
          ? `${text}\n\n手机上传到电脑的文件（请查看这些本地文件）：\n${paths.map(path => `- ${JSON.stringify(path)}`).join("\n")}`
          : text;
        if (prompt.length > 20_000) throw new Error("消息和文件路径合计过长，请缩短文字或减少文件。");
        if (queued) {
          const result = await this.runDesktopAction({
            action: "native-queue", threadId, prompt, codexBin: this.config.codexBin, codexHome: this.config.codexHome,
          });
          if (!result.queue_id) throw new DesktopActionError("桌面未返回排队回执，请核对桌面队列。", true);
          retainUploads = true;
          return { queueId: result.queue_id };
        }
        const selected = this.nativeDesktopModelOverrides.get(threadId);
        const result = await this.questionReceipts.submit(threadId, question, async () => {
          const questionContext = question ? await this.latestQuestionContext(threadId, question, true) : undefined;
          return this.runDesktopAction({ action: "native-send", threadId, prompt,
            ...(questionContext ? { questionContext } : {}),
            ...(question?.turnId ? { questionTurnId: question.turnId } : {}),
            ...(!question && selected ? { model: selected.model } : {}),
            ...(!question && selected?.effort ? { thinking: selected.effort } : {}) });
        });
        retainUploads = true;
        submittedTurnId = result.turn_id;
        this.nativeDesktopTurns.delete(threadId);
        if (!result.answered_active) this.desktopSync.submitted(threadId, result.previous_turn_id ?? null, result.turn_id);
        return { turn: { ...(result.turn_id ? { id: result.turn_id } : {}), ...(paths.length ? { submittedText: prompt } : {}) } };
      } catch (error) {
        if (!queued) this.nativeDesktopTurns.delete(threadId);
        if (error instanceof DesktopActionError && error.outcomeUnknown) {
          retainUploads = true;
          throw new GatewayRequestError("submission_state_unknown", queued
            ? "桌面未确认排队结果，请先核对桌面队列。"
            : "桌面未确认发送结果，请核对对话后再试。");
        }
        if (error instanceof DesktopActionError && isQuestionError(error.code)) throw questionError(error.code);
        if (error instanceof DesktopActionError && (error.code === "desktop_turn_active" || error.code === "desktop_state_unconfirmed")) {
          void this.refreshNativeSenderSnapshot(threadId);
          throw new GatewayRequestError(error.code, error.message);
        }
        throw error;
      } finally {
        if (retainUploads) {
          const retained = await Promise.allSettled(pinned.map(id => this.files!.commitUpload(id, threadId, submittedTurnId)));
          if (retained.some(item => item.status === "rejected" || !item.value)) console.warn("[files] could not retain a desktop upload");
        }
        for (const id of pinned) this.files?.releaseUpload(id);
      }
    });
    return receipt as { queueId?: string; turn?: Record<string, unknown> };
  }

  private useNativeDesktop(threadId: string) {
    return this.config.desktopOnly && (!this.desktopIpc?.ready || !this.desktopIpc.hasOwner(threadId));
  }

  private canUseSharedThread(threadId: string) {
    return this.useNativeDesktop(threadId) && !this.subscribedMobileThreads.has(threadId);
  }

  private checkDetachedTurn(threadId: string): void {
    if (this.detachedTurns.has(threadId))
      throw new GatewayRequestError("shared_detached", "原窗口已断开，只能停止原轮次。请重新连接后再操作。");
  }

  private observeSharedTurn(id: string, data: DesktopSnapshot | undefined) {
    if (!data || data.thread.id !== id) return;
    const turnId = data.thread.sharedTurnId;
    if (typeof turnId === "string" && turnId) this.sharedTurnIds.set(id, turnId);
    if (data.thread.sharedDetached === true && typeof turnId === "string") {
      this.detachedTurns.set(id, turnId);
      return;
    }
    const prior = this.sharedTurnIds.get(id);
    if (!prior) return;
    // A lost reader or an unfinished rollout can look like an interruption.
    // Only a live shared writer or a terminal record releases the restriction.
    if (turnId) this.detachedTurns.delete(id);
    else if (data.turns.some(turn => turn.id === prior &&
      (["completed", "failed", "cancelled", "canceled"].includes(String(turn.status))
        || (turn.status === "interrupted" && Number(turn.completedAt ?? turn.completedAtMs) > 0)))) {
      this.detachedTurns.delete(id);
      this.sharedTurnIds.delete(id);
    }
  }

  private async readSharedThread(id: string) {
    const snapshot = await this.shared?.read(id);
    this.observeSharedTurn(id, snapshot);
    return snapshot;
  }

  private async requireConnectedWriter(id: string) {
    if (!this.shared || !this.config.desktopOnly || isAntigravityThread(id) || this.subscribedMobileThreads.has(id)) return;
    await this.readSharedThread(id).catch(() => {
      throw new GatewayRequestError("shared_unconfirmed", "未能核实原窗口状态，请刷新对话再试。");
    });
    this.checkDetachedTurn(id);
  }

  private async readDesktopSnapshot(threadId: string, verifyOwnership = false) {
    if (this.shared && this.canUseSharedThread(threadId)) {
      const shared = await this.readSharedThread(threadId).catch(error => {
        if (verifyOwnership) throw error;
        return undefined;
      });
      if (shared) return shared;
    }
    const result = await this.runDesktopAction({ action: "native-read", threadId });
    const snapshot = nativeSnapshot(threadId, result.snapshot);
    this.observeSharedTurn(threadId, snapshot);
    return snapshot;
  }

  private async publishDesktopRead(threadId: string, data: DesktopSnapshot, complete: boolean, valid: () => boolean) {
    const { thread, turns } = data;
    const settings = this.nativeDesktopModelOverrides.get(threadId);
    const status = nativeSnapshotStatus(thread, turns);
    const stored = this.threadIndex.get(threadId) ?? (this.bridge.ready
      ? threadMetadataFromPayload(await this.bridge.request("thread/read", { threadId, includeTurns: false }, 3000).catch(() => undefined), threadId)
      : undefined);
    if (!valid()) return;
    const projection = this.projectOwnership({ ...stored, ...thread, turns, status, threadRuntimeStatus: status,
      name: thread.title ?? thread.name ?? stored?.name, mobileRuntimeActive: false,
      ...(settings ? { latestThreadSettings: { ...settings, mobileSendOnly: true } } : {}) });
    await this.trustDesktopAttachments(threadId, projection);
    if (!valid()) return;
    const summary = toThreadSummary(projection);
    if (complete) {
      void this.recordCompletion(threadId, turns.at(-1), summary);
      void this.refreshThreadDiff(threadId, true);
    }
    this.upsertThreadSummary(summary);
    for (const socket of this.transport.clients) {
      if (this.socketThreads.get(socket)?.has(threadId)) this.send(socket, { type: "thread", thread: { thread: projection } });
    }
  }

  private async refreshNativeSenderSnapshot(threadId: string) {
    try {
      const snapshot = asRecord((await this.runDesktopAction({ action: "native-read", threadId })).snapshot);
      const thread = asRecord(snapshot?.thread);
      const turns = snapshot?.turns;
      if (thread?.id !== threadId || !Array.isArray(turns) || this.nativeDesktopTurns.has(threadId) || this.archivedIds.has(threadId)) return;
      const status = nativeSnapshotStatus(thread, turns);
      this.upsertThreadStatus(threadId, status);
      this.broadcastThread(threadId, { type: "event", method: "thread/status/changed", params: { threadId, status } });
    } catch { /* The send rejection still preserves the draft. */ }
  }

  private async submitPreparedTurn(
    threadId: string,
    turnParams: Record<string, unknown>,
    deliveryMode: "auto" | "steer",
    question?: QuestionContext,
  ): Promise<unknown> {
    const clientUserMessageId = typeof turnParams.clientUserMessageId === "string" ? turnParams.clientUserMessageId : undefined;
    if (this.config.desktopOnly && this.mobileThreads.has(threadId)) {
      return this.turnSubmissions.submit(threadId, clientUserMessageId, JSON.stringify([deliveryMode, turnParams]), () =>
        this.withMobileThread(threadId, async () => {
          this.requireMobileOwner(threadId);
          if (this.archivedIds.has(threadId)) throw new GatewayRequestError("thread_archived", "请恢复这段已归档对话后再发送。");
          if (deliveryMode === "steer") return this.steerCurrentTurn(threadId, turnParams);
          this.mobileDispatch.requireReady();
          if (this.appServerTurns.isActive(threadId)) throw new GatewayRequestError("turn_active", "当前任务正在执行，请选择引导或排队。");
          await this.loadMobileThread(threadId);
          try {
            this.mobileDispatch.requireReady();
            const selected = this.mobileModelOverrides.get(threadId);
            const result = await this.bridge.request("turn/start", {
              ...turnParams, ...(selected ? { model: selected.model, effort: selected.effort ?? undefined } : {}),
            });
            this.mobileModelOverrides.delete(threadId);
            this.appServerTurns.started(threadId, result);
            return result;
          } catch (error) {
            this.scheduleMobileThreadRelease(threadId);
            throw error;
          }
        }));
    }
    const desktopOwned = this.desktopIpc?.hasOwner(threadId) === true;
    const result = await this.turnSubmissions.submit(threadId, clientUserMessageId, JSON.stringify(turnParams), async () => {
      if (this.config.desktopOnly && (!desktopOwned || !this.desktopIpc?.hasOwner(threadId))) throw new Error("桌面对话已断开，请重新打开。");
      if (question && desktopOwned && this.desktopIpc) {
        const conversation = this.desktopIpc.getConversation(threadId);
        const latest = asRecord(canonicalTurns(conversation ?? {}).at(-1));
        const id = latest?.id ?? latest?.turnId;
        if (typeof id !== "string") throw questionError();
        if (id !== question.turnId && !question.compactionTurnIds?.includes(id)) throw questionError("question_expired");
        if (conversationIsActive(conversation)) {
          if (id !== question.turnId) throw questionError();
          return this.steerCurrentTurn(threadId, { ...turnParams, expectedTurnId: question.turnId });
        }
        if (deliveryMode === "steer") throw questionError();
        try { return await this.desktopIpc.startTurn(threadId, turnParams); }
        catch (error) {
          if (isUncertainDesktopSubmissionError(error))
            throw new GatewayRequestError("submission_state_unknown", "未收到桌面回答回执，请核对对话，不要重复发送。");
          throw error;
        }
      }
      if (deliveryMode === "steer") return this.steerCurrentTurn(threadId, turnParams);
      if (!desktopOwned) {
        this.mobileDispatch.requireReady();
        return this.bridge.request("turn/start", turnParams);
      }
      try {
        return await this.desktopIpc.steerTurn(threadId, turnParams);
      } catch (error) {
        if (isExplicitInactiveSteerError(error)) return this.desktopIpc.startTurn(threadId, turnParams);
        if (isUncertainDesktopSubmissionError(error)) {
          throw new GatewayRequestError(
            "submission_state_unknown",
            "提交结果不确定：Desktop IPC 未确认响应。为避免重复消息，未自动新建 turn；请刷新任务历史确认。",
          );
        }
        throw error;
      }
    });
    if (deliveryMode !== "steer" && !desktopOwned) this.appServerTurns.started(threadId, result);
    return result;
  }

  private async steerCurrentTurn(threadId: string, turnParams: Record<string, unknown>): Promise<unknown> {
    if (!this.mobileThreads.has(threadId) && this.desktopIpc?.hasOwner(threadId)) {
      if (turnParams.expectedTurnId && turnParams.expectedTurnId !== activeConversationTurnId(this.desktopIpc.getConversation(threadId)))
        throw new GatewayRequestError("no_active_turn", "当前轮已切换，请核对后再引导。");
      try {
        return await this.desktopIpc.steerTurn(threadId, turnParams);
      } catch (error) {
        if (isExplicitInactiveSteerError(error)) throw new GatewayRequestError("no_active_turn", "当前 turn 已结束，无法引导；请选择普通发送或排队下一轮。");
        if (isUncertainDesktopSubmissionError(error)) {
          throw new GatewayRequestError("submission_state_unknown", "引导结果不确定：Desktop IPC 未确认响应。请刷新任务历史确认，避免重复发送。");
        }
        throw error;
      }
    }
    const expectedTurnId = this.appServerTurns.currentId(threadId);
    if (!expectedTurnId) throw new GatewayRequestError("no_active_turn", "尚未确认当前 turnId，无法安全引导。");
    if (turnParams.expectedTurnId && turnParams.expectedTurnId !== expectedTurnId)
      throw new GatewayRequestError("no_active_turn", "当前轮已切换，请核对后再引导。");
    return this.bridge.request("turn/steer", {
      threadId,
      clientUserMessageId: turnParams.clientUserMessageId,
      input: turnParams.input,
      expectedTurnId,
    });
  }

  currentTurnForPowerHold(threadId: string): string | undefined {
    if (isAntigravityThread(threadId)) return this.antigravity?.currentTurn(threadId);
    const desktopTurn = this.desktopIpc?.hasOwner(threadId)
      ? activeConversationTurnId(this.desktopIpc.getConversation(threadId))
      : null;
    return desktopTurn ?? this.appServerTurns.currentId(threadId);
  }

  turnFinishedForPowerHold(threadId: string, turnId: string): boolean {
    if (isAntigravityThread(threadId)) return this.antigravity?.currentTurn(threadId) !== turnId;
    if (this.appServerTurns.completedId(threadId) === turnId) return true;
    const conversation = this.desktopIpc?.getConversation(threadId);
    return Array.isArray(conversation?.turns) && conversation.turns.some(value => {
      const turn = asRecord(value);
      const status = String(turn?.status ?? "").toLowerCase();
      return (turn?.id ?? turn?.turnId) === turnId && ["completed", "failed", "interrupted", "cancelled", "canceled"].includes(status);
    });
  }

  private upsertThreadStatus(threadId: string, status: unknown): void {
    const change = this.threadIndex.patch(threadId, { status });
    if (change) this.broadcast({ type: "threads.delta", baseVersion: change.version - 1, version: change.version,
      upserts: this.membership.withMembership(change.upserts), removedIds: [] });
  }

  private isThreadActive(threadId: string): boolean {
    if (this.appServerTurns.isActive(threadId) || this.desktopSync.active(threadId)) return true;
    return this.desktopIpc?.hasOwner(threadId) === true && conversationIsActive(this.desktopIpc.getConversation(threadId));
  }

  private mergedThreadStatus(threadId: string, fallback: unknown): unknown {
    const appServerStatus = this.appServerTurns.status(threadId);
    const desktopThread = this.desktopThreads.get(threadId);
    const desktopStatus = desktopThread?.threadRuntimeStatus ?? desktopThread?.status;
    const appServerActive = this.appServerTurns.isActive(threadId);
    const desktopActive = conversationIsActive(desktopThread) || this.desktopSync.active(threadId);
    if (statusType(fallback) === "quotalimited" || (!appServerActive && this.appServerTurns.hasQuotaFailure(threadId))) return { type: "quotaLimited" };
    if (appServerActive || desktopActive) {
      return {
        type: "active",
        activeFlags: [...new Set([
          ...activeFlags(appServerStatus),
          ...activeFlags(desktopStatus),
        ])],
      };
    }
    if (isLoadedStatus(appServerStatus)) return appServerStatus;
    if (isLoadedStatus(desktopStatus)) return desktopStatus;
    return appServerStatus ?? desktopStatus ?? fallback;
  }

  private projectThreadRuntimeStatus(thread: Record<string, unknown>): Record<string, unknown> {
    const threadId = String(thread.id ?? "");
    const status = this.mergedThreadStatus(threadId, nativeSnapshotStatus(thread, canonicalTurns(thread)));
    const settings = this.mobileModelOverrides.get(threadId);
    return { ...thread, status, threadRuntimeStatus: status,
      ...(settings ? { latestThreadSettings: { ...asRecord(thread.latestThreadSettings), ...settings } } : {}) };
  }

  private scheduleQueueDrain(threadId: string, explicit = false): void {
    // Background events may continue a queue only on our existing writer.
    if (this.config.desktopOnly && !explicit && !this.subscribedMobileThreads.has(threadId)) return;
    if (this.hostUpdating || this.mobileDispatch.blocked || !this.promptQueue || this.queueDrains.has(threadId)) return;
    const drain = Promise.resolve().then(() => this.drainPromptQueue(threadId, explicit)).catch((error) => {
      console.warn("[prompt-queue] drain", threadId, error);
    }).finally(() => {
      this.queueDrains.delete(threadId);
    });
    this.queueDrains.set(threadId, drain);
  }

  private async drainPromptQueue(threadId: string, explicit: boolean): Promise<void> {
    if (this.config.desktopOnly && (!this.mobileThreads.has(threadId)
      || (!explicit && !this.subscribedMobileThreads.has(threadId)))) return;
    if (!this.promptQueue || this.hostUpdating || this.mobileDispatch.blocked || this.isThreadActive(threadId)) return;
    // Strict single-owner rule: Desktop native queue and Host queue cannot share
    // an atomic lock. Never auto-start while Desktop owns the conversation.
    if (this.desktopIpc?.hasOwner(threadId)) {
      if (this.config.desktopOnly) await this.pausePromptQueue(threadId, "桌面已打开这段对话，手机队列已暂停。");
      return;
    }
    const item = await this.promptQueue.claimNext(threadId);
    if (!item) return;
    this.broadcastQueue(threadId);
    await this.deliverClaimedQueueItem(item, "queue", explicit);
  }

  private async deliverClaimedQueueItem(item: StoredPromptQueueItem, mode: "queue" | "promote", explicit = true): Promise<unknown> {
    if (!this.promptQueue) throw new GatewayRequestError("queue_unavailable", "提示词队列未启用。");
    try {
      if (this.config.desktopOnly) {
        this.requireMobileOwner(item.threadId);
        if (!explicit && !this.subscribedMobileThreads.has(item.threadId))
          throw new GatewayRequestError("desktop_owns_thread", "手机已释放这段对话，请手动恢复队列。");
      }
      if (mode === "queue" && this.isThreadActive(item.threadId)) {
        await this.promptQueue.requeue(item.id, "检测到新的活动 turn，继续等待下一轮，未创建竞争 turn。");
        this.broadcastQueue(item.threadId);
        return {};
      }
      const result = mode === "queue"
        ? await this.startQueuedTurn(item.threadId, item.turnParams)
        : this.isThreadActive(item.threadId)
          ? await this.submitPreparedTurn(item.threadId, item.turnParams, "steer")
          : await this.startQueuedTurn(item.threadId, item.turnParams);
      await this.promptQueue.complete(item.id);
      await Promise.all(item.uploadIds.map((uploadId) => this.files?.commitUpload(uploadId, item.threadId, attachmentTurnId(result))));
      this.broadcastQueue(item.threadId);
      return result;
    } catch (error) {
      if (error instanceof GatewayRequestError && (error.code === "account_unverified"
        || error.code === "desktop_owns_thread" || (mode === "queue" && error.code === "queue_turn_active"))) {
        await this.promptQueue.requeue(item.id, error.message);
        if (error.code === "desktop_owns_thread") await this.promptQueue.pauseThread(item.threadId, error.message);
        this.broadcastQueue(item.threadId);
        if (mode === "promote") throw error;
        return {};
      }
      const uncertain = error instanceof GatewayRequestError && error.code === "submission_state_unknown";
      await this.promptQueue.fail(item.id, error instanceof Error ? error.message : String(error), uncertain);
      this.broadcastQueue(item.threadId);
      throw error;
    }
  }

  private async startQueuedTurn(threadId: string, turnParams: Record<string, unknown>): Promise<unknown> {
    if (await this.isMobileThread(threadId)) return this.submitPreparedTurn(threadId, turnParams, "auto");
    if (this.config.desktopOnly) throw new GatewayRequestError("desktop_owns_thread", "该对话已由桌面管理，手机队列不会自动启动。");
    this.mobileDispatch.requireReady();
    await this.ensureDesktopOwner(threadId);
    if (this.isThreadActive(threadId)) throw new GatewayRequestError("queue_turn_active", "检测到新的活动 turn，队列继续等待，未创建竞争 turn。");
    const clientUserMessageId = typeof turnParams.clientUserMessageId === "string" ? turnParams.clientUserMessageId : undefined;
    const desktopOwned = this.desktopIpc?.hasOwner(threadId) === true;
    const result = await this.turnSubmissions.submit(threadId, clientUserMessageId, JSON.stringify(turnParams), async () => {
      this.mobileDispatch.requireReady();
      try {
        return desktopOwned
          ? await this.desktopIpc!.startTurn(threadId, turnParams)
          : await this.bridge.request("turn/start", turnParams);
      } catch (error) {
        if (isUncertainDesktopSubmissionError(error)) {
          throw new GatewayRequestError("submission_state_unknown", "排队提示词的启动结果不确定；已暂停自动重试，请刷新历史确认。");
        }
        throw error;
      }
    });
    if (!desktopOwned) this.appServerTurns.started(threadId, result);
    return result;
  }

  private async pausePromptQueue(threadId: string, reason: string): Promise<void> {
    if (!this.promptQueue) return;
    if (await this.promptQueue.pauseThread(threadId, reason)) this.broadcastQueue(threadId);
  }

  private async trustDesktopAttachments(threadId: string, thread: Record<string, unknown>): Promise<void> {
    if (!this.files) return;
    this.files.assistantImages?.rememberTurns(threadId, canonicalTurns(thread));
    const paths = desktopAttachmentPaths(thread);
    await Promise.all(paths.map(async (path) => {
      try {
        await this.files!.trustDesktopAttachment(path);
      } catch (error) {
        console.warn("[desktop-attachment]", path, error instanceof Error ? error.message : error);
      }
    }));
  }

  private releaseQueueUploads(item: StoredPromptQueueItem): void {
    for (const uploadId of item.uploadIds) this.files?.releaseUpload(uploadId);
  }

  private broadcastQueue(threadId: string): void {
    if (this.promptQueue) this.broadcast({ type: "prompt.queue.updated", threadId, items: this.promptQueue.list(threadId) });
  }

  // Desktop IPC can miss either transition. A missing row on a recent page is
  // never evidence of an archive. Only accept a matching persisted session path.
  private async persistedThreads(archived: boolean, deadline: number) {
    const rows = new Map<string, Record<string, unknown>>();
    const seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return;
      const page = await this.bridge.request("thread/list", {
        useStateDbOnly: true, archived, sourceKinds: THREAD_SOURCE_KINDS,
        sortKey: "updated_at", sortDirection: "desc", limit: 100, cursor,
      }, remaining) as ThreadListResult;
      if (!Array.isArray(page?.data)) return;
      for (const row of page.data) {
        if (typeof row.id !== "string" || !row.id || typeof row.path !== "string") continue;
        const path = row.path.replaceAll("\\", "/");
        const archivedPath = /\/archived_sessions\/[^/]+$/.test(path);
        if (archived ? archivedPath : !archivedPath && path.includes("/sessions/")) {
          rows.set(row.id, row);
        }
      }
      cursor = page.nextCursor ?? null;
      if (cursor && (typeof cursor !== "string" || seen.has(cursor))) return;
      if (cursor) seen.add(cursor);
    } while (cursor);
    return rows;
  }

  private async reconcileDesktopArchives(): Promise<void> {
    if (!this.config.desktopOnly || !this.bridge.ready || !this.threadIndex.isInitialized || this.accountSwitching) return;
    const epoch = this.codexReadCheckEpoch;
    return this.archiveScan ??= (async () => {
      const revision = this.archiveRevision;
      const deadline = Date.now() + 4000;
      const archived = await this.persistedThreads(true, deadline);
      if (!archived) return false;
      const missing = [...this.archivedIds].filter(id => !archived.has(id));
      // Verify a restore independently before releasing the archive guard.
      const restored = missing.length ? await this.persistedThreads(false, deadline) : undefined;
      if (epoch !== this.codexReadCheckEpoch || revision !== this.archiveRevision || this.accountSwitching) return;

      for (const id of archived.keys()) {
        if (this.archivedIds.has(id) || this.changingArchive.has(id) || isAntigravityThread(id)
            || this.mobileOperations.has(id) || this.isThreadActive(id) || this.mobileThreadBusy(id)
            || this.desktopSync.hasPending(id) || statusType(this.threadIndex.get(id)?.status) === "active"
            || this.nativeDesktopTurns.has(id) || this.desktopQueuedFollowUps.get(id)
            || this.promptQueue?.list(id).some(item => ["queued", "sending", "paused", "uncertain"].includes(item.status))) continue;
        if (this.threadIndex.get(id) || this.desktopThreads.has(id)) this.markArchived(id);
        else this.archivedIds.add(id);
      }
      for (const id of missing) {
        const row = restored?.get(id);
        if (!row || this.changingArchive.has(id)) continue;
        this.markUnarchived(id);
        this.rememberThreadSource(row);
        const summary = toThreadSummary(row);
        this.upsertThreadSummary({ ...summary, status: this.mergedThreadStatus(id, summary.status) });
      }
      return !missing.length || !!restored;
    })().catch(() => false).then(ok => {
      if (ok === undefined || epoch !== this.codexReadCheckEpoch || this.accountSwitching) return;
      this.archiveCheck = { at: Date.now(), state: ok ? "ok" : "unavailable" };
      this.publishCodexCompatibility();
    }).finally(() => { this.archiveScan = undefined; });
  }

  private markUnarchived(threadId: string): void {
    this.archiveRevision++;
    this.archivedIds.delete(threadId);
  }

  private markArchived(threadId: string): void {
    this.archiveRevision++;
    this.desktopSync.forget(threadId);
    this.archivedIds.add(threadId);
    for (const socket of this.transport.clients) this.socketThreads.get(socket)?.delete(threadId);
    this.desktopThreads.delete(threadId);
    const change = this.threadIndex.remove(threadId);
    if (change) this.broadcast({ type: "threads.delta", baseVersion: change.version - 1, version: change.version, upserts: [], removedIds: [threadId] });
  }

  // Desktop-created chats can have a name and preview but no first user message.
  // The normal list skips these. Keep its richer parent/agent metadata for all
  // existing rows, and verify each missing ID without opening or resuming it.
  private async addDesktopChats(data: Record<string, unknown>[], recent = false) {
    if (!this.config.desktopOnly) return;
    const known = new Set(data.map(row => row.id));
    const seen = new Set<string>();
    let cursor: string | null | undefined;
    do {
      const page = await this.bridge.request("thread/list", {
        useStateDbOnly: true, archived: false, sourceKinds: ["vscode", "appServer", "cli"],
        sortKey: "updated_at", sortDirection: "desc", limit: recent ? 24 : 100, cursor: cursor ?? null,
      }, 3000).catch(() => undefined) as ThreadListResult | undefined;
      if (!Array.isArray(page?.data)) return; // Older hosts may not support indexed listings.
      const missing: string[] = [];
      for (const row of page.data) {
        const id = row.id;
        if (typeof id !== "string" || !id || known.has(id) || this.archivedIds.has(id)) continue;
        known.add(id);
        const current = recent && this.threadIndex.get(id);
        if (current && typeof row.updatedAt === "number" && current.updatedAt >= row.updatedAt && current.name === row.name) continue;
        missing.push(id);
      }
      for (let i = 0; i < missing.length; i += 8) {
        const verified = await Promise.all(missing.slice(i, i + 8).map(async threadId => {
          const reply = await this.bridge.request("thread/read", { threadId, includeTurns: false }, 2500).catch(() => undefined);
          const thread = asRecord(asRecord(reply)?.thread);
          if (thread?.id === threadId && thread.threadSource === "agent_created_thread" &&
              !thread.parentThreadId && !thread.attachedToThreadId && !thread.archived) return thread;
        }));
        for (const thread of verified) if (thread) data.push(thread);
      }
      cursor = page.nextCursor;
      if (recent || !cursor || seen.has(cursor)) return;
      seen.add(cursor);
    } while (cursor);
  }

  private async ensureThreadIndex(): Promise<void> {
    await this.membership.refreshProjectMembership();
    if (this.threadIndex.isInitialized) {
      const ttl = this.threadIndex.snapshot().length === 0
        ? EMPTY_THREAD_INDEX_TTL_MS
        : THREAD_INDEX_TTL_MS;
      if (Date.now() - this.threadIndexLoadedAt < ttl) return;
    }
    if (this.threadIndexLoad) return this.threadIndexLoad;
    this.threadIndexLoad = (async () => {
      const data: Array<Record<string, unknown>> = [];
      const seenCursors = new Set<string>();
      let cursor: string | null | undefined;
      do {
        const result = (await this.bridge.request("thread/list", {
          limit: 100,
          ...(cursor ? { cursor } : {}),
          sortKey: "updated_at",
          sortDirection: "desc",
          sourceKinds: THREAD_SOURCE_KINDS,
        })) as ThreadListResult;
        data.push(...(result.data ?? []));
        cursor = result.nextCursor;
        if (cursor && seenCursors.has(cursor)) throw new Error("Codex returned a repeated thread-list cursor.");
        if (cursor) seenCursors.add(cursor);
      } while (cursor);
      await this.addDesktopChats(data);
      // The index can omit threadSource. Resolve standalone workspaces through
      // persisted thread metadata before publishing the list, without resuming them.
      const standalone = data.filter(thread => typeof thread.id === "string" && typeof thread.cwd === "string"
        && !thread.threadSource && /[\\/]mobile-workspaces[\\/][\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}[\\/]?$/i.test(thread.cwd));
      for (let index = 0; index < standalone.length; index += 8) {
        await Promise.all(standalone.slice(index, index + 8).map(thread => this.isMobileThread(String(thread.id))));
      }
      const byId = new Map(data.map((thread) => {
        this.rememberThreadSource(thread);
        const summary = toThreadSummary(thread);
        return [summary.id, summary] as const;
      }));
      for (const desktopThread of this.desktopThreads.values()) {
        const summary = toThreadSummary(desktopThread);
        if (summary.id) byId.set(summary.id, summary);
      }
      for (const thread of this.antigravity?.list() ?? []) byId.set(thread.id, thread);
      await this.membership.refreshProjectMembership();
      this.threadIndex.replace(this.membership.withMembership([...byId.values()].filter(thread => !this.archivedIds.has(thread.id))
        .map(thread => this.projectSummary(thread))).map((thread) => ({
        ...thread,
        status: this.mergedThreadStatus(thread.id, thread.status),
      })));
      this.threadIndexLoadedAt = Date.now();
      for (const thread of this.threadIndex.snapshot()) {
        if (isAbsoluteHostPath(thread.cwd)) this.threadCwds.set(thread.id, thread.cwd);
      }
    })().finally(() => {
      this.threadIndexLoad = null;
    });
    return this.threadIndexLoad;
  }

  private async syncThreads(socket: WebSocket, requestId?: string, knownVersion?: number): Promise<void> {
    await this.ensureThreadIndex();
    await this.reconcileDesktopArchives();
    if (typeof knownVersion === "number") {
      const delta = this.threadIndex.deltaAfter(knownVersion);
      if (delta) {
        this.send(socket, {
          type: "threads.delta",
          requestId,
          desktopProjectMap: this.membership.catalog,
          baseVersion: knownVersion,
          version: delta.version,
          upserts: this.membership.withMembership(delta.upserts),
          removedIds: delta.removedIds,
        });
        return;
      }
    }
    this.send(socket, {
      type: "threads.snapshot",
      requestId,
      desktopProjectMap: this.membership.catalog,
      version: this.threadIndex.currentVersion,
      threads: this.membership.withMembership(this.threadIndex.snapshot()),
    });
  }

  private async listThreads(
    socket: WebSocket,
    requestId?: string,
    requestedLimit?: number,
  ): Promise<void> {
    await this.ensureThreadIndex();
    await this.reconcileDesktopArchives();
    const limit = requestedLimit == null ? undefined : Math.max(requestedLimit, 1);
    this.send(socket, {
      type: "threads",
      requestId,
      desktopProjectMap: this.membership.catalog,
      threads: this.membership.withMembership(this.threadIndex.snapshot().slice(0, limit)),
      nextCursor: null,
    });
  }

  private projectSummary(summary: ThreadSummary): ThreadSummary {
    return this.sharedTurnIds.has(summary.id) || this.handedOff(summary.id) ? { ...summary, mobileManaged: false } : summary;
  }

  private upsertThreadSummary(summary: ThreadSummary): void {
    if (!summary.id || this.archivedIds.has(summary.id)) return;
    summary = this.projectSummary(summary);
    if (isAbsoluteHostPath(summary.cwd)) this.threadCwds.set(summary.id, summary.cwd);
    if (summary.mobileManaged && summary.projectless === true) this.mobileProjectlessIds.add(summary.id);
    const change = this.threadIndex.upsert(this.membership.withMembership([summary])[0]!);
    if (!change) return;
    this.broadcast({
      type: "threads.delta",
      baseVersion: change.version - 1,
      version: change.version,
      upserts: this.membership.withMembership(change.upserts),
      removedIds: change.removedIds,
    });
  }

  private publishThreadName(threadId: string, name: string | null): void {
    const desktop = this.desktopThreads.get(threadId);
    if (desktop) this.desktopThreads.set(threadId, { ...desktop, name, title: name });
    const change = this.threadIndex.patch(threadId, { name });
    if (change) this.broadcast({ type: "threads.delta", baseVersion: change.version - 1, version: change.version,
      upserts: this.membership.withMembership(change.upserts), removedIds: [] });
  }

  private async publishStartedThread(params: Record<string, unknown>): Promise<void> {
    const thread = asRecord(params.thread);
    if (!thread || typeof thread.id !== "string") return;
    if (!isMobileThreadSource(thread.threadSource) && !this.membership.isProjectless(thread.id)) {
      // The Desktop event can arrive before it persists the new thread's project assignment.
      await new Promise(resolve => setTimeout(resolve, 350));
    }
    await this.membership.refreshProjectMembership();
    if (this.archivedIds.has(thread.id)) return;
    this.updateThreadIndexFromNotification("thread/started", params);
    const [summary] = this.membership.withMembership([toThreadSummary(thread)]);
    this.broadcast({ type: "event", method: "thread/started", params: {
      ...params, thread: { ...this.projectOwnership(thread), projectless: summary?.projectless, projectLabel: summary?.projectLabel,
        projectId: summary?.projectId, projectRoot: summary?.projectRoot },
    } });
  }

  private updateThreadIndexFromNotification(method: string, params: Record<string, unknown> | null): void {
    if (!params) return;
    const nestedThread = asRecord(params.thread);
    if (method === "thread/started" && nestedThread) {
      this.rememberThreadSource(nestedThread);
      const summary = toThreadSummary(nestedThread);
      this.upsertThreadSummary({ ...summary, status: this.mergedThreadStatus(summary.id, summary.status) });
      return;
    }
    const threadId = typeof params.threadId === "string" ? params.threadId : undefined;
    if (!threadId) return;
    if (method === "thread/name/updated") {
      this.publishThreadName(threadId, typeof params.threadName === "string" ? params.threadName : null);
      return;
    }
    if (method === "thread/archived") {
      this.markArchived(threadId);
      return;
    }
    if (method === "thread/unarchived") {
      this.markUnarchived(threadId);
      this.threadIndexLoadedAt = 0;
      if (!this.changingArchive.has(threadId) && this.transport.clients.size) {
        void this.refreshThreadIndexBroadcast().catch(() => { /* Retry on the next list sync. */ });
      }
      return;
    }
    if (method === "thread/deleted") {
      const change = this.threadIndex.remove(threadId);
      if (change) this.broadcast({ type: "threads.delta", baseVersion: change.version - 1, version: change.version, upserts: [], removedIds: [threadId] });
      return;
    }
    const updatedAt = Math.floor(Date.now() / 1_000);
    const patch: Partial<ThreadSummary> = { updatedAt };
    if (method === "thread/status/changed") patch.status = this.mergedThreadStatus(threadId, params.status);
    else if (method === "turn/started") patch.status = { type: "active", activeFlags: [] };
    else if (method === "turn/completed") patch.status = this.mergedThreadStatus(threadId, { type: "idle" });
    else return;
    const change = this.threadIndex.patch(threadId, patch);
    if (change) this.broadcast({ type: "threads.delta", baseVersion: change.version - 1, version: change.version, upserts: this.membership.withMembership(change.upserts), removedIds: [] });
  }

  private async openThreadPage(
    socket: WebSocket,
    threadId: string,
    requestId?: string,
    requestedLimit?: number,
    knownTurnIds?: string[],
  ): Promise<void> {
    const limit = boundedHistoryLimit(requestedLimit);
    let mobile = await this.isMobileThread(threadId);
    const desktopThread = !this.subscribedMobileThreads.has(threadId) && this.desktopIpc?.ready
      ? await this.desktopIpc.openConversation(threadId, "local", 2_500, false)
      : null;
    let metadataPayload: unknown;
    let liveTurns: unknown[] = [];
    let nativeRead: DesktopSnapshot | undefined;
    if (desktopThread && this.desktopIpc?.hasOwner(threadId)) {
      this.desktopThreads.set(threadId, desktopThread);
      const projected = projectDesktopLiveThread(desktopThread);
      liveTurns = canonicalTurns(projected);
      if (this.config.desktopOnly) {
        const settings = await this.desktopIpc.readModelSettings(threadId).catch(() => null);
        if (settings) projected.latestThreadSettings = { ...asRecord(projected.latestThreadSettings), ...settings };
      }
      metadataPayload = { thread: projected };
    } else {
      if (this.config.desktopOnly && !this.subscribedMobileThreads.has(threadId) && !this.desktopIpc?.hasOwner(threadId)) {
        nativeRead = await this.readDesktopSnapshot(threadId).catch(() => undefined);
      }
      metadataPayload = await this.bridge.request("thread/read", { threadId, includeTurns: false }, nativeRead ? 3500 : undefined)
        .catch(error => {
          if (!nativeRead) throw error;
          return { thread: nativeRead.thread };
        });
      if (nativeRead) {
        const stored = asRecord(asRecord(metadataPayload)?.thread);
        metadataPayload = { thread: { ...stored, ...nativeRead.thread, threadRuntimeStatus: nativeRead.thread.status } };
        liveTurns = nativeRead.turns;
      }
    }
    this.rememberThreadCwd(threadId, metadataPayload);
    // Older clients report a turn as known as soon as they have any item from it.
    // Replay the newest turns so a reconnect can recover a missed final response.
    const page = await this.pages.readTurnsPage(threadId, null, limit, knownTurnIds, RECENT_TURNS_TO_REPLAY, liveTurns.length ? 5000 : undefined, true)
      .catch(error => {
        if (!liveTurns.length) throw error;
        return { turns: [], cachedTurns: [], history: undefined };
      });
    const metadata = this.projectOwnership(threadMetadataFromPayload(metadataPayload, threadId));
    if (metadata.sharedTurnId || this.sharedTurnIds.has(threadId) || this.handedOff(threadId)) mobile = false;
    await this.membership.refreshProjectMembership();
    if (metadata.threadSource === MOBILE_PROJECTLESS_SOURCE) this.mobileProjectlessIds.add(threadId);
    const nativeSettings = !mobile && this.useNativeDesktop(threadId) ? this.nativeDesktopModelOverrides.get(threadId) : undefined;
    const managedSettings = mobile ? this.mobileModelOverrides.get(threadId) : undefined;
    if (nativeSettings || managedSettings) {
      metadata.latestThreadSettings = { ...asRecord(metadata.latestThreadSettings), ...nativeSettings, ...managedSettings,
        ...(nativeSettings ? { mobileSendOnly: true } : {}) };
    }
    if (mobile) {
      const activeTurn = this.appServerTurns.currentId(threadId);
      metadata.mobileManaged = true;
      metadata.mobileRuntimeActive = Boolean(activeTurn);
      metadata.mobileActiveTurnId = activeTurn;
    }
    const turns = mergeTurns(page.turns, liveTurns);
    const last = turns.at(-1);
    if (this.config.desktopOnly && !mobile && !liveTurns.length && last?.status === "interrupted"
      && !(Number(last.completedAt ?? last.completedAtMs) > 0) && statusType(metadata.status) === "notloaded") {
      // A persisted, still-running turn has no terminal timestamp in a second App Server.
      last.status = this.desktopSync.active(threadId) ? "inProgress" : "unknown";
    }
    if (this.archivedIds.has(threadId)) throw new Error("这段对话已归档，可在已归档列表中恢复。");
    if (nativeRead && this.desktopIpc?.hasOwner(threadId)) {
      await this.restoreDesktopSubscription(socket, threadId);
      return;
    }
    const start = this.recentMobileStarts.get(threadId);
    if (start) {
      if (turns.some(turn => turn.id === start.turn.id) || start.expiresAt <= Date.now()) this.recentMobileStarts.delete(threadId);
      else if (turns.length === 0) throw new GatewayRequestError("mobile_history_pending", "新对话历史正在写入。");
    }
    const [membership] = this.membership.withMembership([toThreadSummary(metadata)]);
    const status = nativeSnapshotStatus(metadata, turns);
    const thread = { ...metadata, turns, status, threadRuntimeStatus: status, projectless: membership?.projectless, projectLabel: membership?.projectLabel,
        projectId: membership?.projectId, projectRoot: membership?.projectRoot };
    await this.trustDesktopAttachments(threadId, { turns: [...turns, ...page.cachedTurns] });
    this.pages.replayCachedItems(socket, threadId, page.cachedTurns);
    const summary = toThreadSummary(thread);
    this.upsertThreadSummary({ ...summary, status: this.mergedThreadStatus(threadId, summary.status) });
    this.send(socket, {
      type: "thread",
      requestId,
      thread: { thread },
      history: page.history,
    });
    this.desktopSync.opened(threadId, metadata.path, nativeRead);
  }

  private async sendThreadHistoryPage(
    socket: WebSocket,
    threadId: string,
    requestId?: string,
    cursor?: string | null,
    requestedLimit?: number,
    knownTurnIds?: string[],
  ): Promise<void> {
    const page = await this.pages.readTurnsPage(threadId, cursor ?? null, boundedHistoryLimit(requestedLimit), knownTurnIds, 0, undefined, true);
    await this.trustDesktopAttachments(threadId, { turns: [...page.turns, ...page.cachedTurns] });
    this.pages.replayCachedItems(socket, threadId, page.cachedTurns);
    this.send(socket, {
      type: "thread.history",
      requestId,
      threadId,
      turns: page.turns,
      history: page.history,
    });
  }

  async isInboxAttachmentInUse(path: string): Promise<boolean> {
    if (this.antigravity?.attachmentInUse(path)) return true;
    const active = new Set([...this.appServerTurns.trackedThreads(), ...this.desktopThreads.keys(), ...this.nativeDesktopTurns.keys(), ...this.desktopSync.activeIds()]);
    const matches = await Promise.all([...active].filter(id => this.isThreadActive(id) || this.nativeDesktopTurns.has(id) || this.desktopSync.hasPending(id) ||
      conversationIsActive(this.desktopThreads.get(id))).map(async id => {
      const history = await this.pages.readTurnsPage(id, null, 1).catch(() => null);
      return history?.turns.some(turn => !isFinishedAttachmentTurn(turn) && turnReferencesAttachment(turn, path));
    }));
    return matches.some(Boolean) || this.promptQueue?.protectedFilePaths().has(path) === true;
  }

  async cleanupCompletedAttachments(): Promise<void> {
    if (!this.files || this.cleaningAttachments) return;
    this.cleaningAttachments = true;
    try {
      const pending = await this.files.pendingAttachmentCleanup();
      for (const threadId of new Set(pending.map(file => file.threadId))) {
        if (isAntigravityThread(threadId)) {
          for (const file of pending.filter(file => file.threadId === threadId)) {
            if (!file.turnId || !this.antigravity?.finishedTurn(threadId, file.turnId) ||
                this.antigravity.attachmentInUse(file.path)) continue;
            await this.files.deleteCompletedAttachment(file, this.promptQueue?.protectedFilePaths() ?? new Set());
          }
          continue;
        }
        if (!this.bridge.ready) continue;
        const history = await this.pages.readTurnsPage(threadId, null, 50).catch(() => null);
        if (!history) continue;
        for (const file of pending.filter(file => file.threadId === threadId)) {
          if (!history.turns.some(turn => completedAttachmentTurn(turn, file))) continue;
          await this.files.deleteCompletedAttachment(file, this.promptQueue?.protectedFilePaths() ?? new Set());
        }
      }
    } finally {
      this.cleaningAttachments = false;
    }
  }

  private rememberThreadCwd(threadId: string, payload: unknown): void {
    const outer = asRecord(payload);
    const thread = asRecord(outer?.thread) ?? outer;
    if (typeof thread?.cwd === "string" && isAbsoluteHostPath(thread.cwd))
      this.threadCwds.set(threadId, thread.cwd);
  }

  private permissionCwd(
    threadId: string,
    mode:
      "auto" | "granular" | "read-only" | "guardian-approvals" | "full-access",
  ): string | undefined {
    if (mode === "read-only" || mode === "full-access") return undefined;
    const desktopCwd = this.desktopThreads.get(threadId)?.cwd;
    const cwd =
      typeof desktopCwd === "string"
        ? desktopCwd
        : this.threadCwds.get(threadId);
    if (!cwd || !isAbsoluteHostPath(cwd))
      throw new Error(
        "Task working directory is unavailable; refusing to widen workspace permissions.",
      );
    return cwd;
  }

  private syncDesktopApprovals(
    threadId: string,
    thread: Record<string, unknown>,
  ): void {
    const activeKeys = new Set<number | string>();
    const requests = Array.isArray(thread.requests) ? thread.requests : [];
    for (const value of requests) {
      const request = asRecord(value);
      if (!request || !isApprovalMethod(String(request.method ?? ""))) continue;
      const originalId =
        typeof request.id === "string" || typeof request.id === "number"
          ? request.id
          : null;
      if (originalId == null) continue;
      const wireId = `desktop:${threadId}:${desktopApprovalKey(originalId)}`;
      activeKeys.add(wireId);
      const params = {
        ...(asRecord(request.params) ?? {}),
        threadId,
        _desktopRequestId: originalId,
        _desktopOrigin: true,
      };
      const envelope: RpcEnvelope = {
        id: wireId,
        method: String(request.method),
        params,
      };
      const previous = this.approvals.get(wireId);
      const wasPending = previous && sameApprovalScope(normalizeApproval(previous), normalizeApproval(envelope));
      this.approvals.set(wireId, envelope);
      this.desktopApprovalKeys.add(wireId);
      if (!wasPending)
        this.broadcast({
          type: "approval",
          approval: normalizeApproval(envelope),
        });
    }
    for (const wireId of [...this.desktopApprovalKeys]) {
      if (
        !String(wireId).startsWith(`desktop:${threadId}:`) ||
        activeKeys.has(wireId)
      )
        continue;
      this.desktopApprovalKeys.delete(wireId);
      if (this.approvals.delete(wireId))
        this.broadcast({
          type: "approval.resolved",
          approvalRequestId: wireId,
        });
    }
  }

  private onServerRequest(message: RpcEnvelope): void {
    if (!isApprovalMethod(message.method)) {
      this.bridge.respondError(
        message.id,
        -32601,
        `Unsupported client callback: ${message.method}`,
      );
      return;
    }
    const requestThreadId =
      typeof message.params?.threadId === "string" ? message.params.threadId : undefined;
    const desktopOwnsThread = Boolean(
      requestThreadId &&
      this.desktopIpc?.ready &&
      this.desktopThreads.has(requestThreadId),
    );
    // Desktop IPC is authoritative for command/file/permission approvals on a
    // Desktop-owned task. app-server mirrors can receive the same callback even
    // when Desktop auto-approves it, which previously produced a phone-only card.
    // Native MCP elicitation is not exposed by Desktop IPC and must remain routed.
    if (desktopOwnsThread && message.method !== "mcpServer/elicitation/request") return;
    const previous = this.approvals.get(message.id);
    const wasPending = previous && sameApprovalScope(normalizeApproval(previous), normalizeApproval(message));
    this.approvals.set(message.id, message);
    if (wasPending) return;
    const params = message.params ?? {};
    const diff =
      typeof params.threadId === "string" && typeof params.turnId === "string"
        ? this.turnDiffs.get(turnKey(params.threadId, params.turnId))
        : undefined;
    this.broadcast({
      type: "approval",
      approval: normalizeApproval(message, diff),
    });
  }

  private clearAppServerApprovals(
    threadId: string,
    match: { turnId?: string; itemId?: string } = {},
  ): void {
    for (const [requestId, pending] of [...this.approvals]) {
      const params = pending.params ?? {};
      if (params._desktopOrigin === true || params.threadId !== threadId) continue;
      if (match.turnId && params.turnId !== match.turnId) continue;
      if (match.itemId && params.itemId !== match.itemId) continue;
      this.approvals.delete(requestId);
      this.broadcast({ type: "approval.resolved", approvalRequestId: requestId });
    }
  }

  private async resolveApproval(
    socket: WebSocket,
    approvalRequestId: number | string,
    decision: ApprovalDecision,
    requestId?: string,
  ): Promise<void> {
    const pending = this.approvals.get(approvalRequestId);
    if (!pending) throw new Error("Approval request is no longer pending.");
    if (this.shared && this.config.desktopOnly && typeof pending.params?.threadId === "string") {
      await this.requireConnectedWriter(pending.params.threadId);
      if (this.approvals.get(approvalRequestId) !== pending) throw new Error("审批内容已变化，请刷新后再确认。");
    }
    const result = approvalResult(pending.method, decision, pending.params);
    if (pending.params?._desktopOrigin === true) {
      const threadId = requiredString(pending.params.threadId, "threadId");
      const originalId = pending.params._desktopRequestId;
      if (typeof originalId !== "string" && typeof originalId !== "number")
        throw new Error("Desktop approval request ID is invalid.");
      await this.desktopIpc?.resolveApproval(
        threadId,
        pending.method,
        originalId,
        result,
      );
      const current = this.approvals.get(approvalRequestId);
      if (!current || !sameApprovalScope(normalizeApproval(current), normalizeApproval(pending))) return;
      this.desktopApprovalKeys.delete(approvalRequestId);
    } else {
      this.bridge.respond(approvalRequestId, result);
    }
    if (this.approvals.delete(approvalRequestId)) {
      const notification: ServerMessage = {
        type: "approval.resolved",
        requestId,
        approvalRequestId,
      };
      this.broadcast(notification);
    }
  }

  setCliVersion(version?: string): void { this.cliVersion = version; }

  setLauncherProbe(probe: NonNullable<MobileGateway["launcherProbe"]>) { this.launcherProbe = probe; }

  async recheckCompatibility() {
    if (!this.bridge.ready || this.hostUpdating || this.accountSwitching || this.codexReadCheck === "checking"
        || Date.now() - this.lastManualCheck < 5000) return false;
    this.lastManualCheck = Date.now();
    await Promise.all([this.checkCodexReadContracts(), this.checkSharedControl()]);
    return !!this.checkedAt && this.checkedAt >= this.lastManualCheck;
  }

  // A desktop started after the companion can become readable without ever
  // opening the legacy pipe. Recheck only while a client needs the standby path.
  private async checkStandbyReader() {
    if (!this.config.desktopOnly || process.platform !== "win32" || !this.bridge.ready
        || this.desktopIpc?.ready || this.desktopReadMode || this.codexReadCheck !== "passed"
        || Date.now() - this.lastReaderCheck < 25_000) return;
    const epoch = this.codexReadCheckEpoch;
    this.lastReaderCheck = Date.now();
    const result = await this.runDesktopAction({ action: "native-check" }).catch(() => undefined);
    const available = !!result;
    if (epoch !== this.codexReadCheckEpoch || this.desktopReadMode
        || (available === this.desktopReaderAvailable && JSON.stringify(this.nativeTools) === JSON.stringify(result?.nativeTools))) return;
    this.nativeTools = result?.nativeTools;
    this.desktopReaderAvailable = available;
    this.publishCodexCompatibility();
  }

  // Discover new Desktop chats independently of legacy reconnect attempts.
  // Leave active turns to their verified follower and never infer removals from a page.
  private async refreshRecentDesktopThreads() {
    if (!this.bridge.ready || this.accountSwitching || !this.threadIndex.isInitialized || this.threadIndexLoad) return;
    const epoch = this.codexReadCheckEpoch;
    const result = await this.bridge.request("thread/list", {
      limit: 24, sortKey: "updated_at", sortDirection: "desc", sourceKinds: THREAD_SOURCE_KINDS,
    }, 5000) as ThreadListResult;
    const data = [...(result.data ?? [])];
    await this.addDesktopChats(data, true);
    if (epoch !== this.codexReadCheckEpoch || this.accountSwitching || this.desktopIpc?.ready || !this.transport.clients.size) return;
    for (const thread of data) {
      const summary = toThreadSummary(thread);
      const current = this.threadIndex.get(summary.id);
      if (!summary.id || this.archivedIds.has(summary.id) || this.mobileThreads.has(summary.id)
          || this.desktopSync.active(summary.id) || this.desktopSync.hasPending(summary.id)
          || this.appServerTurns.isActive(summary.id) || this.nativeDesktopTurns.has(summary.id)
          || (current && current.updatedAt >= summary.updatedAt)) continue;
      if (this.rememberThreadSource(thread)) continue;
      this.upsertThreadSummary({ ...summary, status: this.mergedThreadStatus(summary.id, summary.status) });
    }
  }

  async checkCodexReadContracts(): Promise<void> {
    const epoch = ++this.codexReadCheckEpoch;
    this.codexReadCheck = "checking";
    this.checkedAt = undefined;
    this.nativeTools = this.launcher = undefined;
    this.lastReaderCheck = Date.now();
    this.publishCodexCompatibility();
    const reader = this.config.desktopOnly && process.platform === "win32"
      ? this.runDesktopAction({ action: "native-check" }).catch(() => undefined)
      : undefined;
    const launcher = this.launcherProbe?.().catch(() => undefined);
    const results = await Promise.allSettled([
      this.bridge.request("thread/list", { limit: 1 }, 7000),
      this.bridge.request("model/list", { limit: 1 }, 7000),
    ]);
    if (epoch !== this.codexReadCheckEpoch) return;
    this.codexReadCheck = results.every(result => result.status === "fulfilled" && Array.isArray(asRecord(result.value)?.data))
      ? "passed" : "failed";
    this.publishCodexCompatibility();
    const [result, routes] = await Promise.all([reader, launcher]);
    if (epoch !== this.codexReadCheckEpoch) return;
    this.launcher = routes;
    this.nativeTools = result?.nativeTools;
    if (reader && !this.desktopReadMode) this.desktopReaderAvailable = !!result;
    this.checkedAt = Date.now();
    this.publishCodexCompatibility();
  }

  private async checkSharedControl() {
    if (!this.shared?.probe || this.accountSwitching || this.sharedProbe) return this.sharedProbe;
    const probe = this.shared.probe().catch(() => false).then(ready => {
      if (this.sharedProbe !== probe) return;
      this.sharedProbe = undefined;
      const next = ready ? "available" : "unavailable";
      const reconnect = ready ? this.shared?.reconnectSupport?.() : undefined;
      if (this.sharedControl === next && this.sharedReconnect === reconnect) return;
      this.sharedReconnect = reconnect;
      this.sharedControl = next;
      this.publishCodexCompatibility();
    });
    this.sharedProbe = probe;
    await probe;
  }

  private codexCompatibilityStatus(owner: boolean) {
    const status = codexCompatibility(this.bridge.ready, this.desktopIpc, this.config.desktopVersion, this.cliVersion);
    const diagnostics = owner && this.config.desktopOnly ? {
      sharedControl: this.sharedControl,
      sharedReconnect: this.sharedReconnect, nativeTools: this.nativeTools,
      launcher: this.launcher, checkedAt: this.checkedAt,
      loginPending: this.accountSwitching || this.mobileDispatch.blocked,
      archiveCheck: this.archiveCheck,
    } : undefined;
    return { ...status, readCheck: this.codexReadCheck, desktopReadMode: this.desktopReadStatus(), diagnostics };
  }

  desktopReadStatus() {
    return this.desktopReadMode ?? (!this.desktopIpc?.ready && this.desktopReaderAvailable ? "standby" as const : undefined);
  }

  private publishCodexCompatibility(): void {
    for (const socket of this.transport.clients) {
      const owner = this.transport.actor(socket)?.kind === "owner";
      const payload = JSON.stringify({ type: "codex.compatibility", status: this.codexCompatibilityStatus(owner) } satisfies ServerMessage);
      this.transport.sendPayload(socket, payload);
    }
  }

  private async recordCompletion(threadId: string, turn?: Record<string, unknown> | null, summary?: ThreadSummary): Promise<void> {
    if (!this.completions || !turn) return;
    const turnId = typeof turn.id === "string" ? turn.id : turn.turnId;
    if (typeof turnId !== "string" || !turnId) return;
    const rawStatus = typeof turn.status === "string" ? turn.status.toLowerCase() : "";
    const status: CompletionEvent["status"] | undefined = turn.quotaLimited === true ? "quota_limited"
      : rawStatus === "completed" || rawStatus === "failed" || rawStatus === "interrupted" ? rawStatus
      : rawStatus === "canceled" || rawStatus === "cancelled" ? "interrupted" : undefined;
    if (!status) return;
    try {
      let thread = summary ?? this.threadIndex.get(threadId);
      if (!thread) {
        const result = await this.bridge.request("thread/read", { threadId, includeTurns: false });
        thread = toThreadSummary(threadMetadataFromPayload(result, threadId));
      }
      if (thread.parentThreadId) return;
      const event = await this.completions.record({ threadId, turnId, status });
      if (!event) return;
      const message: ServerMessage = { type: "completion.events", generation: this.completions.generation, events: [event] };
      for (const socket of this.transport.clients) if (this.completionSubscribers.has(socket)) this.send(socket, message);
    } catch {
      console.warn("[completion] Unable to save a confirmed completion for offline delivery.");
    }
  }

  private broadcast(message: ServerMessage): void {
    const synced = this.syncJournal.append(message);
    const payload = JSON.stringify(synced);
    for (const socket of this.transport.clients)
      if (this.transport.canDeliver(socket, message)) this.transport.sendPayload(socket, payload);
  }

  private broadcastThread(threadId: string, message: ServerMessage): void {
    const sockets = [...this.transport.clients].filter(
      (socket) =>
        socket.readyState === WebSocket.OPEN &&
        this.socketThreads.get(socket)?.has(threadId),
    );
    const isDesktopSnapshot =
      message.type === "event" &&
      message.method === "desktop/threadSnapshot";
    const synced = isDesktopSnapshot ? message : this.syncJournal.append(message, threadId);
    let full: string | undefined;
    let preview: string | undefined;
    for (const socket of sockets) {
      if (!this.transport.canDeliver(socket, message)) continue;
      if (this.detailClients.has(socket) && synced.type === "event") {
        preview ??= historyPayload(this.projectEvent(synced));
        this.transport.sendPayload(socket, preview);
      } else {
        full ??= JSON.stringify(synced);
        this.transport.sendPayload(socket, full);
      }
    }
  }

  private projectEvent(message: ServerMessage): ServerMessage {
    if (message.type !== "event") return message;
    const params = asRecord(message.params);
    const id = params?.threadId ?? asRecord(params?.thread)?.id;
    if (typeof id !== "string" || isAntigravityThread(id)) return message;
    return { ...message, params: this.historyWire.event(id, params) };
  }

  private send(socket: WebSocket, message: ServerMessage): void {
    if (!this.transport.canDeliver(socket, message)) return;
    if (this.detailClients.has(socket)) {
      if (message.type === "thread") {
        const envelope = asRecord(message.thread);
        const thread = asRecord(envelope?.thread);
        if (thread && typeof thread.id === "string" && !isAntigravityThread(thread.id)) {
          const projected = { ...message, thread: { ...envelope, thread: this.historyWire.snapshot(thread) } };
          return this.transport.sendPayload(socket, historyPayload(projected, message.requestId));
        }
      } else if (message.type === "thread.history" && !isAntigravityThread(message.threadId)) {
        const projected = { ...message, turns: this.historyWire.turns(message.threadId, message.turns) };
        return this.transport.sendPayload(socket, historyPayload(projected, message.requestId));
      } else if (message.type === "event") {
        return this.transport.sendPayload(socket, historyPayload(this.projectEvent(message)));
      }
    }
    this.transport.sendPayload(socket, JSON.stringify(message));
  }

}

function emptyGitDiff(threadId: string, cwd: string, error: string): GitDiffSnapshot {
  return { threadId, cwd, repositoryRoot: "", diff: "", files: 0, additions: 0, deletions: 0, truncated: false, generatedAt: Date.now(), error };
}
