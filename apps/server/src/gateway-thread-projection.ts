import { canonicalTurns, mergeDesktopTurnItems } from './desktop-ipc-bridge.js';
import { isUsageLimitError } from './usage-limit.js';
import { type ThreadSummary } from '@codex-mobile/protocol';
import { GatewayRequestError, asRecord, isAbsoluteHostPath } from './gateway-values.js';

export const MOBILE_THREAD_SOURCE = "codex-remote-mobile";

export const MOBILE_PROJECTLESS_SOURCE = "codex-remote-mobile-projectless";

export function attachmentTurnId(result: unknown, expectedTurnId?: unknown): string | undefined {
  const record = asRecord(result);
  const id = asRecord(record?.turn)?.id ?? record?.turnId ?? expectedTurnId;
  return typeof id === "string" && id ? id : undefined;
}

export function completedAttachmentTurn(turn: Record<string, unknown>, file: { turnId?: string; path: string }): boolean {
  return isFinishedAttachmentTurn(turn) && (file.turnId ? turn.id === file.turnId : turnReferencesAttachment(turn, file.path));
}

export function isFinishedAttachmentTurn(turn: Record<string, unknown>): boolean {
  return /^(completed|failed|interrupted|cancelled|canceled)$/i.test(String(turn.status));
}

export function turnReferencesAttachment(turn: Record<string, unknown>, path: string): boolean {
  if (desktopAttachmentPaths({ turns: [turn] }).includes(path)) return true;
  const heading = "\n\n手机上传到电脑的文件（请查看这些本地文件）：\n";
  const line = `- ${JSON.stringify(path)}`;
  return Array.isArray(turn.items) && turn.items.some(value => {
    const item = asRecord(value);
    if (!item || !String(item.type).toLowerCase().includes("user")) return false;
    const parts: unknown[] = [item.text, item.message, asRecord(item.restoreMessage)?.text];
    for (const content of [item.input, item.content]) {
      if (Array.isArray(content)) parts.push(...content.map(part => asRecord(part)?.text));
    }
    return parts.some(part => {
      if (typeof part !== "string") return false;
      const marker = part.indexOf(heading);
      return marker >= 0 && part.slice(marker + heading.length).trimEnd().split("\n").includes(line);
    });
  });
}

export function canonicalContentImagePaths(item: Record<string, unknown>): string[] {
  return Array.isArray(item.content) ? item.content.flatMap(value => {
    const part = asRecord(value);
    return part?.type === "localImage" && typeof part.path === "string" && isAbsoluteHostPath(part.path) ? [part.path] : [];
  }) : [];
}

export function desktopAttachmentPaths(thread: Record<string, unknown>): string[] {
  const paths = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === "string" && isAbsoluteHostPath(value)) paths.add(value);
  };
  for (const turnValue of canonicalTurns(thread)) {
    const turn = asRecord(turnValue);
    for (const itemValue of Array.isArray(turn?.items) ? turn.items : []) {
      const item = asRecord(itemValue);
      if (!item || !String(item.type ?? "").toLowerCase().includes("user")) continue;
      for (const inputValue of Array.isArray(item.input) ? item.input : []) {
        const input = asRecord(inputValue);
        const type = String(input?.type ?? "").toLowerCase();
        if (type.includes("image") || type.includes("file") || type.includes("mention")) add(input?.path);
      }
      for (const path of canonicalContentImagePaths(item)) paths.add(path);
      for (const attachmentValue of Array.isArray(item.attachments) ? item.attachments : []) {
        const attachment = asRecord(attachmentValue);
        add(attachment?.fsPath);
        add(attachment?.path);
      }
      const restore = asRecord(item.restoreMessage);
      const context = asRecord(restore?.context);
      for (const key of ["imageAttachments", "fileAttachments"]) {
        for (const attachmentValue of Array.isArray(context?.[key]) ? context[key] as unknown[] : []) {
          const attachment = asRecord(attachmentValue);
          add(attachment?.localPath);
          add(attachment?.fsPath);
          add(attachment?.path);
        }
      }
    }
  }
  return [...paths];
}

export function projectDesktopLiveThread(thread: Record<string, unknown>): Record<string, unknown> {
  const { turnHistory: _turnHistory, turns: _turns, ...metadata } = thread;
  const turns = canonicalTurns(thread);
  const active = turns.filter((turn) => turnInProgress(asRecord(turn) ?? {}));
  const recent = turns.slice(-2);
  return { ...metadata, turns: mergeTurns(recent.filter((turn): turn is Record<string, unknown> => Boolean(asRecord(turn))), active.filter((turn): turn is Record<string, unknown> => Boolean(asRecord(turn)))) };
}

export function threadMetadataFromPayload(payload: unknown, threadId: string): Record<string, unknown> {
  const outer = asRecord(payload) ?? {};
  const nested = asRecord(outer.thread) ?? outer;
  const latestThreadSettings = {
    ...(typeof nested.model === "string" ? { model: nested.model } : {}),
    ...(typeof nested.reasoningEffort === "string" ? { effort: nested.reasoningEffort } : {}),
    ...(asRecord(nested.latestThreadSettings) ?? {}),
    ...(typeof outer.model === "string" ? { model: outer.model } : {}),
    ...(typeof outer.reasoningEffort === "string" ? { effort: outer.reasoningEffort } : {}),
    ...(outer.sandbox != null ? { sandboxPolicy: outer.sandbox } : {}),
    ...(outer.approvalPolicy != null ? { approvalPolicy: outer.approvalPolicy } : {}),
    ...(outer.approvalsReviewer != null ? { approvalsReviewer: outer.approvalsReviewer } : {}),
  };
  return {
    ...nested,
    id: typeof nested.id === "string" ? nested.id : threadId,
    ...(typeof outer.cwd === "string" ? { cwd: outer.cwd } : {}),
    ...(typeof outer.modelProvider === "string" ? { modelProvider: outer.modelProvider } : {}),
    latestThreadSettings,
    turns: Array.isArray(nested.turns) ? nested.turns : [],
  };
}

