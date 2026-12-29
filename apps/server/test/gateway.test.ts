import type { SharedTurns } from "../src/shared-turns.js";
import { desktopProjects, standaloneWorkspace } from "../src/desktop-projects.js";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, rmdir, writeFile } from "node:fs/promises";
import { AssistantImages } from "../src/assistant-images.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { MobileGateway, accountUsage, completedAttachmentTurn, desktopAttachmentPaths, isAbsoluteHostPath, projectDesktopLiveThread } from "../src/gateway.js";

it("cleans only completed turns tied to the opted-in attachment", () => {
  const path = "D:\\PhoneDrop\\attachment.png";
  const text = `查看图片\n\n手机上传到电脑的文件（请查看这些本地文件）：\n- ${JSON.stringify(path)}`;
  const item = { type: "userMessage", content: [{ type: "text", text }] };
  const turn = { id: "turn-a", status: "completed", items: [item] };
  expect(completedAttachmentTurn(turn, { path })).toBe(true);
  expect(completedAttachmentTurn(turn, { path, turnId: "turn-a" })).toBe(true);
  expect(completedAttachmentTurn(turn, { path, turnId: "turn-b" })).toBe(false);
  expect(completedAttachmentTurn({ ...turn, status: "inProgress" }, { path })).toBe(false);
  expect(completedAttachmentTurn({ ...turn, items: [{ ...item, type: "agentMessage" }] }, { path })).toBe(false);
});
import type { ServerConfig } from "../src/config.js";
import { PromptQueueStore } from "../src/prompt-queue.js";
import { DesktopActionError, type desktopAction } from "../src/windows-desktop.js";
import { FileTransferManager } from "../src/file-transfer.js";
import { AppServerRequestError } from "../src/app-server-bridge.js";
import { CompletionJournal } from "../src/completion-journal.js";
import { PairedDevices } from "../src/paired-devices.js";


it("maps account limits without duplicate buckets or inventing missing windows", () => {
  const bucket = { limitId: "codex", planType: "plus", primary: { usedPercent: 24, windowDurationMins: 300, resetsAt: 2000000000 }, secondary: {} };
  const usage = accountUsage({ rateLimits: bucket, rateLimitsByLimitId: { codex: bucket } });
  expect(usage.plan).toBe("plus");
  expect(usage.windows).toEqual([{ group: "codex", minutes: 300, remainingPercent: 76, resetsAt: 2000000000000 }]);
  expect(accountUsage({}).windows).toEqual([]);
});

it("uses the primary weekly Codex window for Pro while keeping separate model quotas", () => {
  const result = accountUsage({
    rateLimits: { primary: { usedPercent: 100, windowDurationMins: 10080 }, secondary: { usedPercent: 0 } },
    rateLimitsByLimitId: {
      codex: { planType: "pro_5x", primary: { usedPercent: 30, windowDurationMins: 300 },
        secondary: { usedPercent: 80, windowDurationMins: 10080 } },
      model: { limitName: "Another", primary: { usedPercent: 10, windowDurationMins: 300 } },
    },
  });
  expect(result.plan).toBe("pro_5x");
  expect(result.windows).toEqual([
    { group: "codex", minutes: 10080, remainingPercent: 0, resetsAt: null },
    { group: "Another", limitId: "model", minutes: 300, remainingPercent: 90, resetsAt: null },
  ]);
});

it("preserves a missing primary bucket's short window from the same Codex limit for Plus", () => {
  const result = accountUsage({ rateLimits: { planType: "plus", primary: { usedPercent: 31, windowDurationMins: 10080 } },
    rateLimitsByLimitId: { codex: { limitName: "General", secondary: { usedPercent: 77, windowDurationMins: 300 } } } });
  expect(result.windows).toMatchObject([{ minutes: 10080, remainingPercent: 69 },
    { limitId: "codex", group: "General", minutes: 300, remainingPercent: 23 }]);
});

describe("Desktop live turn projection", () => {
  it("uses the newer Desktop ordering when both projections contain the same item IDs", () => {
    const early = { id: "first", type: "agentMessage", phase: "commentary" };
    const late = { id: "later", type: "agentMessage", phase: "commentary" };
    const projected = projectDesktopLiveThread({ id: "thread-1", turns: [
      { id: "turn", status: "inProgress", items: [late, early] },
      { id: "turn", status: "inProgress", items: [early, late] },
    ] });
    expect(projected.turns).toMatchObject([{ id: "turn", items: [early, late] }]);
  });
  it("deduplicates the same active turn when Desktop exposes turnId without id", () => {
    const projected = projectDesktopLiveThread({
      id: "thread-1",
      turns: [
        { turnId: "turn-old", status: "completed", startedAt: 1, items: [{ id: "user-old", type: "userMessage" }] },
        { turnId: "turn-active", status: "inProgress", startedAt: 2, items: [{ id: "assistant-active", type: "agentMessage", text: "working" }] },
      ],
    });
    const turns = projected.turns as Array<Record<string, unknown>>;
    expect(turns.map((turn) => turn.id)).toEqual(["turn-old", "turn-active"]);
    expect(turns.filter((turn) => turn.id === "turn-active")).toHaveLength(1);
  });

  it("keeps the freshest fields and merges items for duplicate canonical turns", () => {
    const projected = projectDesktopLiveThread({
      id: "thread-1",
      turns: [
        { turnId: "turn-active", status: "inProgress", startedAt: 2, items: [{ itemId: "shared", type: "agentMessage", text: "old" }, { id: "first", type: "reasoning" }] },
        { turnId: "turn-active", status: "inProgress", startedAt: 2, updatedAt: 3, items: [{ itemId: "shared", type: "agentMessage", text: "new" }, { id: "second", type: "commandExecution" }] },
      ],
    });
    const turns = projected.turns as Array<Record<string, unknown>>;
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ id: "turn-active", turnId: "turn-active", updatedAt: 3 });
    expect(turns[0]?.items).toEqual([
      { itemId: "shared", id: "shared", type: "agentMessage", text: "new" },
      { id: "first", type: "reasoning" },
      { id: "second", type: "commandExecution" },
    ]);
  });
});

class FakeBridge extends EventEmitter {
  ready = true;
  olderTurnImagePath?: string;
  calls: Array<{ method: string; params: unknown }> = [];
  responses: Array<{ id: string | number; result: unknown }> = [];
  threadListData: Array<Record<string, unknown>> = [
    { id: "thread-1", name: "Test", preview: "Hello", cwd: "/tmp", modelProvider: "custom", updatedAt: 1, status: { type: "notLoaded" }, parentThreadId: null, agentNickname: null, agentRole: null, source: "appServer" },
    { id: "agent-1", name: "Agent", preview: "Review", cwd: "/tmp", modelProvider: "custom", updatedAt: 2, status: { type: "notLoaded" }, source: { subAgent: { thread_spawn: { parent_thread_id: "thread-1", agent_nickname: "Meitner", agent_role: "reviewer" } } } },
  ];
  async request(method: string, params: unknown): Promise<unknown> {
    this.calls.push({ method, params });
    if (method === "thread/list") {
      if ((params as { archived?: boolean }).archived) return { data: [], nextCursor: null };
      return { data: this.threadListData, nextCursor: null };
    }
    if (method === "thread/read" || method === "thread/resume") {
      return { thread: { id: "thread-1", name: "Test", cwd: "/tmp", turns: [] } };
    }
    if (method === "thread/turns/list") {
      const cursor = (params as { cursor?: string }).cursor;
      return cursor
        ? { data: [{ id: "turn-old", status: "completed", items: [
          ...(this.olderTurnImagePath ? [{ id: "image-old", type: "userMessage", content: [{ type: "localImage", path: this.olderTurnImagePath }] }] : []),
          { id: "progress-old", type: "agentMessage", phase: "commentary", text: "Working" },
          { id: "reply-old", type: "agentMessage", phase: "final_answer", text: "Earlier final reply" },
        ] }], nextCursor: null, backwardsCursor: "newer" }
        : { data: [{ id: "turn-new", status: "completed", items: [{ id: "reply-new", type: "agentMessage", text: "Final reply" }] }], nextCursor: "older", backwardsCursor: null };
    }
    if (method === "model/list") {
      return { data: [{ id: "model-1", model: "model-1", displayName: "Model One", description: "Test model", hidden: false, isDefault: true, defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "Balanced" }] }] };
    }
    if (method === "skills/list") {
      return { data: [{ cwd: "/tmp", skills: [{ name: "review", description: "Review code", shortDescription: "Review", path: "/skills/review/SKILL.md", scope: "user", enabled: true }], errors: [] }] };
    }
    return {};
  }
  respond(id: string | number, result: unknown): void { this.responses.push({ id, result }); }
  respondError(): void {}
}

class FakeDesktop extends EventEmitter {
  owner = true;
  ready = true;
  supported = true;
  streamVersion?: number;
  steerError: Error | null = null;
  conversation: Record<string, unknown> = { id: "thread-1", threadRuntimeStatus: { type: "active", activeFlags: [] }, turns: [{ id: "turn-active", status: "inProgress", items: [] }] };
  calls: Array<{ method: string; threadId: string; params: Record<string, unknown> }> = [];
  hasOwner(): boolean { return this.owner; }
  getConversation(): Record<string, unknown> { return this.conversation; }
  async openConversation(): Promise<Record<string, unknown> | null> {
    return this.owner ? this.conversation : null;
  }
  async steerTurn(threadId: string, params: Record<string, unknown>): Promise<unknown> {
    this.calls.push({ method: "steer", threadId, params });
    if (this.steerError) throw this.steerError;
    return { id: "steered" };
  }
  async startTurn(threadId: string, params: Record<string, unknown>): Promise<unknown> {
    this.calls.push({ method: "start", threadId, params });
    return { id: "started" };
  }
  async interruptTurn(threadId: string, mode: "user" | "system"): Promise<unknown> {
    this.calls.push({ method: "interrupt", threadId, params: { mode } });
    return {};
  }
  async resolveApproval(threadId: string, method: string, requestId: string | number, response: unknown): Promise<void> {
    this.calls.push({ method, threadId, params: { requestId, response } });
  }
}

const token = "correct-token-which-is-at-least-32-chars";
const config: ServerConfig = {
  host: "127.0.0.1",
  port: 0,
  token,
  tokenDigest: createHash("sha256").update(token).digest(),
  allowedOrigins: new Set(["capacitor://localhost"]),
  codexBin: "codex",
  codexHome: "/tmp/.codex",
  serverId: "test-server",
  desktopIpc: true,
  fileRoots: ["/tmp"],
  uploadDirectory: "/tmp",
  promptQueueFile: "/tmp/cmr-test-prompt-queue.json",
};

const closers: Array<() => Promise<void>> = [];
afterEach(async () => { while (closers.length) await closers.pop()?.(); });

const releasedDesktop: typeof desktopAction = async request => request.action === "native-read"
  ? { snapshot: { thread: { id: request.threadId, status: { type: "notLoaded" } }, turns: [] } }
  : {};

async function start(desktop?: FakeDesktop, promptQueue?: PromptQueueStore, overrides?: Partial<ServerConfig>,
                     runDesktopAction?: typeof desktopAction, files?: FileTransferManager, completions?: CompletionJournal, devices?: PairedDevices, shared?: SharedTurns) {
  const bridge = new FakeBridge();
  const gateway = new MobileGateway(bridge as never, { ...config, ...overrides }, desktop as never, files, promptQueue,
    runDesktopAction ?? (async () => { throw new Error("Mock desktop unavailable"); }), undefined, completions, undefined, devices, shared);
  const server = createServer();
  server.on("upgrade", (request, socket, head) => gateway.handleUpgrade(request, socket, head));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing address");
  closers.push(async () => {
    gateway.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { bridge, gateway, port: address.port };
}

async function mockOwner(port: number) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${Buffer.from(token).toString("base64url")}`]);
  closers.push(async () => { ws.terminate(); });
  const messages: Array<Record<string, unknown>> = [];
  ws.on("message", data => messages.push(JSON.parse(String(data))));
  await waitFor(() => messages.some(message => message.type === "welcome"));
  let number = 0;
  const send = async (message: object) => {
    const requestId = "check-" + ++number;
    ws.send(JSON.stringify({ ...message, requestId }));
    await waitFor(() => messages.some(row => row.requestId === requestId));
    return messages.find(row => row.requestId === requestId)!;
  };
  return Object.assign(send, { sendOnly: (message: object) => ws.send(JSON.stringify(message)) });
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("condition timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

it.each([false, true])("reconnects read-only and controls only the shared writer (formerly mobile: %s)", async mobile => {
  const actions: string[] = [];
  const shared: SharedTurns = {
    read: async id => ({ source: "native",
      thread: { id, cwd: "/tmp", status: { type: "active" }, sharedTurnId: "live" },
      turns: [{ id: "live", status: "inProgress", items: [] }] }),
    async control(id, turnId, guide) {
      if (id !== "thread-1" || turnId !== "live") throw new Error("stale");
      actions.push(guide ? "steer" : "interrupt");
    },
    close() {},
  };
  const desktop = new FakeDesktop();
  desktop.owner = false;
  desktop.ready = mobile;
  const { port, bridge } = await start(desktop, undefined, { desktopOnly: true },
    async () => { throw new Error("offline"); }, undefined, undefined, undefined, shared);
  const request = bridge.request.bind(bridge);
  if (mobile) bridge.request = async (method, params) => method === "thread/read"
    ? { thread: { id: "thread-1", threadSource: "codex-remote-mobile" } }
    : request(method, params);
  async function connect() {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${Buffer.from(token).toString("base64url")}`]);
    const inbox: Array<{ type: string; requestId?: string; thread?: { thread?: { sharedTurnId?: string } } }> = [];
    socket.on("message", raw => inbox.push(JSON.parse(raw.toString())));
    await waitFor(() => inbox.some(row => row.type === "welcome"));
    const send = (message: object) => socket.send(JSON.stringify({ threadId: "thread-1", ...message }));
    send({ type: "thread.open", requestId: "open" });
    await waitFor(() => inbox.some(row => row.thread?.thread?.sharedTurnId === "live"));
    expect(inbox.find(row => row.requestId === "open")?.thread?.thread).toMatchObject({ mobileManaged: false });
    return { socket, inbox, send };
  }
  const first = await connect();
  first.socket.close();
  const second = await connect();
  expect(actions).toEqual([]);
  const guide = { type: "turn.start", deliveryMode: "steer", sharedControl: true, text: "now",
    clientUserMessageId: "manual", expectedTurnId: "live" };
  second.send({ ...guide, requestId: "a" });
  second.send({ ...guide, requestId: "b" });
  await waitFor(() => second.inbox.filter(row => row.type === "turn.started").length === 2);
  second.send({ type: "turn.interrupt", sharedControl: true, turnId: "past", requestId: "expired" });
  await waitFor(() => second.inbox.some(row => row.type === "error" && row.requestId === "expired"));
  expect(actions).toEqual(["steer"]);
  second.send({ type: "turn.interrupt", sharedControl: true, turnId: "live", requestId: "manual-stop" });
  await waitFor(() => actions.length === 2);
  expect(actions).toEqual(["steer", "interrupt"]);
  expect(bridge.calls.some(c => ["thread/resume", "turn/start", "turn/steer", "turn/interrupt"].includes(c.method))).toBe(false);
  second.socket.close();
});

it("accepts only the original stop while detached, including from stale clients without sharedControl", async () => {
  const threadId = "thread-1", turnId = "original";
  const actions: string[] = [];
  let state: "detached" | "missing" | "finished" = "detached";
  const shared: SharedTurns = {
    async read(id) {
      if (state === "missing") return;
      const live = state === "detached";
      return { source: "native", thread: { id, status: { type: live ? "active" : "idle" },
        sharedDetached: live, sharedTurnId: live ? turnId : undefined },
        turns: [{ id: turnId, status: live ? "inProgress" : "completed", items: [] }] };
    },
    async control(id, turn, guide) { actions.push([id, turn, guide ? "guide" : "stop"].join("/")); },
    close() {},
  };
  const directory = await mkdtemp(join(tmpdir(), "cmr-detached-turn-"));
  closers.push(async () => rm(directory, { recursive: true, force: true }));
  const promptQueueFile = join(directory, "queue.json");
  const queue = await PromptQueueStore.create(promptQueueFile);
  const item = await queue.enqueue({ threadId, text: "later", clientUserMessageId: "pending", turnParams: { threadId } });
  const { bridge, port, gateway } = await start(undefined, queue, { desktopOnly: true, promptQueueFile },
    async request => { actions.push(request.action); return { turn_id: "new" }; }, undefined, undefined, undefined, shared);
  const send = await mockOwner(port);
  const turn = { type: "turn.start", text: "continue", clientUserMessageId: "manual" };
  expect(await send({ ...turn, threadId })).toMatchObject({ type: "error", code: "shared_detached" });
  expect(await send({ type: "thread.open", threadId })).toMatchObject({
    type: "thread", thread: { thread: { sharedTurnId: turnId, sharedDetached: true, mobileManaged: false } },
  });
  bridge.emit("serverRequest", { id: 56, method: "item/tool/requestUserInput",
    params: { threadId, turnId, questions: [{ id: "pick", question: "Choose", options: [{ label: "One" }] }] } });
  for (const operation of [
    { ...turn, deliveryMode: "queue" }, { ...turn, deliveryMode: "steer", sharedControl: true, expectedTurnId: turnId },
    { ...turn, attachments: [{ uploadId: "draft" }] }, { ...turn, questionTurnId: turnId },
    { type: "thread.settings", model: "model-1" }, { type: "thread.compact" }, { type: "thread.handoff" },
    { type: "archive.set", archived: true }, { type: "prompt.queue.resume" }, { type: "turn.interrupt", turnId },
  ]) expect(await send({ ...operation, threadId })).toMatchObject({ type: "error", code: "shared_detached" });
  expect(await send({ type: "prompt.queue.promote", itemId: item.id })).toMatchObject({ type: "error", code: "shared_detached" });
  expect(await send({ type: "approval.resolve", approvalRequestId: 56, decision: { kind: "answerQuestions", answers: { pick: "One" } } }))
    .toMatchObject({ type: "error", code: "shared_detached" });
  await expect(gateway.renameThread(threadId, "test")).rejects.toMatchObject({ code: "shared_detached" });
  expect(await send({ type: "turn.interrupt", threadId, sharedControl: true, turnId: "wrong" }))
    .toMatchObject({ type: "error", code: "no_active_turn" });
  expect(bridge.responses).toEqual([]);
  expect(queue.list(threadId)).toMatchObject([{ id: item.id, status: "queued" }]);
  expect(bridge.calls.some(call => ["thread/resume", "thread/compact/start", "turn/interrupt", "turn/steer", "turn/start"].includes(call.method))).toBe(false);
  expect(actions).toEqual([]);
  send.sendOnly({ type: "turn.interrupt", threadId, sharedControl: true, turnId });
  await waitFor(() => actions.length > 0);
  expect(actions).toEqual(["thread-1/original/stop"]);
  state = "missing";
  expect(await send({ ...turn, threadId })).toMatchObject({ type: "error", code: "shared_detached" });
  state = "finished";
  expect(await send({ ...turn, threadId })).toMatchObject({ type: "turn.started" });
  expect(actions).toEqual(["thread-1/original/stop", "native-send"]);
});

