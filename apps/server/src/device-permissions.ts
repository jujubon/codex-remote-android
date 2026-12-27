import type { ClientMessage, DevicePermission, ServerMessage } from "@codex-mobile/protocol";
import { hasPermission, type Actor } from "./paired-devices.js";

const readRequests = new Set([
  "ping", "completion.resume", "sync.resume", "threads.sync", "threads.list",
  "usage.read", "models.list", "archive.list", "thread.open", "thread.close",
  "thread.history", "thread.item", "projects.list", "thread.diff.get", "prompt.queue.list",
]);

const chatRequests = new Set([
  "archive.set", "skills.list", "thread.start", "thread.handoff", "thread.compact", "thread.settings",
  "prompt.queue.resume", "prompt.queue.cancel", "prompt.queue.promote", "turn.start", "turn.interrupt",
]);

export function canSendRequest(actor: Actor, message: ClientMessage): boolean {
  if (actor.kind === "owner") return true;
  if (readRequests.has(message.type)) return true;
  if (message.type === "approval.resolve") return hasPermission(actor, "approvals");
  if (!chatRequests.has(message.type) || !hasPermission(actor, "chat")) return false;
  if ((message.type === "turn.start" || message.type === "thread.start") && message.attachments?.length
      && !hasPermission(actor, "files")) return false;
  if ((message.type === "turn.start" || message.type === "thread.settings")
      && (message.permissionMode !== undefined || message.collaborationMode !== undefined)) return false;
  return true;
}

export function auditSocketAction(message: ClientMessage): string | undefined {
  return readRequests.has(message.type) || message.type === "skills.list" ? undefined : message.type;
}

export function canReceiveMessage(actor: Actor, message: ServerMessage): boolean {
  if (actor.kind === "owner") return true;
  if (message.type === "approvals.snapshot" && message.approvals.length === 0) return true;
  if (message.type === "approval" || message.type === "approval.resolved" || message.type === "approvals.snapshot")
    return hasPermission(actor, "approvals");
  return message.type !== "event" || (message.method !== "mail/changed" && message.method !== "codex/accountSwitch");
}

const deviceRead = new Set([
  "GET /api/device/status", "GET /api/device/update/status", "GET /api/device/usage",
  "GET /api/device/antigravity/usage", "GET /api/device/antigravity/models",
]);

const deviceChat = new Set([
  "POST /api/device/thread/rename", "POST /api/device/antigravity/thread/delete", "POST /api/device/antigravity/models",
  "POST /api/device/training/review", "POST /api/device/training/review/saved",
]);

const deviceFiles = new Set([
  "POST /api/files/upload", "POST /api/files/ticket", "GET /api/device/inbox",
  "POST /api/device/share/file", "POST /api/device/share/link", "POST /api/device/inbox/use", "POST /api/device/inbox/ticket",
  "POST /api/device/inbox/delete", "POST /api/device/inbox/clear",
]);

const deviceControl = new Set([
  "GET /api/device/clash/status", "POST /api/device/clash/open",
  "POST /api/device/clash/change", "POST /api/device/clash/measure",
  "GET /api/device/audio/mute", "GET /api/device/display/power",
  "POST /api/device/audio/mute", "POST /api/device/display/power",
  "POST /api/device/reader/open-local", "POST /api/device/reader/open-remote",
  "POST /api/device/codex/open", "POST /api/device/codex/close",
  "POST /api/device/antigravity/open", "POST /api/device/antigravity/close",
  "POST /api/device/power/lock", "POST /api/device/power/shutdown",
  "POST /api/device/power/hold", "POST /api/device/power/release",
  "POST /api/device/clipboard/read", "POST /api/device/clipboard/write",
]);

export function canAccessHttp(actor: Actor, method: string, path: string): boolean {
  if (actor.kind === "owner") return true;
  const route = method + " " + path;
  if (deviceRead.has(route)) return true;
  let permission: DevicePermission | undefined;
  if (deviceChat.has(route)) permission = "chat";
  else if (deviceFiles.has(route) || (method === "GET" && (
    /^\/api\/files\/download\/[A-Za-z0-9_-]{22,128}$/.test(path)
    || /^\/api\/device\/inbox\/(preview|thumbnail)\/[a-f0-9]{64}$/.test(path)
  ))) permission = "files";
  else if (deviceControl.has(route) || path.startsWith("/api/reader/")) permission = "control";
  return permission !== undefined && hasPermission(actor, permission);
}