export function isMobileThreadSource(value: unknown): boolean {
  return value === MOBILE_THREAD_SOURCE || value === MOBILE_PROJECTLESS_SOURCE;
}

export function mergeTurns(...groups: unknown[][]): Array<Record<string, unknown>> {
  const byId = new Map<string, Record<string, unknown>>();
  let fallback = 0;
  for (const group of groups) {
    for (const value of group) {
      const turn = asRecord(value);
      if (!turn) continue;
      const canonicalId = typeof turn.id === "string"
        ? turn.id
        : typeof turn.turnId === "string"
          ? turn.turnId
          : `turn_${fallback++}`;
      const previous = byId.get(canonicalId);
      byId.set(canonicalId, {
        ...previous,
        ...turn,
        id: canonicalId,
        ...(previous || Array.isArray(turn.items)
          ? { items: mergeDesktopTurnItems(previous?.items, turn.items) }
          : {}),
      });
    }
  }
  return [...byId.values()].sort((a, b) => turnTimestamp(a) - turnTimestamp(b));
}

export function turnTimestamp(turn: Record<string, unknown>): number {
  const value = turn.startedAt ?? turn.turnStartedAtMs ?? turn.startedAtMs ?? 0;
  return typeof value === "number" ? value : 0;
}

export function turnInProgress(turn: Record<string, unknown>): boolean {
  return String(turn.status ?? "").toLowerCase().includes("progress");
}

export function boundedHistoryLimit(value: unknown): number {
  return Math.min(Math.max(typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : 20, 1), 50);
}

export function isMethodUnavailable(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return /method not found|unknown method|unsupported method|-32601/i.test(text);
}

export function isMobileHistoryPending(error: unknown): boolean {
  return error instanceof GatewayRequestError && error.code === "mobile_history_pending"
    || error instanceof Error && /failed to read session metadata|rollout.*(?:is empty|not found)/i.test(error.message);
}

export function isThreadContentEvent(method: string): boolean {
  return method.startsWith("item/")
    || method.includes("/delta")
    || method === "turn/diff/updated"
    || method === "thread/tokenUsage/updated";
}

export function statusType(value: unknown): string {
  return String(asRecord(value)?.type ?? "").toLowerCase();
}

export function nativeSnapshotStatus(thread: Record<string, unknown>, turns: unknown[]): unknown {
  const status = thread.threadRuntimeStatus ?? thread.status;
  const last = asRecord(turns.at(-1));
  if (String(last?.status).toLowerCase() === "failed" && isUsageLimitError(last?.error) && activeFlags(status).length === 0) {
    return { type: "quotaLimited" };
  }
  return status;
}

export function activeFlags(value: unknown): string[] {
  const flags = asRecord(value)?.activeFlags;
  return Array.isArray(flags) ? flags.map(String) : [];
}

export function isLoadedStatus(value: unknown): boolean {
  const type = statusType(value);
  return type === "idle" || type === "systemerror";
}

export function turnKey(threadId: string, turnId: string): string {
  return `${threadId}:${turnId}`;
}

export function toThreadSummary(thread: Record<string, unknown>): ThreadSummary {
  const source = asRecord(thread.source);
  const subAgent = asRecord(source?.subAgent ?? source?.sub_agent);
  const threadSpawn = asRecord(subAgent?.thread_spawn ?? subAgent?.threadSpawn);
  return {
    ...(thread.mobileManaged === false || thread.sharedTurnId ? { mobileManaged: false }
      : isMobileThreadSource(thread.threadSource) || thread.mobileManaged === true ? { mobileManaged: true } : {}),
    ...(thread.threadSource === MOBILE_PROJECTLESS_SOURCE ? { projectless: true } : {}),
    ...(typeof thread.model === "string" ? { model: thread.model } : {}),
    ...(typeof thread.reasoningEffort === "string" ? { effort: thread.reasoningEffort } : {}),
    id: String(thread.id ?? ""),
    name:
      typeof thread.name === "string"
        ? thread.name
        : typeof thread.title === "string"
          ? thread.title
          : null,
    preview:
      typeof thread.preview === "string"
        ? thread.preview
        : typeof thread.title === "string"
          ? thread.title
          : "",
    cwd: typeof thread.cwd === "string" ? thread.cwd : "",
    modelProvider:
      typeof thread.modelProvider === "string" ? thread.modelProvider : "",
    updatedAt: typeof thread.updatedAt === "number" ? thread.updatedAt : 0,
    status: thread.status ?? thread.threadRuntimeStatus ?? null,
    parentThreadId:
      typeof thread.parentThreadId === "string"
        ? thread.parentThreadId
        : typeof threadSpawn?.parent_thread_id === "string"
          ? threadSpawn.parent_thread_id
          : typeof threadSpawn?.parentThreadId === "string"
            ? threadSpawn.parentThreadId
            : null,
    agentNickname:
      typeof thread.agentNickname === "string"
        ? thread.agentNickname
        : typeof threadSpawn?.agent_nickname === "string"
          ? threadSpawn.agent_nickname
          : typeof threadSpawn?.agentNickname === "string"
            ? threadSpawn.agentNickname
            : null,
    agentRole:
      typeof thread.agentRole === "string"
        ? thread.agentRole
        : typeof threadSpawn?.agent_role === "string"
          ? threadSpawn.agent_role
          : typeof threadSpawn?.agentRole === "string"
            ? threadSpawn.agentRole
            : null,
    source: thread.source ?? null,
  };
}