it("limits read-only WebSockets, filters sensitive notifications and closes a revoked device immediately", async () => {
  const root = await mkdtemp(join(tmpdir(), "cmr-gateway-device-"));
  const file = join(root, "devices.json");
  closers.push(async () => { await rm(file, { force: true }); await rmdir(root); });
  const devices = await PairedDevices.open(file);
  const invite = devices.createInvitation();
  const pairedToken = "cmrd1." + invite.id + "." + "f".repeat(64);
  devices.claim(invite.code, "Tablet", createHash("sha256").update(pairedToken).digest("hex"));
  await devices.decide(invite.id, true, []);
  const { port, bridge, gateway } = await start(undefined, undefined, undefined, undefined, undefined, undefined, devices);
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`,
    ["codex-mobile-v1", `token.${Buffer.from(pairedToken).toString("base64url")}`], { origin: "capacitor://localhost" });
  const messages: Array<Record<string, unknown>> = [];
  ws.on("message", data => messages.push(JSON.parse(data.toString())));
  closers.push(async () => { ws.terminate(); });
  await waitFor(() => messages.some(message => message.type === "welcome"));
  expect(messages[0]).toMatchObject({ deviceAccess: { label: "Tablet", permissions: [] } });
  gateway.mailAlerts = routine => [{ id: routine ? "ordinary" : "important", at: 1, priority: !routine, subject: "Test" }];
  gateway.publishMail();
  ws.send(JSON.stringify({ type: "turn.start", requestId: "deny", threadId: "thread-1", text: "fixture" }));
  ws.send(JSON.stringify({ type: "threads.list", requestId: "allowed" }));
  await waitFor(() => messages.some(message => message.requestId === "allowed"));
  expect(messages.find(message => message.requestId === "deny")).toMatchObject({ code: "forbidden" });
  expect(messages.some(message => message.method === "mail/changed")).toBe(false);
  expect(messages.find(message => message.type === "approvals.snapshot")).toMatchObject({ approvals: [] });
  expect(bridge.calls.some(call => call.method === "turn/start")).toBe(false);
  const closed = new Promise<number>(resolve => ws.once("close", resolve));
  await devices.revoke(invite.id);
  gateway.disconnectDevice(invite.id, true);
  expect(await closed).toBe(4403);
});

it("keeps secondary devices out of the owner-only account switch state", async () => {
  const root = await mkdtemp(join(tmpdir(), "cmr-gateway-switch-device-"));
  const file = join(root, "devices.json");
  closers.push(async () => { await rm(file, { force: true }); await rmdir(root); });
  const devices = await PairedDevices.open(file);
  const invite = devices.createInvitation();
  const pairedToken = "cmrd1." + invite.id + "." + "f".repeat(64);
  devices.claim(invite.code, "Tablet", createHash("sha256").update(pairedToken).digest("hex"));
  await devices.decide(invite.id, true, ["chat"]);
  const { port, gateway } = await start(undefined, undefined, undefined, undefined, undefined, undefined, devices);
  expect(gateway.pauseForAccountSwitch()).toBe(true);
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`,
    ["codex-mobile-v1", `token.${Buffer.from(pairedToken).toString("base64url")}`], { origin: "capacitor://localhost" });
  const messages: Array<Record<string, unknown>> = [];
  ws.on("message", data => messages.push(JSON.parse(data.toString())));
  closers.push(async () => { ws.terminate(); });
  await waitFor(() => messages.some(message => message.type === "welcome"));
  expect(messages.find(message => message.type === "welcome")).not.toHaveProperty("codexAccountSwitching");
  gateway.resumeAfterAccountSwitch(undefined, true);
  ws.send(JSON.stringify({ type: "ping", id: "switch-ended" }));
  await waitFor(() => messages.some(message => message.type === "pong"));
  expect(messages.some(message => message.method === "codex/accountSwitch")).toBe(false);
});

it("reports an unknown Desktop wire version and replays observed task completion without a connected phone", async () => {
  const root = await mkdtemp(join(tmpdir(), "cmr-gateway-completions-"));
  const path = join(root, "completions.json");
  const journal = await CompletionJournal.open(path);
  const desktop = new FakeDesktop();
  desktop.streamVersion = 99;
  closers.push(async () => { await journal.flush(); await rm(path, { force: true }); await rmdir(root); });
  const { port, bridge } = await start(desktop, undefined, undefined, undefined, undefined, journal);
  const request = bridge.request.bind(bridge);
  bridge.request = (method, params) => method === "thread/read"
    ? Promise.resolve({ thread: bridge.threadListData.find(row => row.id === (params as { threadId: string }).threadId) })
    : request(method, params);
  bridge.emit("notification", { method: "turn/completed", params: { threadId: "thread-1", turn: { id: "done", status: "completed" } } });
  bridge.emit("notification", { method: "turn/completed", params: { threadId: "agent-1", turn: { id: "child-done", status: "completed" } } });
  await waitFor(() => journal.replay().events.length === 1);

  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`,
    ["codex-mobile-v1", `token.${Buffer.from(token).toString("base64url")}`], { origin: "capacitor://localhost" });
  const messages: Array<Record<string, unknown>> = [];
  ws.on("message", data => messages.push(JSON.parse(data.toString())));
  closers.push(async () => { ws.terminate(); });
  await waitFor(() => messages.some(message => message.type === "welcome"));
  expect(messages.find(message => message.type === "welcome")).toMatchObject({
    completionReplay: true, codexCompatibility: { appServer: "ready", desktopIpc: "incompatible", streamVersion: 99 },
  });
  ws.send(JSON.stringify({ type: "completion.resume" }));
  await waitFor(() => messages.some(message => message.type === "completion.events"));
  expect(messages.find(message => message.type === "completion.events")).toMatchObject({
    replay: true, generation: journal.generation, events: [{ threadId: "thread-1", turnId: "done", sequence: 1 }],
  });
  messages.length = 0;
  ws.send(JSON.stringify({ type: "completion.resume", generation: journal.generation, after: 1 }));
  await waitFor(() => messages.some(message => message.type === "completion.events"));
  expect(messages.find(message => message.type === "completion.events")?.events).toEqual([]);
});

it("reports a revoked Codex login and reloads quota after the account is usable again", async () => {
  const { bridge, gateway } = await start();
  const request = bridge.request.bind(bridge);
  let signedIn = false;
  bridge.request = (method, params) => {
    if (method !== "account/rateLimits/read") return request(method, params);
    return signedIn ? Promise.resolve({ rateLimits: { primary: { usedPercent: 21 } } })
      : Promise.reject(new AppServerRequestError('401 Unauthorized: {"code":"token_revoked"}', -32603, undefined));
  };
  await expect(gateway.readAccountUsage()).rejects.toMatchObject({
    code: "usage_login_required", message: "Codex 登录已失效，请在电脑上的 Codex 重新登录，再刷新额度。",
  });
  signedIn = true;
  await expect(gateway.readAccountUsage()).resolves.toMatchObject({ windows: [{ remainingPercent: 79 }] });
});

it("uses only the plan from the same account when the rate response lacks a subscription", async () => {
  const { gateway, bridge } = await start();
  const request = bridge.request.bind(bridge);
  bridge.request = async (method, params) => {
    if (method === "account/rateLimits/read") return { rateLimits: { planType: "unknown",
      primary: { usedPercent: 15, windowDurationMins: 10080 }, secondary: { usedPercent: 50, windowDurationMins: 300 } } };
    if (method === "account/read") {
      expect(params).toEqual({ refreshToken: false });
      return { account: { planType: "pro_lite", email: "private@example.test" } };
    }
    return request(method, params);
  };
  const usage = await gateway.readAccountUsage();
  expect(usage).toMatchObject({ plan: "pro_lite", windows: [{ minutes: 10080, remainingPercent: 85 }] });
  expect(JSON.stringify(usage)).not.toContain("private@example.test");
});

it("drops the subscription fallback when a switch starts during the account lookup", async () => {
  const { gateway, bridge } = await start();
  const request = bridge.request.bind(bridge);
  let finish: ((value: unknown) => void) | undefined;
  bridge.request = async (method, params) => {
    if (method === "account/rateLimits/read") return { rateLimits: { primary: { usedPercent: 10, windowDurationMins: 300 } } };
    if (method === "account/read") return new Promise(resolve => { finish = resolve; });
    return request(method, params);
  };
  const pending = gateway.readAccountUsage();
  await waitFor(() => Boolean(finish));
  expect(gateway.pauseForAccountSwitch(true)).toBe(true);
  finish!({ account: { planType: "pro" } });
  await expect(pending).rejects.toMatchObject({ code: "account_switching" });
  gateway.resumeAfterAccountSwitch();
});

it("allows only a manual priority switch during work and keeps the mobile worker busy", async () => {
  const { bridge, gateway } = await start();
  bridge.emit("notification", { method: "turn/started", params: { threadId: "thread-1", turn: { id: "running" } } });
  expect(gateway.pauseForAccountSwitch()).toBe(false);
  expect(gateway.pauseForAccountSwitch(true)).toBe(true);
  expect(gateway.canReloadCodexBridge()).toBe(false);
  expect(gateway.pauseForAccountSwitch(true)).toBe(false);
  expect(gateway.pauseForHostUpdate()).toBe(false);
  gateway.resumeAfterAccountSwitch(undefined, true);
  expect(gateway.canReloadCodexBridge()).toBe(false);
  bridge.emit("notification", { method: "turn/completed", params: { threadId: "thread-1", turn: { id: "running", status: "completed" } } });
  expect(gateway.canReloadCodexBridge()).toBe(true);
  expect(gateway.pauseForHostUpdate()).toBe(true);
  expect(gateway.pauseForAccountSwitch(true)).toBe(false);
  gateway.resumeAfterHostUpdate();
});

it("blocks service replacement during login confirmation without blocking reload or priority switches", async () => {
  const { gateway } = await start();
  expect(gateway.pauseForAccountSwitch(true)).toBe(true);
  gateway.resumeAfterAccountSwitch(undefined, true, { deferred: true, verify: async () => false });
  expect(gateway.canReloadCodexBridge()).toBe(true);
  expect(gateway.pauseForHostUpdate()).toBe(false);
  expect(gateway.pauseForAccountSwitch()).toBe(true);
  gateway.resumeAfterLoginReload(true);
  expect(gateway.pauseForHostUpdate()).toBe(false);
  expect(gateway.pauseForAccountSwitch(true)).toBe(true);
  gateway.resumeAfterAccountSwitch(undefined, true);
  expect(gateway.pauseForHostUpdate()).toBe(true);
  gateway.resumeAfterHostUpdate();
});

it("leaves old queued messages paused on a verified external replacement of a deferred login", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cmr-triple-switch-"));
  closers.push(async () => rm(directory, { recursive: true, force: true }));
  const queue = await PromptQueueStore.create(join(directory, "queue.json"));
  const { gateway, bridge } = await start(undefined, queue);
  expect(gateway.pauseForAccountSwitch(true)).toBe(true);
  const stale = vi.fn(async () => false);
  gateway.resumeAfterAccountSwitch(stale, true, { deferred: true, verify: stale });
  await queue.enqueue({ threadId: "thread-1", text: "pending", turnParams: {}, clientUserMessageId: "a" });
  expect(gateway.pauseForLoginReload(false)).toBe(true);
  expect(await gateway.confirmLoginReload(async () => false)).toBe(false);
  gateway.resumeAfterLoginReload(false);
  expect(gateway.pauseForHostUpdate()).toBe(false);
  expect(gateway.pauseForLoginReload(false)).toBe(true);
  expect(await gateway.confirmLoginReload(async () => true)).toBe(true);
  gateway.resumeAfterLoginReload(true);
  expect(queue.list()[0]?.status).toBe("paused");
  expect(bridge.calls.some(c => c.method === "turn/start")).toBe(false);
  expect(stale).not.toHaveBeenCalled();
  expect(gateway.pauseForHostUpdate()).toBe(true);
  gateway.resumeAfterHostUpdate();
});

it("does not compact on the old login when a priority switch interrupts thread resume", async () => {
  const { gateway, bridge, port } = await start(undefined, undefined, { desktopOnly: true }, releasedDesktop);
  const request = bridge.request.bind(bridge);
  let switched = false;
  bridge.request = async (method, params) => {
    if (method === "thread/read") return { thread: { id: "thread-1", threadSource: "codex-remote-mobile" } };
    if (method === "thread/resume") switched = gateway.pauseForAccountSwitch(true);
    return request(method, params);
  };
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${Buffer.from(token).toString("base64url")}`]);
  const messages: Record<string, unknown>[] = [];
  ws.on("message", data => messages.push(JSON.parse(data.toString())));
  await waitFor(() => messages.some(m => m.type === "welcome"));
  ws.send(JSON.stringify({ type: "thread.compact", requestId: "compact", threadId: "thread-1" }));
  await waitFor(() => messages.some(m => m.requestId === "compact"));
  expect(switched).toBe(true);
  expect(messages.find(m => m.requestId === "compact")?.code).toBe("account_unverified");
  expect(bridge.calls.some(c => c.method === "thread/compact/start")).toBe(false);
  gateway.resumeAfterAccountSwitch(undefined, true);
  ws.close();
});

it("drops an old quota response across an account switch and waits for account verification", async () => {
  const { bridge, gateway } = await start();
  let resolveOld!: (value: unknown) => void;
  const oldReply = new Promise(resolve => { resolveOld = resolve; });
  let reads = 0;
  const request = bridge.request.bind(bridge);
  bridge.request = (method, params) => method === "account/rateLimits/read"
    ? ++reads === 1 ? oldReply : Promise.resolve({ rateLimits: { primary: { usedPercent: 21 } } }) : request(method, params);
  const old = gateway.readAccountUsage();
  await waitFor(() => reads === 1);
  expect(gateway.pauseForAccountSwitch()).toBe(true);
  await expect(gateway.readAccountUsage()).rejects.toMatchObject({ code: "account_switching" });
  let verified = false;
  gateway.resumeAfterAccountSwitch(async () => verified);
  await expect(gateway.readAccountUsage()).rejects.toMatchObject({ code: "account_unverified" });
  expect(reads).toBe(1);
  verified = true;
  const fresh = gateway.readAccountUsage();
  resolveOld({ rateLimits: { primary: { usedPercent: 99 } } });
  await expect(old).rejects.toMatchObject({ code: "account_switching" });
  await expect(fresh).resolves.toMatchObject({ windows: [{ remainingPercent: 79 }] });
  expect(reads).toBe(2);
});



describe("Host path validation", () => {
  it("accepts absolute paths for the current Server platform", () => {
    if (process.platform === "win32") {
      expect(isAbsoluteHostPath("C:\\Users\\alice\\project")).toBe(true);
      expect(isAbsoluteHostPath("\\\\server\\share\\project")).toBe(true);
    } else {
      expect(isAbsoluteHostPath("/tmp/project")).toBe(true);
      expect(isAbsoluteHostPath("C:\\Users\\alice\\project")).toBe(false);
    }
  });

  it("rejects relative and drive-relative paths", () => {
    expect(isAbsoluteHostPath("project/file.txt")).toBe(false);
    expect(isAbsoluteHostPath("C:project\\file.txt")).toBe(false);
  });
});

describe("Desktop attachment extraction", () => {
  it("trusts only canonical user attachment fields, not arbitrary tool output paths", () => {
    expect(desktopAttachmentPaths({
      turns: [{ items: [
        { type: "steeringUserMessage", input: [{ type: "text", text: "hello" }, { type: "localImage", path: "/tmp/screen.png" }], attachments: [{ fsPath: "/tmp/screen.png" }], restoreMessage: { context: { imageAttachments: [{ localPath: "/tmp/screen.png" }] } } },
        { type: "commandExecution", output: "/etc/passwd", path: "/etc/passwd" },
      ] }],
    })).toEqual(["/tmp/screen.png"]);
  });

  it.skipIf(process.platform !== "win32")("accepts canonical Windows attachment paths", () => {
    expect(desktopAttachmentPaths({
      turns: [{ items: [{
        type: "steeringUserMessage",
        attachments: [{ fsPath: "C:\\Users\\alice\\screen.png" }],
      }] }],
    })).toEqual(["C:\\Users\\alice\\screen.png"]);
  });
});

describe("MobileGateway", () => {
  it("publishes a Desktop-confirmed title and follows subsequent title events", async () => {
    const actions: Parameters<typeof desktopAction>[0][] = [];
    const { bridge, gateway, port } = await start(undefined, undefined, { desktopOnly: true }, async action => {
      actions.push(action);
      return { thread_id: action.threadId, title: "新标题 📝" };
    });
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${Buffer.from(token).toString("base64url")}`],
      { origin: "capacitor://localhost" });
    const messages: Array<{ type: string; upserts?: Array<{ id: string; name: string }> }> = [];
    ws.on("message", data => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    ws.send(JSON.stringify({ type: "threads.sync" }));
    await waitFor(() => messages.some(message => message.type === "threads.snapshot"));
    expect(await gateway.renameThread("thread-1", "新标题 📝")).toEqual({
      threadId: "thread-1", title: "新标题 📝", scope: "desktop",
    });
    expect(actions).toEqual([{ action: "native-rename", threadId: "thread-1", title: "新标题 📝" }]);
    await waitFor(() => messages.some(message => message.upserts?.some(row => row.id === "thread-1" && row.name === "新标题 📝")));
    bridge.emit("notification", { method: "thread/name/updated", params: { threadId: "thread-1", threadName: "电脑端标题" } });
    await waitFor(() => messages.some(message => message.upserts?.some(row => row.id === "thread-1" && row.name === "电脑端标题")));
    ws.close();
  });

  it("checks the persisted title after the app-server fallback and avoids a second write on an uncertain native result", async () => {
    let uncertain = false;
    const { bridge, gateway } = await start(undefined, undefined, { desktopOnly: true }, async () => {
      if (uncertain) throw new DesktopActionError("未知回执", true);
      throw new DesktopActionError("接口不可用", false, "desktop_rename_unavailable");
    });
    let saved = "Original";
    const fallback = bridge.request.bind(bridge);
    bridge.request = async (method, params) => {
      if (method === "thread/read") return { thread: { id: "thread-1", name: saved } };
      if (method === "thread/name/set") {
        expect(params).toEqual({ threadId: "thread-1", name: "修改后的标题" });
        saved = (params as { name: string }).name;
        return {};
      }
      return fallback(method, params);
    };
    expect(await gateway.renameThread("thread-1", "修改后的标题")).toMatchObject({ title: "修改后的标题", scope: "desktop" });
    uncertain = true;
    await expect(gateway.renameThread("thread-1", "不应该重试写入")).rejects.toThrow("未知回执");
    expect(saved).toBe("修改后的标题");
  });

  it("uses the confirmed Desktop archive for an idle conversation held by another writer", async () => {
    const actions: Parameters<typeof desktopAction>[0][] = [];
    const { bridge, port } = await start(undefined, undefined, { desktopOnly: true }, async action => {
      actions.push(action);
      return { thread_id: action.threadId };
    });
    const rpc = bridge.request.bind(bridge);
    bridge.request = async (method, params) => {
      const { threadId } = params as { threadId?: string };
      if (method === "thread/read") return { thread: { id: threadId,
        status: { type: threadId === "busy" ? "active" : "idle" }, turns: [] } };
      if (method === "thread/archive") {
        bridge.calls.push({ method, params });
        throw new AppServerRequestError("thread already has an active writer", -32600, null);
      }
      return rpc(method, params);
    };
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${Buffer.from(token).toString("base64url")}`],
      { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", data => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    for (const threadId of ["busy", "thread-1"]) {
      ws.send(JSON.stringify({ type: "archive.set", threadId, requestId: threadId, archived: true }));
      await waitFor(() => messages.some(message => message.requestId === threadId));
    }
    expect(messages.find(message => message.requestId === "busy")).toMatchObject({ type: "error" });
    expect(messages.find(message => message.requestId === "thread-1")).toMatchObject({
      type: "archive.result", threadId: "thread-1", archived: true,
    });
    expect(actions).toEqual([{ action: "native-archive", threadId: "thread-1" }]);
    expect(bridge.calls.filter(call => call.method === "thread/archive")).toMatchObject([{ params: { threadId: "thread-1" } }]);
    ws.close();
  });

  it("reports a child writer without leaking its ID, replaying an archive, or guessing from the error code", async () => {
    const child = "11111111-2222-4333-8444-555555555555";
    const { bridge, port } = await start(undefined, undefined, { desktopOnly: true }, async action => {
      if (action.action === "native-archive") throw new DesktopActionError("occupied", false, "desktop_archive_occupied");
      return {};
    });
    const fallback = bridge.request.bind(bridge);
    let attempts = 0;
    bridge.request = async (method, params) => {
      const { threadId } = params as { threadId?: string };
      if (method === "thread/read") return { thread: { id: threadId, status: { type: "idle" }, turns: [] } };
      if (method === "thread/archive") {
        attempts++;
        throw new AppServerRequestError(threadId === "other" ? "invalid request" : "thread " + child + " already has an active writer", -32600, null);
      }
      return fallback(method, params);
    };
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${Buffer.from(token).toString("base64url")}`],
      { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", data => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    for (const threadId of ["parent", "other"]) {
      ws.send(JSON.stringify({ type: "archive.set", threadId, requestId: threadId, archived: true }));
      await waitFor(() => messages.some(m => m.requestId === threadId));
    }
    const error = messages.find(m => m.requestId === "parent");
    expect(error).toMatchObject({ type: "error", code: "archive_child_busy", message: expect.stringContaining("子对话") });
    expect(JSON.stringify(error)).not.toContain(child);
    expect(messages.find(m => m.requestId === "other")).toMatchObject({ type: "error", code: "request_failed" });
    expect(attempts).toBe(2);
    ws.close();
  });

  it("recovers phone ownership from thread details when a fresh list omits the mobile source", async () => {
  const { bridge, port } = await start(undefined, undefined, { desktopOnly: true }, releasedDesktop);
    const request = bridge.request.bind(bridge);
    bridge.request = async (method, params) => {
      if (!["thread/read", "thread/resume", "turn/start"].includes(method)) return request(method, params);
      bridge.calls.push({ method, params });
      if (method === "turn/start") return { turn: { id: "resumed-mobile-turn" } };
      return { thread: { id: "thread-1", cwd: "/tmp", threadSource: "codex-remote-mobile" } };
    };
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${Buffer.from(token).toString("base64url")}`],
      { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", data => messages.push(JSON.parse(String(data))));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    const send = (message: object) => ws.send(JSON.stringify(message));
    send({ type: "threads.sync", requestId: "list-without-source" });
    await waitFor(() => messages.some(message => message.requestId === "list-without-source"));
    send({ type: "thread.open", requestId: "open-mobile-after-restart", threadId: "thread-1" });
    await waitFor(() => messages.some(message => message.requestId === "open-mobile-after-restart"));
    expect(messages.find(message => message.requestId === "open-mobile-after-restart")).toMatchObject({
      type: "thread", thread: { thread: { mobileManaged: true } },
    });
    send({ type: "turn.start", requestId: "resume-mobile-after-restart", threadId: "thread-1", text: "continue", clientUserMessageId: "resumed" });
    await waitFor(() => messages.some(message => message.requestId === "resume-mobile-after-restart"));
    expect(messages.find(message => message.requestId === "resume-mobile-after-restart")).toMatchObject({
      type: "turn.started", turn: { id: "resumed-mobile-turn" },
    });
    ws.close();
  });

  it("returns the verified Desktop project catalog when the legacy desktop IPC is offline", async () => {
    const desktop = new FakeDesktop();
    desktop.ready = desktop.owner = false;
    const calls: Parameters<typeof desktopAction>[0][] = [];
    const projects = [{ path: join(tmpdir(), "registered-project"), name: "Registered project" }];
    const { bridge, port } = await start(desktop, undefined, { desktopOnly: true }, async request => {
      calls.push(request);
      return { projects };
    });
    bridge.threadListData.unshift({
      id: "recent-mobile", name: "Mobile task", cwd: join(tmpdir(), "mobile"), updatedAt: 10,
      threadSource: "codex-remote-mobile-projectless",
    });
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${Buffer.from(token).toString("base64url")}`],
      { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", data => messages.push(JSON.parse(String(data))));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    ws.send(JSON.stringify({ type: "projects.list", requestId: "project-picker" }));
    await waitFor(() => messages.some(message => message.requestId === "project-picker"));
    expect(calls).toEqual([{ action: "projects", threadId: "thread-1" }]);
    expect(messages.find(message => message.requestId === "project-picker")).toMatchObject({ type: "projects", projects });
    expect(bridge.calls.some(call => call.method === "turn/start")).toBe(false);
    ws.close();
  });

  it("keeps quota errors distinct from retries and accepts a new turn after recovery", async () => {
    const { bridge, port } = await start();
    const request = bridge.request.bind(bridge);
    let available = false;
    bridge.request = async (method, params) => {
      if (method !== "turn/start") return request(method, params);
      if (!available) throw new AppServerRequestError("Turn rejected", -32000, { codexErrorInfo: "usageLimitExceeded" });
      return { turn: { id: "recovered-turn", status: "inProgress" } };
    };
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${Buffer.from(token).toString("base64url")}`],
      { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", data => messages.push(JSON.parse(String(data))));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    const send = (message: object) => ws.send(JSON.stringify(message));
    send({ type: "threads.sync", requestId: "initial-quota" });
    await waitFor(() => messages.some(message => message.requestId === "initial-quota"));

    const failedTurn = { id: "quota-turn", status: "failed", error: { codexErrorInfo: "usageLimitExceeded" } };
    bridge.emit("notification", { method: "turn/started", params: { threadId: "thread-1", turn: { id: "quota-turn" } } });
    bridge.emit("notification", { method: "error", params: { threadId: "thread-1", turnId: "quota-turn", error: failedTurn.error, willRetry: true } });
    await waitFor(() => messages.some(message => message.method === "error"));
    expect(messages.find(message => message.method === "error")).not.toMatchObject({ params: { quotaLimited: true } });
    bridge.emit("notification", { method: "turn/completed", params: { threadId: "thread-1", turn: failedTurn } });
    send({ type: "threads.sync", requestId: "after-quota" });
    await waitFor(() => messages.some(message => message.requestId === "after-quota"));
    expect(messages.find(message => message.requestId === "after-quota")).toMatchObject({
      threads: expect.arrayContaining([expect.objectContaining({ id: "thread-1", status: { type: "quotaLimited" } })]),
    });

    send({ type: "turn.start", requestId: "quota-refusal", threadId: "thread-1", text: "continue", clientUserMessageId: "quota-refusal" });
    await waitFor(() => messages.some(message => message.requestId === "quota-refusal"));
    expect(messages.find(message => message.requestId === "quota-refusal")).toMatchObject({
      type: "error", threadId: "thread-1", code: "usage_limit_reached",
    });
    available = true;
    send({ type: "turn.start", requestId: "quota-recovered", threadId: "thread-1", text: "continue", clientUserMessageId: "quota-recovered" });
    await waitFor(() => messages.some(message => message.requestId === "quota-recovered"));
    expect(messages.find(message => message.requestId === "quota-recovered")).toMatchObject({
      type: "turn.started", turn: { id: "recovered-turn" },
    });
    ws.close();
  });

  it("matches unassigned roots without overriding explicit projects or guessing shared paths", () => {
    const projects = desktopProjects({
      "local-projects": {
        p: { name: "One", rootPaths: ["D:/main", "E:/data", "E:/shared"] },
        q: { name: "Two", rootPaths: ["E:/data/sub", "E:/shared"] },
      },
      "thread-project-assignments": { moved: { projectKind: "local", projectId: "p" } },
    });
    const resolve = (cwd: string, id = "new") => projects.resolve({ cwd, id });
    expect(resolve("\\\\?\\e:\\DATA\\work")).toEqual({ projectId: "p", projectRoot: "D:/main", projectLabel: "One" });
    expect(resolve("E:/data/sub/app")?.projectId).toBe("q");
    expect(resolve("E:/data/sub/app", "moved")?.projectId).toBe("p");
    expect(resolve("E:/shared")).toBeUndefined();
    expect(resolve("E:/dataset")).toBeUndefined();
    expect(standaloneWorkspace("C:\\Users\\me\\Documents\\Codex\\2026-12-18\\check")).toBe(true);
    expect(standaloneWorkspace("D:/work/Codex/2026-12-18/check")).toBe(false);
  });

  it("publishes multi-root membership changes in one delta and keeps both roots together on incremental sync", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cmr-project-batch-"));
    closers.push(() => rm(directory, { recursive: true, force: true, maxRetries: 3 }));
    const file = join(directory, ".codex-global-state.json");
    const roots = [join(directory, "first"), join(directory, "second")];
    await writeFile(file, JSON.stringify({ "local-projects": {} }));
    const { bridge, port } = await start(undefined, undefined, { codexHome: directory, desktopOnly: true });
    bridge.threadListData = roots.map((cwd, i) => ({ id: `root-${i}`, cwd, updatedAt: i + 1 }));
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${Buffer.from(token).toString("base64url")}`]);
    const messages: Array<{ type: string; requestId?: string; version: number; upserts?: unknown[] }> = [];
    ws.on("message", data => messages.push(JSON.parse(data.toString())));
    await waitFor(() => messages.some(message => message.type === "welcome"));
    ws.send(JSON.stringify({ type: "threads.sync", requestId: "initial" }));
    await waitFor(() => messages.some(message => message.requestId === "initial"));
    const baseVersion = messages.find(message => message.requestId === "initial")!.version;
    expect(messages.find(message => message.requestId === "initial")).toHaveProperty("desktopProjectMap", []);

    await writeFile(file, JSON.stringify({ "local-projects": { shared: { name: "随行台", rootPaths: roots } } }));
    ws.send(JSON.stringify({ type: "threads.sync", requestId: "catch-up", knownVersion: baseVersion }));
    await waitFor(() => messages.some(message => message.requestId === "catch-up"));
    const broadcasts = messages.filter(message => message.type === "threads.delta" && !message.requestId);
    expect(broadcasts).toHaveLength(1);
    const rows = roots.map((cwd, i) => expect.objectContaining({
      id: `root-${i}`, cwd, projectId: "shared", projectLabel: "随行台", projectRoot: roots[0],
    }));
    for (const change of [broadcasts[0], messages.find(message => message.requestId === "catch-up")]) {
      expect(change).toMatchObject({ type: "threads.delta", baseVersion, version: broadcasts[0].version,
        desktopProjectMap: [{ id: "shared", name: "随行台", rootPaths: roots }] });
      expect(change?.upserts).toHaveLength(2);
      expect(change?.upserts).toEqual(expect.arrayContaining(rows));
    }
    expect(broadcasts[0].version).toBeGreaterThan(baseVersion);
    ws.close();
  });

  it("sends all Desktop roots on list and sync and pushes catalog-only changes without a thread update", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cmr-project-catalog-"));
    closers.push(() => rm(directory, { recursive: true, force: true, maxRetries: 3 }));
    const file = join(directory, ".codex-global-state.json");
    const first = join(directory, "first");
    const second = join(directory, "second");
    const write = (name: string, roots: string[]) => writeFile(file, JSON.stringify({
      "local-projects": { a: { name, rootPaths: roots, privateField: "omit" }, b: { name: "Shared", rootPaths: [second] } },
      "thread-project-assignments": { unrelated: { projectKind: "local", projectId: "a" } },
    }));
    const { bridge, port } = await start(undefined, undefined, { codexHome: directory, desktopOnly: true });
    bridge.threadListData = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${Buffer.from(token).toString("base64url")}`]);
    const messages: Array<{ type: string; requestId?: string; version: number; desktopProjectMap?: unknown[] }> = [];
    ws.on("message", data => messages.push(JSON.parse(data.toString())));
    await waitFor(() => messages.some(message => message.type === "welcome"));
    const read = async (requestId: string, knownVersion?: number, type = "threads.sync") => {
      ws.send(JSON.stringify({ type, requestId, knownVersion }));
      await waitFor(() => messages.some(message => message.requestId === requestId));
      return messages.find(message => message.requestId === requestId)!;
    };
    const missing = await read("initial");
    expect(missing).not.toHaveProperty("desktopProjectMap");
    await write(" Shared ", [first, second]);
    const expected = [{ id: "a", name: "Shared", rootPaths: [first, second] }, { id: "b", name: "Shared", rootPaths: [second] }];
    expect((await read("snapshot")).desktopProjectMap).toEqual(expected);
    expect((await read("legacy", undefined, "threads.list")).desktopProjectMap).toEqual(expected);
    expect(await read("unchanged", missing.version)).toMatchObject({ type: "threads.delta", upserts: [], desktopProjectMap: expected });
    const pushed = () => messages.filter(m => m.type === "threads.delta" && !m.requestId);
    expect(pushed()).toHaveLength(1);
    await write("Shared", [first, join(directory, "other-root")]);
    await waitFor(() => pushed().length === 2, 2200);
    expect(pushed()[1]).toMatchObject({ baseVersion: missing.version, version: missing.version, upserts: [],
      desktopProjectMap: [{ id: "a", name: "Shared", rootPaths: [first, join(directory, "other-root")] }, expected[1]] });
    await write("Renamed", [first, join(directory, "other-root")]);
    const renamed = (await read("renamed")).desktopProjectMap;
    expect(renamed?.[0]).toMatchObject({ name: "Renamed" });
    expect(pushed()).toHaveLength(3);
    const partials = ["{", "{}", '{"local-projects":null}', '{"local-projects":{"a":null}}',
      JSON.stringify({ "local-projects": { a: { name: "Incomplete", rootPaths: [first] }, b: { name: "", rootPaths: [second] } } }),
      JSON.stringify({ "local-projects": { a: { name: "Incomplete", rootPaths: [first, "relative"] } } }),
      JSON.stringify({ "local-projects": { a: { name: "Incomplete", rootPaths: "wrong-type" } } })];
    for (const [i, partial] of partials.entries()) {
      await writeFile(file, partial);
      expect((await read("partial-" + i)).desktopProjectMap).toEqual(renamed);
    }
    expect(pushed()).toHaveLength(3);
    await writeFile(file, '{"local-projects":{}}');
    expect((await read("cleared")).desktopProjectMap).toEqual([]);
    expect(pushed()[3]?.desktopProjectMap).toEqual([]);
    ws.close();
  });

  it.each([true, false])("preserves Desktop assignments on restored and live snapshots before list sync (state readable: %s)", async readable => {
    const directory = await mkdtemp(join(tmpdir(), "cmr-project-restore-"));
    closers.push(() => rm(directory, { recursive: true, force: true, maxRetries: 3 }));
    const cwd = join(directory, "another");
    if (readable) await writeFile(join(directory, ".codex-global-state.json"), JSON.stringify({
      "local-projects": { shared: { name: "随行台", rootPaths: [directory] }, other: { name: "Other", rootPaths: [cwd] } },
      "thread-project-assignments": { "thread-1": { projectKind: "local", projectId: "shared" } },
    }));
    const desktop = new FakeDesktop();
    const original = { id: "thread-1", cwd, projectId: "from-ipc", projectLabel: "IPC", projectRoot: cwd };
    desktop.conversation = { ...desktop.conversation, ...original };
    const { port } = await start(desktop, undefined, { codexHome: directory, desktopOnly: true });
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${Buffer.from(token).toString("base64url")}`]);
    const messages: Array<{ type: string; method?: string; syncVersion?: string; latestCursor?: number; params?: { thread?: unknown } }> = [];
    ws.on("message", data => messages.push(JSON.parse(data.toString())));
    await waitFor(() => messages.some(message => message.type === "welcome"));
    const welcome = messages.find(message => message.type === "welcome")!;
    ws.send(JSON.stringify({ type: "sync.resume", requestId: "restore", syncVersion: welcome.syncVersion,
      cursor: welcome.latestCursor, threadIds: ["thread-1"] }));
    const snapshots = () => messages.filter(message => message.method === "desktop/threadSnapshot").map(message => message.params?.thread);
    await waitFor(() => snapshots().length === 1);
    desktop.emit("snapshot", { ...desktop.conversation, name: "updated" });
    await waitFor(() => snapshots().length === 2);
    const membership = readable ? { id: "thread-1", cwd, projectless: false, projectLabel: "随行台", projectId: "shared", projectRoot: directory } : original;
    expect(snapshots()).toMatchObject([membership, { ...membership, name: "updated" }]);
    ws.close();
  });

  it("publishes project membership on the first list and pushes changes without opening the thread", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cmr-project-membership-"));
    closers.push(() => rm(directory, { recursive: true, force: true, maxRetries: 3 }));
    const stateFile = join(directory, ".codex-global-state.json");
    const state = (name: string, projectless: string[]) => JSON.stringify({
      "projectless-thread-ids": projectless,
      "local-projects": { alpha: { name, rootPaths: [directory, "other-root"] } },
      "thread-project-assignments": {
        "thread-1": { projectId: "alpha", projectKind: "local" },
        "new-thread": { projectId: "alpha", projectKind: "local" },
      },
    });
    await writeFile(stateFile, state("随行台", ["thread-1"]));
    const { bridge, port } = await start(undefined, undefined, { codexHome: directory, desktopOnly: true });
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${Buffer.from(token).toString("base64url")}`],
      { origin: "capacitor://localhost" });
    const messages: Array<{ type: string; requestId?: string; upserts?: Array<{ id: string; projectless?: boolean; projectLabel?: string }> }> = [];
    ws.on("message", data => messages.push(JSON.parse(String(data))));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    ws.send(JSON.stringify({ type: "threads.sync", requestId: "initial" }));
    await waitFor(() => messages.some(message => message.requestId === "initial"));
    expect(messages.find(message => message.requestId === "initial")).toMatchObject({
      threads: expect.arrayContaining([expect.objectContaining({ id: "thread-1", projectless: true })]),
    });

    bridge.emit("notification", { method: "thread/started", params: { thread: {
      id: "new-thread", cwd: directory, name: "Untitled", updatedAt: 3,
    } } });
    await writeFile(stateFile, state("随行台", ["new-thread"]));
    const changesFor = (id: string) => messages.flatMap(message => message.upserts ?? []).filter(item => item.id === id);
    await waitFor(() => changesFor("new-thread").length > 0 && changesFor("thread-1").length > 0, 2200);
    expect(changesFor("new-thread")[0]?.projectless).toBe(true);
    expect(changesFor("new-thread")[0]?.projectLabel).toBeUndefined();
    expect(changesFor("thread-1").at(-1)).toMatchObject({ projectless: false, projectLabel: "随行台", projectId: "alpha", projectRoot: directory });
    await writeFile(stateFile, state("桌面改名", ["new-thread"]));
    await waitFor(() => changesFor("thread-1").at(-1)?.projectLabel === "桌面改名", 2200);
    await writeFile(stateFile, state("", ["new-thread"]));
    await waitFor(() => changesFor("thread-1").at(-1)?.projectLabel === undefined, 2200);
    expect(bridge.calls.every(call => call.method !== "thread/read")).toBe(true);
    ws.close();
  });

  it("classifies standalone chats in the first list and stages a model while Desktop owns the chat", async () => {
    const desktop = new FakeDesktop();
  const { bridge, port } = await start(desktop, undefined, { desktopOnly: true }, releasedDesktop);
    const cwd = join(tmpdir(), "other-companion-install", "mobile-workspaces", "12345678-1234-4123-8123-123456789abc");
    const row = { id: "standalone", cwd, name: "Standalone", status: { type: "notLoaded" } };
    bridge.threadListData.unshift(row, { ...row, id: "real-project", name: "Real project" });
    const request = bridge.request.bind(bridge);
    bridge.request = async (method, params) => {
      const { threadId } = params as { threadId?: string };
      if (method === "thread/read" && ["standalone", "real-project"].includes(threadId ?? "")) {
        bridge.calls.push({ method, params });
        return { thread: { ...row, id: threadId, threadSource: threadId === "standalone" ? "codex-remote-mobile-projectless" : null } };
      }
      if (threadId === "standalone" && ["thread/resume", "turn/start"].includes(method)) {
        bridge.calls.push({ method, params });
        return method === "thread/resume" ? { thread: row } : { turn: { id: "new-turn" } };
      }
      return request(method, params);
    };
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${Buffer.from(token).toString("base64url")}`],
      { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", data => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    const send = (message: unknown) => ws.send(JSON.stringify(message));
    send({ type: "threads.list", requestId: "list" });
    await waitFor(() => messages.some(message => message.requestId === "list"));
    const list = messages.find(message => message.requestId === "list")?.threads as Array<Record<string, unknown>>;
    expect(list.find(thread => thread.id === "standalone")).toMatchObject({ projectless: true, mobileManaged: true });
    expect(list.find(thread => thread.id === "real-project")?.projectless).not.toBe(true);

    send({ type: "thread.settings", threadId: "standalone", model: "model-1", effort: "medium", requestId: "pick" });
    await waitFor(() => messages.some(message => message.requestId === "pick"));
    expect(messages.find(message => message.requestId === "pick")).toMatchObject({
      type: "thread.settings.updated", settings: { model: "model-1", effort: "medium" },
    });
    expect(bridge.calls.some(call => ["thread/settings/update", "thread/resume"].includes(call.method))).toBe(false);
    desktop.owner = false;
    send({ type: "turn.start", threadId: "standalone", text: "New prompt", requestId: "next", clientUserMessageId: "next" });
    await waitFor(() => messages.some(message => message.requestId === "next"));
    expect(messages.find(message => message.requestId === "next")?.type).toBe("turn.started");
    expect(bridge.calls.find(call => call.method === "turn/start")?.params).toMatchObject({ model: "model-1", effort: "medium" });
    ws.close();
  });

it("never creates a mobile writer when desktop creation fails or cannot carry the first message", async () => {
  const actions: string[] = [];
  const { port, bridge } = await start(undefined, undefined, { desktopOnly: true }, async request => {
    actions.push(request.action);
    throw new Error("Desktop unavailable");
  });
  const send = await mockOwner(port);
  const first = { type: "thread.start", preferDesktop: true, cwd: tmpdir(), prompt: "first" };
  for (const mobileManaged of [true, false]) {
    expect(await send({ ...first, mobileManaged })).toMatchObject({ type: "error", code: "desktop_create_unavailable" });
    expect(await send({ ...first, mobileManaged, modelProvider: "custom" })).toMatchObject({ type: "error", code: "desktop_create_unavailable" });
    expect(await send({ ...first, mobileManaged, attachments: [{ uploadId: "draft" }] }))
      .toMatchObject({ type: "error", code: "creation_attachments_unsupported" });
  }
  expect(actions).toEqual(["native-create-check", "native-create-check"]);
  expect(bridge.calls.some(call => ["thread/start", "thread/resume", "turn/start"].includes(call.method))).toBe(false);
});

it("does not resume a former mobile conversation from history, a stale queue or unconfirmed desktop state", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cmr-detached-"));
  closers.push(async () => rm(directory, { recursive: true, force: true }));
  const promptQueueFile = join(directory, "queue.json");
  const queue = await PromptQueueStore.create(promptQueueFile);
  const threadId = "thread-1";
  const queued = await queue.enqueue({ threadId, text: "later", clientUserMessageId: "pending", turnParams: { threadId } });
  let status = "offline";
  const { port, bridge } = await start(undefined, queue, { desktopOnly: true, promptQueueFile }, async request => {
    if (request.action !== "native-read" || status === "offline") throw new Error("unavailable");
    if (status === "unknown") return {};
    if (status === "wrong") return { snapshot: { thread: { id: "different", status: { type: "notLoaded" } }, turns: [] } };
    return { snapshot: { thread: { id: threadId, status: { type: status } }, turns: [] } };
  });
  const request = bridge.request.bind(bridge);
  bridge.request = async (method, params) => method === "thread/read"
    ? { thread: { id: threadId, threadSource: "codex-remote-mobile", status: { type: "notLoaded" } } }
    : request(method, params);
  const send = await mockOwner(port);
  expect(await send({ type: "thread.open", threadId })).toMatchObject({ type: "thread" });
  expect(await send({ type: "prompt.queue.list", threadId })).toMatchObject({ items: [{ id: queued.id, status: "queued" }] });
  for (status of ["offline", "idle", "active", "unknown", "wrong"]) {
    for (const operation of [{ type: "thread.compact" }, { type: "thread.settings", summary: "concise" },
      { type: "turn.start", text: "next", clientUserMessageId: "send-" + status }]) {
      expect(await send({ ...operation, threadId })).toMatchObject({ type: "error", code: "desktop_owns_thread" });
    }
  }
  expect(await send({ type: "prompt.queue.promote", itemId: queued.id })).toMatchObject({ type: "error", code: "desktop_owns_thread" });
  expect(queue.list(threadId)).toMatchObject([{ status: "paused" }]);
  expect(await send({ type: "thread.handoff", threadId })).toMatchObject({ type: "error", code: "thread_busy" });
  expect(bridge.calls.some(call => ["thread/resume", "thread/settings/update", "thread/compact/start", "turn/start"].includes(call.method))).toBe(false);
});

it.each([true, false])("submits only once through Desktop (lost receipt: %s)", async lostReceipt => {
    const actions: string[] = [];
    const { bridge, port } = await start(undefined, undefined, { desktopOnly: true }, async request => {
      actions.push(request.action);
      if (request.action === "create") {
        if (lostReceipt) throw new Error("lost creation receipt");
        return { thread_id: "desktop-new" };
      }
      return {};
    });
    const fallback = bridge.request.bind(bridge);
    bridge.request = async (method, params) => method === "thread/read"
      ? { thread: { id: "desktop-new", cwd: tmpdir(), status: { type: "notLoaded" } } }
      : fallback(method, params);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${Buffer.from(token).toString("base64url")}`], { origin: "capacitor://localhost" });
    closers.push(async () => { ws.terminate(); });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", data => messages.push(JSON.parse(String(data))));
    await waitFor(() => messages.some(message => message.type === "welcome"));
    ws.send(JSON.stringify({ type: "thread.start", requestId: "create", mobileManaged: true, preferDesktop: true,
      cwd: tmpdir(), prompt: "first" }));
    await waitFor(() => messages.some(message => message.requestId === "create"));
    expect(actions.filter(name => name === "native-create-check" || name === "create")).toEqual(["native-create-check", "create"]);
    expect(messages.find(message => message.requestId === "create")?.type).toBe(lostReceipt ? "error" : "thread");
    expect(bridge.calls.some(call => call.method === "thread/start" || call.method === "turn/start")).toBe(false);
  });

  it("manages a mobile-created thread inside the desktop host and releases it after the queue finishes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cmr-managed-thread-"));
    closers.push(async () => rm(directory, { recursive: true, force: true, maxRetries: 3 }));
    const queue = await PromptQueueStore.create(join(directory, "queue.json"));
    const actions: string[] = [];
    const { bridge, port } = await start(undefined, queue, { desktopOnly: true, promptQueueFile: join(directory, "queue.json") }, async request => {
      actions.push(request.action);
      if (request.action === "native-create-check") throw new Error("desktop unavailable");
      return {};
    });
    const thread = { id: "managed", cwd: directory, model: "model-1", reasoningEffort: "medium", threadSource: "codex-remote-mobile", status: { type: "notLoaded" } };
    let releases = 0;
    let started = 0;
    let persisted = false;
    const request = bridge.request.bind(bridge);
    bridge.request = async (method, params) => {
      if (method === "thread/unsubscribe" && ++releases === 1) throw new Error("temporary failure");
      if (!["thread/start", "turn/start", "thread/read", "thread/turns/list"].includes(method)) return request(method, params);
      bridge.calls.push({ method, params });
      if (method === "turn/start") return { turn: { id: `mobile-turn-${++started}` } };
      if (method === "thread/read" && !persisted) throw new Error("failed to read session metadata: rollout is empty (-32603)");
      if (method === "thread/turns/list") return { data: [{ id: "mobile-turn-1", status: "inProgress", items: [] }], nextCursor: null };
      return { thread };
    };
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", data => messages.push(JSON.parse(String(data))));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    const send = (value: Record<string, unknown>) => ws.send(JSON.stringify(value));
  send({ type: "thread.start", requestId: "new", mobileManaged: true, preferDesktop: false, cwd: directory, prompt: "first" });
    await waitFor(() => messages.some(message => message.requestId === "new"));
  expect(actions).not.toContain("native-create-check");
    expect(actions).not.toContain("create");
    send({ type: "thread.handoff", requestId: "busy", threadId: "managed" });
    await waitFor(() => messages.some(message => message.requestId === "busy"));
    expect(messages.find(message => message.requestId === "busy")).toMatchObject({ type: "error", code: "thread_busy" });
    expect(releases).toBe(0);
    expect(messages.find(message => message.requestId === "new")).toMatchObject({ type: "thread",
      thread: { thread: { mobileManaged: true, mobileRuntimeActive: true, mobileActiveTurnId: "mobile-turn-1", turns: [
        { id: "mobile-turn-1", items: [{ type: "userMessage", deliveryAcknowledged: true, content: [{ type: "text", text: "first" }] }] },
      ] } } });
    expect(bridge.calls.some(call => call.method === "thread/read")).toBe(false);
    send({ type: "thread.open", requestId: "reopen-before-write", threadId: "managed" });
    await waitFor(() => messages.some(message => message.requestId === "reopen-before-write"));
    expect(messages.find(message => message.requestId === "reopen-before-write")).toMatchObject({ type: "thread" });
    expect(started).toBe(1);
    persisted = true;

    const questions = [{ id: "happy", question: "Which option?", options: [{ label: "One" }] }];
    bridge.emit("serverRequest", { id: 55, method: "item/tool/requestUserInput", params: { threadId: "managed", turnId: "mobile-turn-1", questions } });
    await waitFor(() => messages.some(message => message.type === "approval"));
    expect(messages.find(message => message.type === "approval")).toMatchObject({
      approval: { requestId: 55, method: "item/tool/requestUserInput", threadId: "managed" },
    });
    send({ type: "approval.resolve", approvalRequestId: 55, decision: { kind: "answerQuestions", answers: { happy: "One" } } });
    await waitFor(() => bridge.responses.some(response => response.id === 55));
    expect(bridge.responses).toContainEqual({ id: 55, result: { answers: { happy: { answers: ["One"] } } } });
    send({ type: "turn.start", threadId: "managed", requestId: "stale", text: "old", deliveryMode: "steer", expectedTurnId: "old", clientUserMessageId: "old" });
    await waitFor(() => messages.some(message => message.requestId === "stale" && message.code === "no_active_turn"));
    send({ type: "turn.start", threadId: "managed", requestId: "steer", text: "now", deliveryMode: "steer", expectedTurnId: "mobile-turn-1", clientUserMessageId: "steer" });
    await waitFor(() => bridge.calls.some(call => call.method === "turn/steer"));
    expect(bridge.calls.filter(call => call.method === "turn/steer")).toMatchObject([{ params: { expectedTurnId: "mobile-turn-1" } }]);
    send({ type: "turn.start", threadId: "managed", requestId: "queue", text: "next", deliveryMode: "queue", clientUserMessageId: "queue" });
    await waitFor(() => messages.some(message => message.type === "prompt.queued"));
    expect(started).toBe(1);
    bridge.emit("notification", { method: "turn/completed", params: { threadId: "managed", turn: { id: "mobile-turn-1", status: "completed" } } });
    await waitFor(() => started === 2 && queue.list("managed").length === 0);
    expect(bridge.calls.some(call => call.method === "thread/unsubscribe")).toBe(false);
    send({ type: "turn.interrupt", threadId: "managed", turnId: "mobile-turn-2" });
    await waitFor(() => bridge.calls.some(call => call.method === "turn/interrupt"));
    expect(bridge.calls.find(call => call.method === "turn/interrupt")).toMatchObject({ params: { threadId: "managed", turnId: "mobile-turn-2" } });
    bridge.emit("notification", { method: "turn/completed", params: { threadId: "managed", turn: { id: "mobile-turn-2", status: "interrupted" } } });
    await waitFor(() => bridge.calls.some(call => call.method === "thread/unsubscribe"), 2500);
    expect(releases).toBe(2);
    thread.status.type = "active";
    send({ type: "thread.handoff", requestId: "still-active", threadId: "managed" });
    await waitFor(() => messages.some(message => message.requestId === "still-active"));
    expect(messages.find(message => message.requestId === "still-active")).toMatchObject({ type: "error", code: "handoff_busy" });
    expect(actions).not.toContain("open");
    thread.status.type = "notLoaded";
    send({ type: "thread.handoff", requestId: "idle", threadId: "managed" });
    await waitFor(() => messages.some(message => message.requestId === "idle"), 2500);
    expect(messages.find(message => message.requestId === "idle")).toMatchObject({ type: "thread.handoff.done", opened: true });
    expect(actions.filter(action => action === "open")).toHaveLength(1);
    expect(started).toBe(2);
  const afterHandoff = await mockOwner(port);
  expect(await afterHandoff({ type: "thread.open", threadId: "managed" }))
    .toMatchObject({ type: "thread", thread: { thread: { mobileManaged: false } } });
  expect(await afterHandoff({ type: "turn.start", threadId: "managed", text: "after", clientUserMessageId: "after" }))
    .toMatchObject({ type: "turn.started" });
  expect(actions).toContain("native-send");
  expect(bridge.calls.some(call => call.method === "thread/resume")).toBe(false);
  const restart = await start(undefined, queue, { desktopOnly: true, promptQueueFile: join(directory, "queue.json") }, releasedDesktop);
  restart.bridge.threadListData = [thread];
  const fallback = restart.bridge.request.bind(restart.bridge);
  restart.bridge.request = async (method, params) => method === "thread/read" ? { thread } : fallback(method, params);
  const reconnected = await mockOwner(restart.port);
  const list = await reconnected({ type: "threads.list" });
  expect(list.threads).toMatchObject([{ id: "managed", mobileManaged: false }]);
  const reopened = await reconnected({ type: "thread.open", threadId: "managed" });
  expect(reopened).toMatchObject({ type: "thread", thread: { thread: { mobileManaged: false } } });
  expect(reopened).not.toHaveProperty("thread.thread.threadSource");
  expect(await reconnected({ type: "thread.compact", threadId: "managed" })).toMatchObject({ type: "error" });
  expect(restart.bridge.calls.some(call => ["thread/resume", "thread/compact/start"].includes(call.method))).toBe(false);
    ws.close();
  });
  it("authenticates and sends thread data", async () => {
    const { bridge, port } = await start();
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    await waitFor(() => messages.some((message) => message.type === "welcome"));
    expect(bridge.calls.some((call) => call.method === "thread/list")).toBe(false);
    ws.send(JSON.stringify({ type: "threads.sync", requestId: "initial-sync" }));
    await waitFor(() => messages.some((message) => message.type === "threads.snapshot"));
    const threadsMessage = messages.find((message) => message.type === "threads.snapshot");
    const threads = threadsMessage?.threads as Array<{ id: string; parentThreadId: string | null; agentNickname: string | null }>;
    expect(threads.find((thread) => thread.id === "agent-1")).toMatchObject({ parentThreadId: "thread-1", agentNickname: "Meitner" });
    const listCall = bridge.calls.find((call) => call.method === "thread/list");
    expect(listCall?.params).toMatchObject({ sourceKinds: expect.arrayContaining(["appServer", "subAgent", "subAgentThreadSpawn"]) });
    ws.close();
  });



  it("refreshes an initially empty thread index after app-server reconnects", async () => {
    const { bridge, port } = await start();
    bridge.threadListData = [];
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });

    ws.send(JSON.stringify({ type: "threads.sync", requestId: "empty-index" }));
    await waitFor(() => messages.some((message) => message.type === "threads.snapshot" && message.requestId === "empty-index"));
    expect((messages.find((message) => message.requestId === "empty-index")?.threads as unknown[])).toHaveLength(0);

    bridge.threadListData = [{
      id: "windows-thread",
      name: "Windows task",
      preview: "Recovered",
      cwd: process.platform === "win32" ? "C:\\Users\\alice\\project" : "/tmp/project",
      modelProvider: "custom",
      updatedAt: 3,
      status: { type: "notLoaded" },
      source: "appServer",
    }];
    bridge.emit("ready");
    ws.send(JSON.stringify({ type: "threads.sync", requestId: "recovered-index" }));
    await waitFor(() => messages.some((message) => message.type === "threads.snapshot" && message.requestId === "recovered-index"));
    expect((messages.find((message) => message.requestId === "recovered-index")?.threads as Array<{ id: string }>)).toMatchObject([{ id: "windows-thread" }]);
    ws.close();
  });

  it("keeps an app-server turn active when Desktop has not loaded the task", async () => {
    const desktop = new FakeDesktop();
    desktop.conversation = {
      id: "thread-1",
      threadRuntimeStatus: { type: "notLoaded" },
      turns: [],
    };
    const { bridge, port } = await start(desktop);
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    ws.send(JSON.stringify({ type: "threads.sync", requestId: "initial-sync" }));
    await waitFor(() => messages.some((message) => message.type === "threads.snapshot"));
    const welcome = messages.find((message) => message.type === "welcome");
    ws.send(JSON.stringify({ type: "sync.resume", requestId: "subscribe", syncVersion: welcome?.syncVersion, cursor: welcome?.latestCursor, threadIds: ["thread-1"] }));
    await waitFor(() => messages.some((message) => message.type === "sync.replay" && message.requestId === "subscribe"));

    bridge.emit("notification", {
      method: "turn/started",
      params: { threadId: "thread-1", turn: { id: "turn-running", status: "inProgress" } },
    });
    desktop.emit("snapshot", desktop.conversation);
    await waitFor(() => messages.some((message) => {
      if (message.type !== "event" || message.method !== "desktop/threadSnapshot") return false;
      const params = message.params as { thread?: { status?: { type?: string } } } | undefined;
      return params?.thread?.status?.type === "active";
    }));

    const desktopSnapshot = messages.findLast((message) => {
      if (message.type !== "event" || message.method !== "desktop/threadSnapshot") return false;
      const params = message.params as { thread?: { status?: { type?: string } } } | undefined;
      return params?.thread?.status?.type === "active";
    });
    const desktopParams = desktopSnapshot?.params as { thread?: { status?: unknown; threadRuntimeStatus?: unknown } } | undefined;
    expect(desktopParams?.thread?.status).toEqual({ type: "active", activeFlags: [] });
    expect(desktopParams?.thread?.threadRuntimeStatus).toEqual({ type: "active", activeFlags: [] });

    ws.send(JSON.stringify({ type: "threads.list", requestId: "active-after-not-loaded" }));
    await waitFor(() => messages.some((message) => message.type === "threads" && message.requestId === "active-after-not-loaded"));
    const activeThreadsMessage = messages.find((message) => message.type === "threads" && message.requestId === "active-after-not-loaded");
    const activeThreads = activeThreadsMessage?.threads as Array<{ id: string; status: unknown }>;
    expect(activeThreads.find((thread) => thread.id === "thread-1")?.status).toEqual({ type: "active", activeFlags: [] });

    bridge.emit("notification", {
      method: "turn/completed",
      params: { threadId: "thread-1", turn: { id: "turn-running", status: "completed" } },
    });
    ws.send(JSON.stringify({ type: "threads.list", requestId: "idle-after-completed" }));
    await waitFor(() => messages.some((message) => message.type === "threads" && message.requestId === "idle-after-completed"));
    const idleThreadsMessage = messages.find((message) => message.type === "threads" && message.requestId === "idle-after-completed");
    const idleThreads = idleThreadsMessage?.threads as Array<{ id: string; status: unknown }>;
    expect(idleThreads.find((thread) => thread.id === "thread-1")?.status).toEqual({ type: "idle" });
    ws.close();
  });

  it("streams Desktop snapshots only to sockets subscribed to the active task", async () => {
    const desktop = new FakeDesktop();
    desktop.conversation = {
      id: "thread-1",
      cwd: process.platform === "win32" ? "C:\\Users\\alice\\project" : "/tmp/project",
      threadRuntimeStatus: { type: "active", activeFlags: [] },
      turns: [{ id: "turn-live", status: "inProgress", items: [{ id: "item-1", type: "agentMessage", text: "one" }] }],
    };
    const { port } = await start(desktop);
    const encoded = Buffer.from(token).toString("base64url");
    const subscribed = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const observer = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const subscribedMessages: Array<Record<string, unknown>> = [];
    const observerMessages: Array<Record<string, unknown>> = [];
    subscribed.on("message", (data) => subscribedMessages.push(JSON.parse(data.toString())));
    observer.on("message", (data) => observerMessages.push(JSON.parse(data.toString())));
    await Promise.all([
      new Promise<void>((resolve, reject) => { subscribed.once("open", resolve); subscribed.once("error", reject); }),
      new Promise<void>((resolve, reject) => { observer.once("open", resolve); observer.once("error", reject); }),
    ]);
    subscribed.send(JSON.stringify({ type: "thread.open", requestId: "desktop-open", threadId: "thread-1", historyLimit: 20 }));
    await waitFor(() => subscribedMessages.some((message) => message.type === "thread" && message.requestId === "desktop-open"));

    desktop.conversation = {
      ...desktop.conversation,
      turns: [{ id: "turn-live", status: "inProgress", items: [
        { id: "item-1", type: "agentMessage", text: "one" },
        { id: "item-2", type: "commandExecution", status: "inProgress" },
      ] }],
    };
    desktop.emit("snapshot", desktop.conversation);
    await waitFor(() => subscribedMessages.some((message) => message.type === "event" && message.method === "desktop/threadSnapshot"));
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(observerMessages.some((message) => message.type === "event" && message.method === "desktop/threadSnapshot")).toBe(false);
    const snapshot = subscribedMessages.findLast((message) => message.type === "event" && message.method === "desktop/threadSnapshot");
    const thread = (snapshot?.params as { thread?: { turns?: Array<{ items?: unknown[] }> } } | undefined)?.thread;
    expect(thread?.turns?.at(-1)?.items).toHaveLength(2);
    subscribed.close();
    observer.close();
  });

  it("recovers named Desktop chats missing from the regular list, verifies IDs and preserves existing agent metadata", async () => {
    const desktop = new FakeDesktop();
    desktop.owner = desktop.ready = false;
    const { gateway, port, bridge } = await start(desktop, undefined, { desktopOnly: true });
    const request = bridge.request.bind(bridge);
    let recent = false;
    const reads: string[] = [];
    bridge.request = async (method, params) => {
      const p = params as { useStateDbOnly?: boolean; archived?: boolean; cursor?: string; threadId: string; includeTurns?: boolean };
      if (method === "thread/list" && p.archived) return { data: [] };
      if (method === "thread/list" && p.useStateDbOnly) {
        if (recent) return { data: [{ id: "new", updatedAt: 22, name: "New" }] };
        if (!p.cursor) return { data: [{ id: "agent-1" }], nextCursor: "page2" };
        return { data: ["named", "named", "other", "stale", "mismatch", "child"].map(id => ({ id })) };
      }
      if (method !== "thread/read") return request(method, params);
      const id = p.threadId;
      reads.push(id);
      expect(p.includeTurns).toBe(false);
      if (id === "stale") throw new Error("gone");
      return { thread: { id: id === "mismatch" ? "wrong" : id, name: "New", cwd: "/project", updatedAt: 22,
        threadSource: id === "other" ? "user" : "agent_created_thread", parentThreadId: id === "child" ? "agent-1" : null } };
    };
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${Buffer.from(token).toString("base64url")}`]);
    const messages: Array<{type: string; threads?: {id: string}[]; upserts?: {id: string}[]}> = [];
    ws.on("message", data => messages.push(JSON.parse(data.toString())));
    await waitFor(() => messages.some(m => m.type === "welcome"));
    ws.send(JSON.stringify({ type: "threads.sync" }));
    await waitFor(() => messages.some(m => m.type === "threads.snapshot"));
    const snapshot = messages.find(m => m.type === "threads.snapshot")!.threads!;
    expect(snapshot.map(t => t.id).sort()).toEqual(["agent-1", "named", "thread-1"]);
    expect(snapshot.find(t => t.id === "agent-1")).toMatchObject({ parentThreadId: "thread-1" });
    expect(snapshot.find(t => t.id === "named")).toMatchObject({ name: "New", cwd: "/project" });
    recent = true;
    const refresh = () => (gateway as unknown as { refreshRecentDesktopThreads(): Promise<void> }).refreshRecentDesktopThreads();
    await refresh();
    await refresh();
    await waitFor(() => messages.some(m => m.type === "threads.delta"));
    expect(messages.flatMap(m => m.upserts ?? []).map(t => t.id)).toEqual(["new"]);
    expect(reads).toEqual(["named", "other", "stale", "mismatch", "child", "new"]);
    expect(bridge.calls.some(c => c.method === "thread/resume")).toBe(false);
    ws.close();
  });

  async function archiveFixture() {
    const desktop = new FakeDesktop();
    desktop.owner = desktop.ready = false;
    const { gateway, port, bridge } = await start(desktop, undefined, { desktopOnly: true });
    const request = bridge.request.bind(bridge);
    const rows = bridge.threadListData.map(row => ({ ...row, path: "C:\\codex\\sessions\\2026\\12\\24\\t.jsonl" }));
    bridge.threadListData = rows;
    const archived = { id: "thread-1", path: "C:\\codex\\archived_sessions\\t.jsonl" };
    let page: (cursor?: string) => unknown = () => ({ data: [] });
    bridge.request = async (method, params) => {
      const p = params as { archived?: boolean; cursor?: string };
      if (method === "thread/list" && p.archived) return page(p.cursor);
      return request(method, params);
    };
    async function connect() {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${Buffer.from(token).toString("base64url")}`]);
      const messages: Array<{ type: string; requestId?: string; version?: number;
        threads?: { id: string }[]; upserts?: { id: string }[]; removedIds?: string[] }> = [];
      ws.on("message", data => messages.push(JSON.parse(data.toString())));
      await waitFor(() => messages.some(m => m.type === "welcome"));
      async function sync(requestId: string, knownVersion?: number) {
        ws.send(JSON.stringify({ type: "threads.sync", requestId, knownVersion }));
        await waitFor(() => messages.some(m => m.requestId === requestId));
        return messages.find(m => m.requestId === requestId)!;
      }
      return { ws, messages, sync };
    }
    const client = await connect();
    const initial = await client.sync("initial");
    expect(initial.threads?.some(t => t.id === archived.id)).toBe(true);
    const scan = () => (gateway as unknown as { reconcileDesktopArchives(): Promise<void> }).reconcileDesktopArchives();
    return { ...client, bridge, desktop, connect, initial, scan, archived, rows,
      pages: (next: typeof page) => { page = next; } };
  }

  it("removes a Desktop archive on reconnect within the index TTL and restores it without IPC", async () => {
    const f = await archiveFixture();
    f.ws.close();
    f.bridge.threadListData = f.rows.slice(1);
    f.pages(cursor => cursor ? { data: [f.archived] } : { data: [], nextCursor: "page2" });
    const client = await f.connect();
    expect(await client.sync("reconnect", f.initial.version)).toMatchObject({ removedIds: ["thread-1"] });
    expect((await client.sync("snapshot")).threads?.map(t => t.id)).toEqual(["agent-1"]);
    f.pages(() => ({ data: [] }));
    await f.scan(); // Not seeing the archive alone is insufficient to restore it.
    expect((await client.sync("still-hidden")).threads?.map(t => t.id)).toEqual(["agent-1"]);
    f.bridge.threadListData = f.rows;
    await f.scan();
    await waitFor(() => client.messages.some(m => m.upserts?.some(t => t.id === "thread-1")));
    expect((await client.sync("restored")).threads?.map(t => t.id)).toContain("thread-1");
    expect(f.bridge.calls.some(c => c.method === "thread/resume")).toBe(false);
    client.ws.close();
  });

  it("broadcasts only confirmed archives, ignoring partial scans, unsupported filters and running turns", async () => {
    const f = await archiveFixture();
    f.pages(() => ({ data: [f.archived], nextCursor: "loop" }));
    await f.scan();
    f.pages(() => { throw new Error("offline"); });
    expect((await f.sync("offline")).threads).toHaveLength(2);
    expect(f.messages).toContainEqual(expect.objectContaining({ type: "codex.compatibility",
      status: expect.objectContaining({ diagnostics: expect.objectContaining({ archiveCheck: expect.objectContaining({ state: "unavailable" }) }) }) }));
    f.pages(() => ({ data: f.rows }));
    await f.scan();
    f.bridge.emit("notification", { method: "turn/started", params: { threadId: "agent-1", turn: { id: "busy" } } });
    f.pages(() => ({ data: [f.archived, { ...f.archived, id: "agent-1" }] }));
    await f.scan();
    await waitFor(() => f.messages.some(m => m.removedIds?.length));
    expect(f.messages.flatMap(m => m.removedIds ?? [])).toEqual(["thread-1"]);
    expect((await f.sync("busy")).threads?.map(t => t.id)).toEqual(["agent-1"]);
    expect(f.bridge.calls.some(c => ["turn/interrupt", "thread/archive", "thread/unarchive"].includes(c.method))).toBe(false);
    f.ws.close();
  });

  it("keeps an archive out of a full refresh and honors a live restore from app-server", async () => {
    const f = await archiveFixture();
    f.bridge.threadListData = f.rows.slice(1);
    f.pages(() => ({ data: [f.archived] }));
    f.bridge.emit("ready"); // Expire the index so replace() sees an omitted cached row.
    expect((await f.sync("full")).threads?.map(t => t.id)).toEqual(["agent-1"]);
    f.pages(() => ({ data: [] }));
    f.bridge.threadListData = f.rows;
    f.bridge.emit("notification", { method: "thread/unarchived", params: { threadId: "thread-1" } });
    await waitFor(() => f.messages.some(m => m.type === "threads.snapshot" && !m.requestId
      && m.threads?.some(t => t.id === "thread-1")));
    f.ws.close();
  });

  it("coalesces archive scans and lets a concurrent desktop restore win", async () => {
    const f = await archiveFixture();
    let finish!: (page: unknown) => void;
    let scans = 0;
    f.pages(() => { scans++; return new Promise(resolve => { finish = resolve; }); });
    const first = f.scan();
    const second = f.scan();
    f.desktop.emit("threadUnarchived", { conversationId: "thread-1" });
    finish({ data: [f.archived] });
    await Promise.all([first, second]);
    expect(scans).toBe(1);
    f.pages(() => ({ data: [] }));
    expect((await f.sync("after-race")).threads?.map(t => t.id)).toContain("thread-1");
    f.desktop.emit("threadArchived", { conversationId: "thread-1" });
    await waitFor(() => f.messages.some(m => m.removedIds?.includes("thread-1")));
    f.ws.close();
  });

  it("checks recent Desktop changes without replacing the full index on missing IPC", async () => {
    const desktop = new FakeDesktop();
    desktop.owner = desktop.ready = false;
    const { gateway, port, bridge } = await start(desktop, undefined, { desktopOnly: true });
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${Buffer.from(token).toString("base64url")}`]);
    const messages: Array<{type: string; upserts?: {id: string}[]}> = [];
    ws.on("message", data => messages.push(JSON.parse(data.toString())));
    await waitFor(() => messages.some(m => m.type === "welcome"));
    ws.send(JSON.stringify({ type: "threads.sync" }));
    await waitFor(() => messages.some(m => m.type === "threads.snapshot"));
    desktop.emit("unavailable");
    bridge.threadListData = [{ id: "new", name: "New", cwd: "/tmp", updatedAt: 10 }];
    const refresh = () => (gateway as unknown as { refreshRecentDesktopThreads(): Promise<void> }).refreshRecentDesktopThreads();
    await refresh();
    await refresh();
    await waitFor(() => messages.some(m => m.type === "threads.delta"));
    expect(messages.filter(m => m.type === "threads.snapshot")).toHaveLength(1);
    expect(messages.filter(m => m.type === "status")).toHaveLength(0);
    expect(messages.flatMap(m => m.upserts ?? []).map(t => t.id)).toEqual(["new"]);
    const lists = bridge.calls.filter(c => c.method === "thread/list" && !(c.params as { archived?: boolean }).archived);
    expect(lists.filter(c => !(c.params as { useStateDbOnly?: boolean }).useStateDbOnly)).toHaveLength(3);
    expect(lists.filter(c => (c.params as { useStateDbOnly?: boolean }).useStateDbOnly)).toHaveLength(3);
    ws.close();
  });

  it("rechecks only read contracts and exposes the launch and reconnection results to the owner", async () => {
    let probes = 0;
    const actions: string[] = [];
    const shared: SharedTurns = {
      async probe() { probes++; return true; }, reconnectSupport() { return "legacy"; },
      async read() { throw new Error("no conversation expected"); }, async control() { actions.push("unexpected"); }, close() {},
    };
    const { bridge, gateway } = await start(undefined, undefined, { desktopOnly: true }, async r => {
      actions.push(r.action);
      return { nativeTools: { send: true, create: false, open: true } };
    }, undefined, undefined, undefined, shared);
    const routes = { cli: false, shortcut: true, newerDesktop: true };
    gateway.setLauncherProbe(async () => routes);
    expect(await gateway.recheckCompatibility()).toBe(true);
    expect(await gateway.recheckCompatibility()).toBe(false);
    expect(probes).toBe(1);
    expect(actions).toEqual(process.platform === "win32" ? ["native-check"] : []);
    expect(bridge.calls.map(r => r.method)).toEqual(["thread/list", "model/list"]);
    const checked = gateway as unknown as { codexCompatibilityStatus(owner: boolean): { diagnostics?: unknown } };
    expect(checked.codexCompatibilityStatus(true).diagnostics).toMatchObject({
      launcher: routes, sharedReconnect: "legacy", sharedControl: "available", checkedAt: expect.any(Number),
    });
    expect(checked.codexCompatibilityStatus(false).diagnostics).toBeUndefined();
  });

  it.skipIf(process.platform !== "win32")("detects a desktop that becomes readable after the initial check", async () => {
    const desktop = new FakeDesktop();
    desktop.owner = desktop.ready = false;
    let available = false;
    const { gateway } = await start(desktop, undefined, { desktopOnly: true }, async request => {
      if (request.action !== "native-check" || !available) throw new Error("not ready");
      return {};
    });
    await gateway.checkCodexReadContracts();
    expect(gateway.desktopReadStatus()).toBeUndefined();
    available = true;
    const standby = gateway as unknown as { lastReaderCheck: number; checkStandbyReader(): Promise<void> };
    standby.lastReaderCheck = 0;
    await standby.checkStandbyReader();
    expect(gateway.desktopReadStatus()).toBe("standby");
    expect(desktop.ready).toBe(false);
  });

  it("drops stale Desktop active state when IPC goes offline", async () => {
    const desktop = new FakeDesktop();
    const { bridge, port } = await start(desktop);
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    desktop.emit("snapshot", desktop.conversation);
    await waitFor(() => messages.some((message) => message.type === "threads.delta"));
    bridge.threadListData = [{
      id: "thread-1", name: "Test", preview: "Hello", cwd: "/tmp", modelProvider: "custom", updatedAt: 10, status: { type: "notLoaded" }, source: "appServer",
    }];
    desktop.emit("offline");
    await waitFor(() => messages.some((message) => message.type === "threads.snapshot"));
    const refreshed = messages.findLast((message) => message.type === "threads.snapshot");
    const threads = refreshed?.threads as Array<{ id: string; status: unknown }>;
    expect(threads.find((thread) => thread.id === "thread-1")?.status).toEqual({ type: "notLoaded" });
    ws.close();
  });

  it("does not let an inactive status notification override a known running turn", async () => {
    const { bridge, port } = await start();
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });

    bridge.emit("notification", {
      method: "turn/started",
      params: { threadId: "thread-1", turn: { id: "turn-new", status: "inProgress" } },
    });
    bridge.emit("notification", {
      method: "thread/status/changed",
      params: { threadId: "thread-1", status: { type: "notLoaded" } },
    });
    await waitFor(() => messages.some((message) => message.type === "event" && message.method === "thread/status/changed"));
    const statusEvent = messages.findLast((message) => message.type === "event" && message.method === "thread/status/changed");
    expect((statusEvent?.params as { status?: unknown } | undefined)?.status).toEqual({ type: "active", activeFlags: [] });

    bridge.emit("notification", {
      method: "turn/completed",
      params: { threadId: "thread-1", turn: { id: "turn-old", status: "completed" } },
    });
    ws.send(JSON.stringify({ type: "threads.list", requestId: "stale-completion" }));
    await waitFor(() => messages.some((message) => message.type === "threads" && message.requestId === "stale-completion"));
    const threadsMessage = messages.find((message) => message.type === "threads" && message.requestId === "stale-completion");
    const threads = threadsMessage?.threads as Array<{ id: string; status: unknown }>;
    expect(threads.find((thread) => thread.id === "thread-1")?.status).toEqual({ type: "active", activeFlags: [] });
    ws.close();
  });

  async function startLargeHistory() {
    const { bridge, port } = await start();
    const original = bridge.request.bind(bridge);
    const item = { id: "command-1", type: "commandExecution", command: "example", aggregatedOutput: "数据".repeat(40_000) };
    const turn = { id: "turn-1", status: "completed", items: [item] };
    bridge.request = async (method, params) => method === "thread/turns/list"
      ? { data: (params as { threadId: string }).threadId === "thread-1" ? [turn] : [], nextCursor: null }
      : original(method, params);
    async function connect() {
      const encoded = Buffer.from(token).toString("base64url");
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
      type HistoryTurn = { items: Array<{ roveDetail?: { key: string }; aggregatedOutput?: string }> };
      const messages: Array<{
        type: string; requestId?: string; data?: string;
        thread?: { thread: { turns: HistoryTurn[] } }; turns?: HistoryTurn[];
      }> = [];
      ws.on("message", data => messages.push(JSON.parse(data.toString())));
      await waitFor(() => messages.some(row => row.type === "welcome"));
      const send = (message: object) => ws.send(JSON.stringify({ threadId: "thread-1", ...message }));
      async function request(requestId: string, message: object) {
        send({ ...message, requestId });
        await waitFor(() => messages.some(row => row.requestId === requestId));
        return messages.find(row => row.requestId === requestId)!;
      }
      return { ws, send, request };
    }
    return { item, connect };
  }

  it("previews large history and serves chunks only for the subscribed conversation", async () => {
    const { item, connect } = await startLargeHistory();
    const { ws, send, request } = await connect();
    const page = await request("open", { type: "thread.open", historyDetails: true });
    const bytes = Buffer.byteLength(JSON.stringify(item));
    expect(page).toMatchObject({ type: "thread", thread: { thread: { turns: [{ items: [
      { id: item.id, command: item.command, roveDetail: { bytes, key: expect.any(String) } },
    ] }] } } });
    expect(JSON.stringify(page)).not.toContain(item.aggregatedOutput);
    const key = page.thread!.thread.turns[0]!.items[0]!.roveDetail!.key;
    const detail = { type: "thread.item", key, offset: 0 };
    const first = await request("first", detail);
    expect(first).toMatchObject({ ...detail, bytes, threadId: "thread-1" });
    const part = Buffer.from(first.data!, "base64");
    expect(part.length).toBeLessThan(bytes);
    const second = await request("second", { ...detail, offset: part.length });
    expect(second).toMatchObject({ ...detail, offset: part.length, bytes, threadId: "thread-1" });
    expect(JSON.parse(Buffer.concat([part, Buffer.from(second.data!, "base64")]).toString())).toEqual(item);

    const other = await request("other", { type: "thread.history", threadId: "thread-2", historyDetails: true });
    expect(other.type).toBe("thread.history");
    await expect(request("cross-thread", { ...detail, threadId: "thread-2" })).resolves.toMatchObject({ type: "error", code: "item_expired" });
    send({ type: "thread.close" });
    await expect(request("closed", detail)).resolves.toMatchObject({ type: "error", code: "item_unavailable" });
    ws.close();
  });

  it("keeps large history intact on legacy sockets alongside a detail-aware phone", async () => {
    const { item, connect } = await startLargeHistory();
    const phone = await connect();
    const legacy = await connect();
    const preview = await phone.request("new", { type: "thread.open", historyDetails: true });
    expect(preview.type).toBe("thread");
    expect(preview.thread?.thread.turns[0]?.items[0]?.roveDetail).toBeDefined();
    const page = await legacy.request("old", { type: "thread.open" });
    expect(page.thread?.thread.turns[0]?.items[0]?.aggregatedOutput).toHaveLength(item.aggregatedOutput.length);
    expect(page.thread?.thread.turns[0]?.items[0]).toEqual(item);
    const older = await legacy.request("older", { type: "thread.history", cursor: "older" });
    expect(older.turns?.[0]?.items[0]?.aggregatedOutput).toHaveLength(item.aggregatedOutput.length);
    expect(older.turns?.[0]?.items[0]).toEqual(item);
    phone.ws.close();
    legacy.ws.close();
  });

  it("registers exact assistant images before sending recent, cached, older and live replies", async () => {
    const root = await mkdtemp(join(tmpdir(), "cmr-assistant-"));
    closers.push(() => rm(root, { recursive: true, force: true }));
    const storage = await mkdtemp(join(root, "allowed-"));
    const files = await FileTransferManager.create({ allowedRoots: [storage], uploadDirectory: storage,
      assistantImages: new AssistantImages(root) });
    const { bridge, port } = await start(undefined, undefined, undefined, undefined, files);
    const folder = join(root, "visualizations", "2026", "12", "18", "thread-1");
    await mkdir(folder, { recursive: true });
    const path = (name: string) => join(folder, name + ".png");
    const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    for (const name of ["new", "cached", "old", "live", "unseen"]) await writeFile(path(name), image);
    const item = (id: string) => ({ id, type: "agentMessage", phase: "final_answer", text: "![图](" + path(id) + ")" });
    const turn = (id: string) => ({ id, status: "completed", items: [item(id)] });
    const base = bridge.request.bind(bridge);
    bridge.request = async (method, params) => method === "thread/turns/list"
      ? (params as {cursor?: string}).cursor ? { data: [turn("old")], nextCursor: null }
        : { data: [turn("new"), turn("cached")], nextCursor: "older" }
      : base(method, params);
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', ["codex-mobile-v1", "token." + Buffer.from(token).toString("base64url")],
      { origin: "capacitor://localhost" });
    const messages: Record<string, unknown>[] = [];
    ws.on("message", data => messages.push(JSON.parse(data.toString())));
    try {
      await waitFor(() => messages.some(row => row.type === "welcome"));
      ws.send(JSON.stringify({ type: "thread.open", threadId: "thread-1", requestId: "recent", historyDetails: true, knownTurnIds: ["cached"] }));
      await waitFor(() => messages.some(row => row.type === "thread" && row.requestId === "recent"));
      for (const id of ["new", "cached"]) expect((await files.createDownloadTicket(path(id))).size).toBe(image.length);
      await expect(files.createDownloadTicket(path("old"))).rejects.toMatchObject({ httpStatus: 403 });
      ws.send(JSON.stringify({ type: "thread.history", threadId: "thread-1", cursor: "older", requestId: "past" }));
      await waitFor(() => messages.some(row => row.type === "thread.history" && row.requestId === "past"));
      expect((await files.createDownloadTicket(path("old"))).mimeType).toBe("image/png");
      bridge.emit("notification", { method: "item/completed", params: { threadId: "thread-1", item: item("live") } });
      const ticket = await files.createDownloadTicket(path("live"));
      expect(ticket.modifiedAt).toEqual(expect.any(Number));
      expect(ticket.oneTime).toBe(true);
      await expect(files.createDownloadTicket(path("unseen"))).rejects.toMatchObject({ httpStatus: 403 });
    } finally { ws.close(); }
  });

  it("opens recent history and pages older turns without a full resume payload", async () => {
    const root = await mkdtemp(join(tmpdir(), "cmr-desktop-image-"));
    closers.push(() => rm(root, { recursive: true, force: true }));
    const downloadsRoot = await mkdtemp(join(root, "allowed-"));
    const files = await FileTransferManager.create({ allowedRoots: [downloadsRoot], uploadDirectory: downloadsRoot });
    const imagePath = join(root, "clip.png");
    await writeFile(imagePath, Buffer.from([137, 80, 78, 71]));
    await expect(files.createDownloadTicket(imagePath)).rejects.toMatchObject({ code: "PATH_NOT_ALLOWED" });
    const { bridge, port } = await start(undefined, undefined, undefined, undefined, files);
    bridge.olderTurnImagePath = imagePath;
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });

    ws.send(JSON.stringify({ type: "thread.open", requestId: "open-page", threadId: "thread-1", historyLimit: 20, knownTurnIds: ["turn-new"] }));
    await waitFor(() => messages.some((message) => message.type === "thread" && message.requestId === "open-page"));
  expect(bridge.calls).toContainEqual({ method: "thread/read", params: { threadId: "thread-1", includeTurns: false } });
  expect(bridge.calls.some(call => call.method === "thread/resume")).toBe(false);
    expect(bridge.calls).toContainEqual({ method: "thread/turns/list", params: { threadId: "thread-1", limit: 20, sortDirection: "desc", itemsView: "full" } });
    expect(messages.find((message) => message.requestId === "open-page")?.history).toMatchObject({ nextCursor: "older", hasMore: true });
    expect(messages.find((message) => message.requestId === "open-page")?.thread).toMatchObject({
      thread: { turns: [{ id: "turn-new", items: [{ id: "reply-new", text: "Final reply" }] }] },
    });

    ws.send(JSON.stringify({ type: "thread.history", requestId: "older-page", threadId: "thread-1", cursor: "older", limit: 20, knownTurnIds: ["turn-old"] }));
    await waitFor(() => messages.some((message) => message.type === "thread.history" && message.requestId === "older-page"));
    expect(bridge.calls).toContainEqual({ method: "thread/turns/list", params: { threadId: "thread-1", cursor: "older", limit: 20, sortDirection: "desc", itemsView: "full" } });
    expect(messages.find((message) => message.requestId === "older-page")?.history).toMatchObject({ nextCursor: null, hasMore: false });
    expect(messages.find(message => message.requestId === "older-page")?.turns).toMatchObject([{ id: "turn-old", items: [
      { id: "image-old", type: "userMessage", content: [{ type: "localImage", path: imagePath }] },
      { id: "progress-old", type: "agentMessage", phase: "commentary", text: "Working" },
      { id: "reply-old", type: "agentMessage", phase: "final_answer", text: "Earlier final reply" },
    ] }]);
    await expect(files.createDownloadTicket(imagePath)).resolves.toMatchObject({ fileName: "clip.png", mimeType: "image/png" });
    expect(messages.some(message => (message.params as { item?: { id: string } } | undefined)?.item?.id === "progress-old")).toBe(false);
    ws.close();
  });

  it("lists models and workspace skills", async () => {
    const { bridge, port } = await start();
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    ws.send(JSON.stringify({ type: "models.list", requestId: "models-1" }));
    ws.send(JSON.stringify({ type: "skills.list", requestId: "skills-1", cwd: "/tmp" }));
    await waitFor(() => messages.some((message) => message.type === "models") && messages.some((message) => message.type === "skills"));
    const models = messages.find((message) => message.type === "models")?.models as Array<{ model: string }>;
    const skills = messages.find((message) => message.type === "skills")?.skills as Array<{ name: string; cwd: string }>;
    expect(models[0]?.model).toBe("model-1");
    expect(skills[0]).toMatchObject({ name: "review", cwd: "/tmp" });
    expect(bridge.calls).toContainEqual({ method: "skills/list", params: { cwds: ["/tmp"] } });
    ws.close();
  });

  it("never widens workspace permissions to filesystem root", async () => {
    const { bridge, port } = await start();
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    ws.send(JSON.stringify({ type: "threads.sync", requestId: "initial-sync" }));
    await waitFor(() => messages.some((message) => message.type === "threads.snapshot"));

    ws.send(JSON.stringify({ type: "thread.settings", requestId: "safe-cwd", threadId: "thread-1", permissionMode: "auto" }));
    await waitFor(() => bridge.calls.some((call) => call.method === "thread/settings/update"));
    expect(bridge.calls.find((call) => call.method === "thread/settings/update")?.params).toMatchObject({
      threadId: "thread-1",
      sandboxPolicy: { type: "workspaceWrite", writableRoots: ["/tmp"] },
    });

    ws.send(JSON.stringify({ type: "thread.settings", requestId: "missing-cwd", threadId: "unknown-thread", permissionMode: "auto" }));
    await waitFor(() => messages.some((message) => message.type === "error" && message.requestId === "missing-cwd"));
    expect(bridge.calls.filter((call) => call.method === "thread/settings/update")).toHaveLength(1);
    ws.close();
  });

  it("routes compact and model-aware turn requests", async () => {
    const { bridge, port } = await start();
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    ws.send(JSON.stringify({ type: "thread.compact", requestId: "compact-1", threadId: "thread-1" }));
    ws.send(JSON.stringify({ type: "thread.settings", requestId: "settings-1", threadId: "thread-1", model: "model-1", effort: "high", summary: "concise" }));
    ws.send(JSON.stringify({ type: "turn.start", requestId: "turn-1", threadId: "thread-1", text: "Review", model: "model-1", effort: "high", summary: "concise", skill: { name: "review", path: "/skills/review/SKILL.md" } }));
    await waitFor(() => messages.some((message) => message.type === "thread.compaction.accepted") && messages.some((message) => message.type === "thread.settings.updated") && messages.some((message) => message.type === "turn.started"));
    expect(bridge.calls).toContainEqual({ method: "thread/compact/start", params: { threadId: "thread-1" } });
    expect(bridge.calls).toContainEqual({ method: "thread/settings/update", params: { threadId: "thread-1", model: "model-1", effort: "high", summary: "concise" } });
    expect(bridge.calls).toContainEqual({
      method: "turn/start",
      params: {
        threadId: "thread-1",
        input: [{ type: "skill", name: "review", path: "/skills/review/SKILL.md" }, { type: "text", text: "Review", text_elements: [] }],
        model: "model-1",
        effort: "high",
        summary: "concise",
      },
    });
    ws.close();
  });

  it("sends an authoritative approval snapshot on reconnect", async () => {
    const { port } = await start();
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    await waitFor(() => messages.some((message) => message.type === "approvals.snapshot"));
    expect(messages.find((message) => message.type === "approvals.snapshot")).toMatchObject({ approvals: [] });
    ws.close();
  });

  it("suppresses mirrored app-server command approvals for Desktop-owned tasks but keeps MCP elicitations", async () => {
    const desktop = new FakeDesktop();
    const { bridge, gateway } = await start(desktop);
    desktop.emit("snapshot", desktop.conversation);
    bridge.emit("serverRequest", {
      id: 81,
      method: "item/commandExecution/requestApproval",
      params: { threadId: "thread-1", turnId: "turn-active", itemId: "command-1", command: "echo mirrored" },
    });
    bridge.emit("serverRequest", {
      id: 82,
      method: "mcpServer/elicitation/request",
      params: { threadId: "thread-1", turnId: "turn-active", message: "Allow Computer Use?" },
    });
    const approvals = (gateway as unknown as { approvals: Map<string | number, unknown> }).approvals;
    await waitFor(() => approvals.has(82));
    expect(approvals.has(81)).toBe(false);
    expect(approvals.has(82)).toBe(true);
  });

  it("clears an app-server approval when the corresponding item completes", async () => {
    const { bridge, gateway } = await start();
    bridge.emit("serverRequest", {
      id: 91,
      method: "item/commandExecution/requestApproval",
      params: { threadId: "thread-1", turnId: "turn-1", itemId: "command-1", command: "echo hi" },
    });
    const approvals = (gateway as unknown as { approvals: Map<string | number, unknown> }).approvals;
    await waitFor(() => approvals.has(91));
    bridge.emit("notification", {
      method: "item/completed",
      params: { threadId: "thread-1", turnId: "turn-1", item: { id: "command-1", status: "failed" } },
    });
    await waitFor(() => !approvals.has(91));
  });

  it("rejects an outdated approval scope and preserves number and string wire IDs", async () => {
    const { bridge, port } = await start();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${Buffer.from(token).toString("base64url")}`]);
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", data => messages.push(JSON.parse(data.toString())));
    await waitFor(() => messages.some(m => m.type === "welcome"));
    const method = "item/commandExecution/requestApproval";
    const scope = { method, threadId: "B", turnId: "new", itemId: "item" };
    bridge.emit("serverRequest", { id: 7, method, params: { threadId: "A" } });
    bridge.emit("serverRequest", { id: "7", method, params: scope });
    await waitFor(() => messages.filter(m => m.type === "approval").length === 2);
    const send = (expected: typeof scope) => ws.send(JSON.stringify({
      type: "approval.resolve", approvalRequestId: "7", decision: "decline", scope: expected,
    }));
    send({ ...scope, turnId: "old" });
    send({ ...scope, threadId: "A" });
    await waitFor(() => messages.filter(m => m.code === "approval_changed").length === 2);
    expect(bridge.responses).toEqual([]);
    send(scope);
    await waitFor(() => bridge.responses.length === 1);
    expect(bridge.responses[0]?.id).toBe("7");
    ws.close();
  });

  it("routes command approvals back to app-server", async () => {
    const { bridge, port } = await start();
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    bridge.emit("serverRequest", { id: 42, method: "item/commandExecution/requestApproval", params: { command: "echo hi", cwd: "/tmp" } });
    await waitFor(() => messages.some((message) => message.type === "approval"));
    ws.send(JSON.stringify({ type: "approval.resolve", approvalRequestId: 42, decision: "accept" }));
    await waitFor(() => bridge.responses.length === 1);
    bridge.emit("notification", { method: "serverRequest/resolved", params: { requestId: 42 } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(bridge.responses).toEqual([{ id: 42, result: { decision: "accept" } }]);
    expect(messages.filter((message) =>
      message.type === "approval.resolved" && message.approvalRequestId === 42
    )).toHaveLength(1);
    ws.close();
  });

  it("routes native Computer Use MCP elicitations through the phone approval flow", async () => {
    const { bridge, port } = await start();
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    const elicitation = {
      id: 47,
      method: "mcpServer/elicitation/request",
      params: {
        threadId: "t1",
        turnId: "turn1",
        serverName: "node_repl",
        message: 'Allow Computer Use to use "Finder"?',
        _meta: {
          connector_name: "Computer Use",
          persist: ["session", "always"],
          tool_params: { app: "com.apple.finder" },
        },
      },
    };
    bridge.emit("serverRequest", elicitation);
    bridge.emit("serverRequest", elicitation);
    await waitFor(() => messages.some((message) => message.type === "approval"));
    expect(messages.filter((message) => message.type === "approval")).toHaveLength(1);
    const approval = messages.find((message) => message.type === "approval")?.approval as {
      title: string;
      detail: string;
      availableDecisions: unknown[];
    };
    expect(approval).toMatchObject({
      title: "允许 Computer Use 操作？",
      detail: 'Allow Computer Use to use "Finder"?',
    });
    expect(approval.availableDecisions).toEqual(["decline", "accept", "acceptForSession"]);
    ws.send(JSON.stringify({ type: "approval.resolve", approvalRequestId: 47, decision: "acceptForSession" }));
    await waitFor(() => bridge.responses.length === 1);
    expect(bridge.responses).toEqual([{
      id: 47,
      result: {
        action: "accept",
        content: {},
        _meta: { persist: "session" },
      },
    }]);
    ws.close();
  });
  it("routes a chosen option and a custom answer to the waiting Desktop request", async () => {
    const desktop = new FakeDesktop();
    const { bridge, port } = await start(desktop, undefined, { desktopOnly: true });
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", data => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    const method = "item/tool/requestUserInput";
    const questions = [
      { id: "choice", question: "Which route?", options: [{ label: "Wi-Fi" }, { label: "Hotspot" }] },
      { id: "detail", question: "Enter the address.", options: [] },
    ];
    desktop.emit("snapshot", { ...desktop.conversation,
      requests: [{ id: 42, method, params: { threadId: "thread-1", turnId: "turn-active", questions } }],
    });
    await waitFor(() => messages.some(message => message.type === "approval"));
    expect(messages.find(message => message.type === "approval")?.approval).toMatchObject({ method, raw: { questions } });
    ws.send(JSON.stringify({ type: "approval.resolve", approvalRequestId: "desktop:thread-1:42",
      decision: { kind: "answerQuestions", answers: { choice: "Hotspot", detail: "Found the port" } } }));
    await waitFor(() => messages.some(message => message.type === "approval.resolved"));
    expect(desktop.calls).toContainEqual({ method, threadId: "thread-1", params: { requestId: 42,
      response: { answers: { choice: { answers: ["Hotspot"] }, detail: { answers: ["Found the port"] } } },
    } });
    expect(bridge.responses).toEqual([]);
    ws.close();
  });

  it("keeps Desktop approvals pending when only app-server goes offline", async () => {
    const desktop = new FakeDesktop();
    const { bridge, gateway } = await start(desktop);
    desktop.emit("snapshot", {
      ...desktop.conversation,
      requests: [{
        id: "desktop-command",
        method: "item/commandExecution/requestApproval",
        params: { command: "echo desktop" },
      }],
    });
    bridge.emit("serverRequest", {
      id: 42,
      method: "item/commandExecution/requestApproval",
      params: { command: "echo app-server" },
    });
    const approvals = (gateway as unknown as { approvals: Map<string | number, unknown> }).approvals;
    await waitFor(() => approvals.size === 2);
    bridge.emit("offline", new Error("app-server stopped"));
    expect(approvals.has(42)).toBe(false);
    expect(approvals.has("desktop:thread-1:desktop-command")).toBe(true);
  });

  it("rejects a stale Desktop interrupt turn id", async () => {
    const desktop = new FakeDesktop();
    const { port } = await start(desktop);
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    ws.send(JSON.stringify({ type: "turn.interrupt", requestId: "stale-interrupt", threadId: "thread-1", turnId: "turn-old" }));
    await waitFor(() => messages.some((message) => message.type === "error" && message.requestId === "stale-interrupt"));
    expect(desktop.calls.filter((call) => call.method === "interrupt")).toHaveLength(0);
    ws.send(JSON.stringify({ type: "turn.interrupt", requestId: "current-interrupt", threadId: "thread-1", turnId: "turn-active" }));
    await waitFor(() => desktop.calls.some((call) => call.method === "interrupt"));
    ws.close();
  });

  it("routes permission approvals with granted profile and scope", async () => {
    const { bridge, port } = await start();
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    const permissions = { network: { enabled: true }, fileSystem: null };
    bridge.emit("serverRequest", { id: 43, method: "item/permissions/requestApproval", params: { threadId: "t1", turnId: "turn1", itemId: "i1", permissions } });
    await waitFor(() => messages.some((message) => message.type === "approval"));
    ws.send(JSON.stringify({ type: "approval.resolve", approvalRequestId: 43, decision: "acceptForSession" }));
    await waitFor(() => bridge.responses.length === 1);
    expect(bridge.responses).toEqual([{ id: 43, result: { permissions: { network: { enabled: true } }, scope: "session" } }]);
    ws.close();
  });

  it("steers an active Desktop-owned turn and preserves the client correlation id", async () => {
    const desktop = new FakeDesktop();
    const { bridge, port } = await start(desktop);
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    ws.send(JSON.stringify({ type: "turn.start", requestId: "mobile-turn", threadId: "thread-1", text: "steer me", clientUserMessageId: "client-message-1" }));
    await waitFor(() => desktop.calls.length === 1 && messages.some((message) => message.type === "turn.started"));
    expect(desktop.calls[0]).toMatchObject({ method: "steer", threadId: "thread-1", params: { clientUserMessageId: "client-message-1" } });
    expect(bridge.calls.some((call) => call.method === "turn/start")).toBe(false);
    ws.close();
  });

  it("falls back to start only after Desktop explicitly reports an inactive turn", async () => {
    const desktop = new FakeDesktop();
    desktop.steerError = new Error("SteerTurnInactiveError: Cannot steer conversation thread-1 because its active turn already ended");
    const { port } = await start(desktop);
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    ws.send(JSON.stringify({ type: "turn.start", requestId: "idle-turn", threadId: "thread-1", text: "start me", clientUserMessageId: "client-message-idle" }));
    await waitFor(() => messages.some((message) => message.type === "turn.started"));
    expect(desktop.calls.map((call) => call.method)).toEqual(["steer", "start"]);
    ws.close();
  });

  it("does not start a second turn when Desktop steer has an uncertain outcome", async () => {
    const desktop = new FakeDesktop();
    desktop.steerError = new Error("Desktop IPC request timed out: thread-follower-steer-turn");
    const { port } = await start(desktop);
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    ws.send(JSON.stringify({ type: "turn.start", requestId: "uncertain-turn", threadId: "thread-1", text: "only once", clientUserMessageId: "client-message-uncertain" }));
    await waitFor(() => messages.some((message) => message.type === "error" && message.requestId === "uncertain-turn"));
    expect(desktop.calls.map((call) => call.method)).toEqual(["steer"]);
    expect(messages.find((message) => message.requestId === "uncertain-turn")).toMatchObject({ type: "error", code: "submission_state_unknown" });
    ws.close();
  });

  it("provides server-side question metadata for a flattened live desktop card", async () => {
    const desktop = new FakeDesktop();
    desktop.ready = desktop.owner = false;
    const actions: Parameters<typeof desktopAction>[0][] = [];
    const { bridge, port } = await start(desktop, undefined, { desktopOnly: true }, async request => {
      actions.push(request);
      return { turn_id: "current", answered_active: true };
    });
    const original = bridge.request.bind(bridge);
    const item = { type: "agentMessage", id: "call_123", text: "Choose\n- A\n- B",
      questions: [{ title: "Choose", options: ["A", "B"] }] };
    bridge.request = async (method, params) => method === "thread/turns/list"
      ? { data: [{ id: "current", status: "interrupted", items: [item, { type: "reasoning", text: "private" }] }] }
      : original(method, params);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${Buffer.from(token).toString("base64url")}`],
      { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", data => messages.push(JSON.parse(data.toString())));
    try {
      await waitFor(() => messages.some(m => m.type === "welcome"));
      const payload = [{ questionItemId: JSON.stringify(["request_user_input_async", item.id, 0]), question: "Choose", answer: "B" }];
      const text = `<send_user_message_question_reply>\n${JSON.stringify(payload)}\n</send_user_message_question_reply>`;
      ws.send(JSON.stringify({ type: "turn.start", requestId: "answer", clientUserMessageId: "answer-test",
        threadId: "thread-1", text }));
      await waitFor(() => messages.some(m => m.requestId === "answer"));
      expect(messages.find(m => m.requestId === "answer")?.type).toBe("turn.started");
      expect(actions.find(action => action.action === "native-send")).toEqual({ action: "native-send",
        threadId: "thread-1", prompt: text, questionContext: { turnId: "current",
          items: [{ id: item.id, text: item.text, questions: [{ title: "Choose" }] }] } });
    } finally { ws.close(); }
  });

  it("sends text through the verified native desktop when follower IPC is absent", async () => {
    const desktop = new FakeDesktop();
    desktop.ready = desktop.owner = false;
    const actions: string[] = [];
    const { bridge, port } = await start(desktop, undefined, { desktopOnly: true }, async request => {
      actions.push(request.action);
      if (request.action === "native-send") {
        if (request.threadId === "uncertain") throw new DesktopActionError("No receipt", true);
        expect(request).toMatchObject({ threadId: "thread-1", prompt: "Review", model: "model-1", thinking: "medium" });
        return { previous_turn_id: "turn-old" };
      }
      if (request.action === "native-model-check") {
        expect(request).toMatchObject({ threadId: "thread-1", model: "model-1", thinking: "medium" });
        return {};
      }
      return { snapshot: { thread: { id: "thread-1", status: { type: "idle" } },
        turns: [{ id: "turn-new", status: "completed", items: [{ id: "reply", type: "agentMessage", text: "OK" }] }] } };
    });
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", data => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    ws.send(JSON.stringify({ type: "thread.open", threadId: "thread-1", requestId: "desktop-open" }));
    await waitFor(() => actions.filter(action => action === "native-read").length === 1);
    ws.send(JSON.stringify({ type: "thread.settings", threadId: "thread-1", model: "model-1", effort: "medium", requestId: "select-model" }));
    await waitFor(() => messages.some(message => message.requestId === "select-model"));
    expect(messages.find(message => message.requestId === "select-model")).toMatchObject({
      type: "thread.settings.updated", settings: { model: "model-1", effort: "medium" },
    });
    ws.send(JSON.stringify({ type: "thread.settings", threadId: "thread-1", model: "model-1", effort: "high", requestId: "unsupported-effort" }));
    await waitFor(() => messages.some(message => message.requestId === "unsupported-effort"));
    expect(messages.find(message => message.requestId === "unsupported-effort")?.type).toBe("error");
    const turn = { type: "turn.start", threadId: "thread-1", text: "Review", clientUserMessageId: "client-id" };
    ws.send(JSON.stringify({ ...turn, requestId: "one" }));
    ws.send(JSON.stringify({ ...turn, requestId: "duplicate" }));
    ws.send(JSON.stringify({ ...turn, requestId: "steer", deliveryMode: "steer" }));
    ws.send(JSON.stringify({ ...turn, threadId: "uncertain", requestId: "unknown" }));
    await waitFor(() => messages.filter(message => message.type === "turn.started").length === 2);
    await waitFor(() => messages.some(message => message.requestId === "unknown" && message.code === "submission_state_unknown"));
    expect(messages.find(message => message.requestId === "steer")).toMatchObject({ code: "desktop_steer_unavailable" });
    expect(actions.filter(action => action === "native-send")).toHaveLength(2);
    await waitFor(() => messages.some(message => message.type === "thread" && JSON.stringify(message.thread).includes('"text":"OK"')), 3500);
    expect(bridge.calls.some(call => call.method === "turn/start")).toBe(false);
    ws.close();
  });

  it("keeps the real Desktop turn visible when stored history is unavailable, without creating another owner", async () => {
    const desktop = new FakeDesktop();
    desktop.ready = desktop.owner = false;
    const { port, bridge } = await start(desktop, undefined, { desktopOnly: true }, async () => ({
      snapshot: { thread: { id: "thread-1", status: { type: "active" } },
        turns: [{ id: "current", status: "inProgress", items: [{ type: "agentMessage", id: "x", text: "working" }] }] },
    }));
    const methods: string[] = [];
    bridge.request = async method => { methods.push(method); throw new Error("App Server restarting"); };
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${Buffer.from(token).toString("base64url")}`]);
    closers.push(async () => { ws.terminate(); });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", data => messages.push(JSON.parse(data.toString())));
    await waitFor(() => messages.some(m => m.type === "welcome"));
    ws.send(JSON.stringify({ type: "thread.open", threadId: "thread-1", requestId: "offline-open" }));
    await waitFor(() => messages.some(m => m.requestId === "offline-open"));
    expect(messages.find(m => m.requestId === "offline-open")).toMatchObject({ type: "thread",
      thread: { thread: { id: "thread-1", status: { type: "active" }, turns: [{ id: "current", status: "inProgress" }] } } });
    expect(methods.every(m => m === "thread/read" || m === "thread/turns/list")).toBe(true);
    expect(messages).toContainEqual(expect.objectContaining({ type: "codex.compatibility",
      status: expect.objectContaining({ desktopReadMode: "native", desktopIpc: "offline" }) }));
  });

  it("updates an open phone chat when the native Desktop receives a picture", async () => {
    const desktop = new FakeDesktop();
    desktop.ready = desktop.owner = false;
    const image = { type: "userMessage", id: "image-only", content: [{ type: "localImage", path: join(tmpdir(), "clip.png") }] };
    let turns: unknown[] = [];
    const { port } = await start(desktop, undefined, { desktopOnly: true }, async () => ({
      snapshot: { thread: { id: "thread-1", status: { type: "idle" } }, turns },
    }));
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", data => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    ws.send(JSON.stringify({ type: "thread.open", threadId: "thread-1", requestId: "initial-open" }));
    await waitFor(() => messages.some(message => message.requestId === "initial-open" && message.type === "thread"));
    turns = [{ id: "desktop-image-turn", status: "completed", items: [image] }];
    await waitFor(() => messages.some(message => message.type === "thread" && !message.requestId), 6_500);
    expect(messages.find(message => message.type === "thread" && !message.requestId)?.thread).toMatchObject({
      thread: { id: "thread-1", turns },
    });
    ws.close();
  }, 8_000);

  it.each([false, true])("keeps uploads and queues on the native desktop without a follower owner (IPC ready: %s)", async ready => {
    const root = await mkdtemp(join(tmpdir(), "cmr-native-files-"));
    closers.push(() => rm(root, { recursive: true, force: true }));
    let now = Date.now();
    const files = await FileTransferManager.create({ allowedRoots: [root], uploadDirectory: join(root, "uploads"),
      now: () => now, uploadTtlMs: 1_000 });
    const uploads = await Promise.all(["photo.png", "notes.txt"].map(fileName => files.receiveUpload({
      stream: Readable.from([Buffer.from("fixture")]), fileName, contentLength: 7,
      mimeType: fileName.endsWith(".png") ? "image/png" : "text/plain",
    })));
    const desktop = new FakeDesktop();
    desktop.ready = ready;
    desktop.owner = false;
    const actions: Parameters<typeof desktopAction>[0][] = [];
    const { bridge, port } = await start(desktop, undefined, { desktopOnly: true }, async request => {
      actions.push(request);
      return request.action === "native-queue" ? { queue_id: "queue-1" } : { turn_id: "turn-native" };
    }, files);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${Buffer.from(token).toString("base64url")}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", data => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    await waitFor(() => messages.some(message => message.type === "welcome"));
    expect(messages.find(message => message.type === "welcome")).toMatchObject({ desktopIpcReady: ready });
    const base = { type: "turn.start", threadId: "thread-1", text: "Review the files",
      attachments: uploads.map(upload => ({ uploadId: upload.uploadId, localPath: "/untrusted/mobile/path" })) };
    ws.send(JSON.stringify({ ...base, requestId: "send", clientUserMessageId: "message-1" }));
    await waitFor(() => messages.some(message => message.requestId === "send"));
    const prompt = actions[0]?.prompt;
    expect(prompt).toContain("Review the files");
    expect(prompt).not.toContain("untrusted/mobile/path");
    for (const upload of uploads) expect(prompt).toContain(JSON.stringify(upload.path));
    expect(messages.find(message => message.requestId === "send")).toMatchObject({
      type: "turn.started", turn: { id: "turn-native", submittedText: prompt },
    });

    const queue = { ...base, deliveryMode: "queue", clientUserMessageId: "message-2" };
    ws.send(JSON.stringify({ ...queue, requestId: "queue" }));
    ws.send(JSON.stringify({ ...queue, requestId: "duplicate" }));
    ws.send(JSON.stringify({ ...base, requestId: "steer", deliveryMode: "steer", clientUserMessageId: "message-3" }));
    await waitFor(() => messages.some(message => message.requestId === "duplicate"));
    expect(actions.map(action => action.action)).toEqual(["native-send", "native-queue"]);
    expect(actions[1]?.prompt).toBe(prompt);
    expect(messages.find(message => message.requestId === "queue")).toMatchObject({ type: "prompt.desktopQueued", queueId: "queue-1" });
    expect(messages.find(message => message.requestId === "steer")).toMatchObject({ code: "desktop_steer_unavailable" });
    expect(bridge.calls.some(call => call.method === "turn/start" || call.method === "turn/steer")).toBe(false);
    now += 5_000;
    expect(await files.cleanupExpired()).toMatchObject({ uploads: 0 });
    ws.close();
  });

  it("coalesces duplicate turn submissions with the same client message id", async () => {
    const desktop = new FakeDesktop();
    const { port } = await start(desktop);
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    const base = { type: "turn.start", threadId: "thread-1", text: "same logical submission", clientUserMessageId: "client-message-same" };
    ws.send(JSON.stringify({ ...base, requestId: "duplicate-a" }));
    ws.send(JSON.stringify({ ...base, requestId: "duplicate-b" }));
    await waitFor(() => messages.filter((message) => message.type === "turn.started" && String(message.requestId).startsWith("duplicate-")).length === 2);
    expect(desktop.calls).toHaveLength(1);
    expect(desktop.calls[0]?.method).toBe("steer");
    ws.close();
  });

  it("rejects reuse of a client message id for different content", async () => {
    const desktop = new FakeDesktop();
    const { port } = await start(desktop);
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    ws.send(JSON.stringify({ type: "turn.start", requestId: "conflict-a", threadId: "thread-1", text: "first", clientUserMessageId: "client-message-conflict" }));
    await waitFor(() => messages.some((message) => message.type === "turn.started" && message.requestId === "conflict-a"));
    ws.send(JSON.stringify({ type: "turn.start", requestId: "conflict-b", threadId: "thread-1", text: "second", clientUserMessageId: "client-message-conflict" }));
    await waitFor(() => messages.some((message) => message.type === "error" && message.requestId === "conflict-b"));
    expect(desktop.calls).toHaveLength(1);
    expect(messages.find((message) => message.requestId === "conflict-b")).toMatchObject({ type: "error", code: "idempotency_conflict" });
    ws.close();
  });

  it("keeps a Host prompt queued after idle while Desktop owns the conversation", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cmr-gateway-queue-"));
    closers.push(async () => rm(directory, { recursive: true, force: true }));
    const queue = await PromptQueueStore.create(join(directory, "queue.json"));
    const desktop = new FakeDesktop();
    const { port } = await start(desktop, queue);
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    ws.send(JSON.stringify({ type: "turn.start", requestId: "queue-a", threadId: "thread-1", text: "next turn", clientUserMessageId: "queued-client-1", deliveryMode: "queue" }));
    await waitFor(() => messages.some((message) => message.type === "prompt.queued"));
    expect(desktop.calls).toHaveLength(0);
    expect(queue.list("thread-1")).toMatchObject([{ text: "next turn", status: "queued" }]);

    desktop.conversation = { id: "thread-1", threadRuntimeStatus: { type: "idle" }, turns: [{ id: "turn-active", status: "completed", items: [] }] };
    desktop.emit("snapshot", desktop.conversation);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(desktop.calls).toHaveLength(0);
    expect(queue.list("thread-1")).toMatchObject([{ status: "queued", error: expect.stringContaining("不会自动启动") }]);
    ws.close();
  });

  it("keeps steering the old login's turn but requires a manual queue resume after ownership was released", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cmr-switch-queue-"));
    closers.push(async () => rm(directory, { recursive: true, force: true }));
    const queue = await PromptQueueStore.create(join(directory, "queue.json"));
    const shared: SharedTurns = {
      async probe() { return true; }, async read() { return undefined; },
      async control() { throw new Error("unused"); }, close() {},
    };
    const { bridge, gateway, port } = await start(undefined, queue, { desktopOnly: true }, releasedDesktop, undefined, undefined, undefined, shared);
    const request = bridge.request.bind(bridge);
    const starts: string[] = [];
    let login = "old";
    bridge.request = async (method, params) => {
      if (method === "thread/read") return { thread: { id: "thread-1", threadSource: "codex-remote-mobile" } };
      if (method === "turn/start") { starts.push(login); return { turn: { id: "new" } }; }
      return request(method, params);
    };
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${Buffer.from(token).toString("base64url")}`]);
    const messages: Record<string, unknown>[] = [];
    ws.on("message", raw => messages.push(JSON.parse(raw.toString())));
    await waitFor(() => messages.some(m => m.type === "welcome"));
    const send = (mode: string) => ws.send(JSON.stringify({
      type: "turn.start", requestId: mode, clientUserMessageId: "dispatch-" + mode,
      threadId: "thread-1", text: mode, deliveryMode: mode, ...(mode === "steer" ? { expectedTurnId: "old-turn" } : {}),
    }));
    bridge.emit("notification", { method: "turn/started", params: { threadId: "thread-1", turn: { id: "old-turn" } } });
    expect(gateway.pauseForAccountSwitch(true)).toBe(true);
    let verify!: (result: boolean) => void;
    const check = () => new Promise<boolean>(resolve => { verify = resolve; });
    gateway.resumeAfterAccountSwitch(check, true, { deferred: true, verify: check });
    send("steer");
    await waitFor(() => bridge.calls.some(c => c.method === "turn/steer"));
    send("queue");
    await waitFor(() => messages.some(m => m.type === "prompt.queued"));
    bridge.emit("notification", { method: "turn/completed", params: { threadId: "thread-1", turn: { id: "old-turn", status: "completed" } } });
    send("auto");
    await waitFor(() => messages.some(m => m.requestId === "auto" && m.code === "account_unverified"));
    expect(messages).toContainEqual(expect.objectContaining({ type: "codex.compatibility",
      status: expect.objectContaining({ diagnostics: expect.objectContaining({ sharedControl: "available", loginPending: true }) }) }));
    expect(gateway.pauseForAccountSwitch(true)).toBe(true);
    gateway.resumeAfterLoginReload(false);
    expect(gateway.pauseForAccountSwitch(true)).toBe(true);
    gateway.resumeAfterLoginReload(true);
    expect(starts).toEqual([]);
    expect(queue.list("thread-1")).toMatchObject([{ status: "queued" }]);
    login = "new";
    verify(true);
    await waitFor(() => queue.list("thread-1")[0]?.status === "paused");
    expect(starts).toEqual([]);
    expect(bridge.calls.some(c => c.method === "thread/resume")).toBe(false);
    ws.send(JSON.stringify({ type: "prompt.queue.resume", requestId: "confirmed-resume", threadId: "thread-1" }));
    await waitFor(() => messages.some(m => m.type === "prompt.queue.updated" && Array.isArray(m.items) && !m.items.length));
    expect(starts).toEqual(["new"]);
    expect(bridge.calls.some(c => c.method === "turn/interrupt")).toBe(false);
    ws.close();
  });

  it("returns a claimed prompt to the queue when switching during owner lookup and reuses its ID once confirmed", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cmr-gateway-switch-lookup-"));
    closers.push(async () => rm(directory, { recursive: true, force: true }));
    const queue = await PromptQueueStore.create(join(directory, "queue.json"));
    const { gateway, bridge } = await start(undefined, queue);
    const api = gateway as unknown as { drainPromptQueue(id: string): Promise<void>; ensureDesktopOwner(): Promise<void> };
    const threadId = "thread-1", clientUserMessageId = "switch-during-lookup";
    const item = await queue.enqueue({ threadId, clientUserMessageId, text: "wait", turnParams: {
      threadId, clientUserMessageId, input: [{ type: "text", text: "wait" }],
    } });
    let switched = false;
    api.ensureDesktopOwner = async () => { if (!switched) switched = gateway.pauseForAccountSwitch(true); };
    await api.drainPromptQueue(threadId);
    expect(switched).toBe(true);
    expect(queue.list(threadId)).toMatchObject([{ id: item.id, status: "queued" }]);
    expect(bridge.calls.some(c => c.method === "turn/start")).toBe(false);
    gateway.resumeAfterAccountSwitch(undefined, true);
    await api.drainPromptQueue(threadId);
    expect(queue.list(threadId)).toEqual([]);
    expect(bridge.calls.filter(c => c.method === "turn/start")).toHaveLength(1);
  });

  it("auto-drains through app-server when no Desktop owner exists", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cmr-gateway-appserver-queue-"));
    closers.push(async () => rm(directory, { recursive: true, force: true }));
    const queue = await PromptQueueStore.create(join(directory, "queue.json"));
    const { bridge, port } = await start(undefined, queue);
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    // The in-memory list empties before the atomic write finishes. Wait for its receipt before removing the fixture.
    let drained = false;
    ws.on("message", raw => {
      const message = JSON.parse(raw.toString());
      if (message.type === "prompt.queue.updated" && message.threadId === "thread-1" && message.items.length === 0) drained = true;
    });
    ws.send(JSON.stringify({ type: "turn.start", requestId: "appserver-queued", threadId: "thread-1", text: "next", clientUserMessageId: "appserver-q1", deliveryMode: "queue" }));
    await waitFor(() => drained && bridge.calls.some((call) => call.method === "turn/start") && queue.list("thread-1").length === 0);
    ws.close();
  });

  it("does not treat a Desktop native empty broadcast as permission to auto-start", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cmr-gateway-desktop-queue-"));
    closers.push(async () => rm(directory, { recursive: true, force: true }));
    const queue = await PromptQueueStore.create(join(directory, "queue.json"));
    const desktop = new FakeDesktop();
    desktop.conversation = { id: "thread-1", threadRuntimeStatus: { type: "idle" }, turns: [] };
    const { port } = await start(desktop, queue);
    desktop.emit("queuedFollowUps", { conversationId: "thread-1", messages: [{ id: "desktop-q1", text: "desktop next" }] });

    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    ws.send(JSON.stringify({ type: "turn.start", requestId: "host-queued", threadId: "thread-1", text: "host next", clientUserMessageId: "host-q1", deliveryMode: "queue" }));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(desktop.calls).toHaveLength(0);
    expect(queue.list("thread-1")).toMatchObject([{ text: "host next", status: "queued" }]);

    desktop.emit("queuedFollowUps", { conversationId: "thread-1", messages: [] });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(desktop.calls).toHaveLength(0);
    expect(queue.list("thread-1")).toHaveLength(1);
    ws.close();
  });

  it("pauses queued prompts after an interrupted turn and resumes only on explicit request", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cmr-gateway-pause-"));
    closers.push(async () => rm(directory, { recursive: true, force: true }));
    const queue = await PromptQueueStore.create(join(directory, "queue.json"));
    const desktop = new FakeDesktop();
    const { bridge, port } = await start(desktop, queue);
    await queue.enqueue({ threadId: "thread-1", clientUserMessageId: "paused-client", text: "after interrupt", turnParams: { threadId: "thread-1", clientUserMessageId: "paused-client", input: [{ type: "text", text: "after interrupt" }] } });
    bridge.emit("notification", { method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-active", status: "interrupted" } } });
    await waitFor(() => queue.list("thread-1")[0]?.status === "paused");
    expect(desktop.calls).toHaveLength(0);

    desktop.conversation = { id: "thread-1", threadRuntimeStatus: { type: "idle" }, turns: [{ id: "turn-active", status: "interrupted", items: [] }] };
    desktop.emit("snapshot", desktop.conversation);
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    ws.send(JSON.stringify({ type: "prompt.queue.resume", requestId: "resume-a", threadId: "thread-1" }));
    await waitFor(() => queue.list("thread-1")[0]?.status === "queued");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(desktop.calls).toHaveLength(0);
    ws.close();
  });

  it("rejects promoting an idle Desktop-owned prompt without a shared queue lock", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cmr-gateway-idle-promote-"));
    closers.push(async () => rm(directory, { recursive: true, force: true }));
    const queue = await PromptQueueStore.create(join(directory, "queue.json"));
    const queued = await queue.enqueue({ threadId: "thread-1", clientUserMessageId: "idle-promote-client", text: "start later", turnParams: { threadId: "thread-1", clientUserMessageId: "idle-promote-client", input: [{ type: "text", text: "start later" }] } });
    const desktop = new FakeDesktop();
    desktop.conversation = { id: "thread-1", threadRuntimeStatus: { type: "idle" }, turns: [] };
    const { port } = await start(desktop, queue);
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    ws.send(JSON.stringify({ type: "prompt.queue.promote", requestId: "idle-promote", itemId: queued.id }));
    await waitFor(() => messages.some((message) => message.type === "error" && message.requestId === "idle-promote"));
    expect(messages.find((message) => message.requestId === "idle-promote")).toMatchObject({ type: "error", code: "desktop_queue_coordination_required" });
    expect(desktop.calls).toHaveLength(0);
    expect(queue.list("thread-1")).toMatchObject([{ id: queued.id, status: "queued" }]);
    ws.close();
  });

  it("promotes a queued prompt into the active turn on explicit user action", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cmr-gateway-promote-"));
    closers.push(async () => rm(directory, { recursive: true, force: true }));
    const queue = await PromptQueueStore.create(join(directory, "queue.json"));
    const queued = await queue.enqueue({ threadId: "thread-1", clientUserMessageId: "promote-client", text: "guide now", turnParams: { threadId: "thread-1", clientUserMessageId: "promote-client", input: [{ type: "text", text: "guide now" }] } });
    const desktop = new FakeDesktop();
    const { port } = await start(desktop, queue);
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    ws.send(JSON.stringify({ type: "prompt.queue.promote", requestId: "promote-a", itemId: queued.id }));
    await waitFor(() => messages.some((message) => message.type === "turn.started" && message.requestId === "promote-a"));
    expect(desktop.calls.map((call) => call.method)).toEqual(["steer"]);
    expect(queue.list()).toHaveLength(0);
    ws.close();
  });

  it("refreshes a pending file approval when its diff arrives later", async () => {
    const { bridge, port } = await start();
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });

    bridge.emit("serverRequest", {
      id: 45,
      method: "item/fileChange/requestApproval",
      params: { threadId: "t1", turnId: "turn1", itemId: "i1" },
    });
    await waitFor(() => messages.filter((message) => message.type === "approval").length === 1);

    const diff = "diff --git a/demo.txt b/demo.txt\n+review me";
    bridge.emit("notification", { method: "turn/diff/updated", params: { threadId: "t1", turnId: "turn1", diff } });
    await waitFor(() => messages.filter((message) => message.type === "approval").length === 2);

    const approvals = messages.filter((message) => message.type === "approval");
    expect((approvals.at(-1)?.approval as { detail?: string }).detail).toBe(diff);
    ws.close();
  });

  it("clears approvals when app-server reports serverRequest/resolved", async () => {
    const { bridge, port } = await start();
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    bridge.emit("serverRequest", { id: 44, method: "item/fileChange/requestApproval", params: { threadId: "t1", turnId: "turn1", itemId: "i1" } });
    await waitFor(() => messages.some((message) => message.type === "approval"));
    bridge.emit("notification", { method: "serverRequest/resolved", params: { threadId: "t1", requestId: 44 } });
    await waitFor(() => messages.some((message) => message.type === "approval.resolved" && message.approvalRequestId === 44));
    ws.close();
  });

  it("routes structured command approval amendments", async () => {
    const { bridge, port } = await start();
    const encoded = Buffer.from(token).toString("base64url");
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ["codex-mobile-v1", `token.${encoded}`], { origin: "capacitor://localhost" });
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    const amendment = { command_prefix: ["npm", "test"] };
    bridge.emit("serverRequest", {
      id: 46,
      method: "item/commandExecution/requestApproval",
      params: {
        threadId: "t1",
        availableDecisions: [{ acceptWithExecpolicyAmendment: { execpolicy_amendment: amendment } }, "decline"],
      },
    });
    await waitFor(() => messages.some((message) => message.type === "approval"));
    const approval = messages.find((message) => message.type === "approval")?.approval as { availableDecisions: unknown[] };
    expect(approval.availableDecisions).toContainEqual({ kind: "acceptWithExecpolicyAmendment", execpolicyAmendment: amendment });
    ws.send(JSON.stringify({ type: "approval.resolve", approvalRequestId: 46, decision: { kind: "acceptWithExecpolicyAmendment", execpolicyAmendment: amendment } }));
    await waitFor(() => bridge.responses.length === 1);
    expect(bridge.responses).toEqual([{ id: 46, result: { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: amendment } } } }]);
    ws.close();
  });

});
