import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { WebSocket } from "ws";
import { asRecord, GatewayRequestError } from "./gateway-values.js";
import { nativeSnapshot, type DesktopSnapshot } from "./desktop-sync.js";
import { statusType, turnInProgress } from "./gateway-thread-projection.js";
import { ExpiredWorker, sharedDescriptor } from "./shared-windows.js";
import { workerFiles } from "./shared-registry.js";

export type Endpoint = { port: number; token: string };
// Never keep the original server text. It can include private desktop data.
export class SharedRequestError extends Error {
  constructor(readonly code: number | undefined, readonly unmaterializedThread?: string) { super("Shared request rejected"); }
  static from(reply: { code?: unknown; message?: unknown }) {
    const code = typeof reply.code === "number" && Number.isInteger(reply.code) ? reply.code : undefined;
    const empty = code === -32600 && typeof reply.message === "string"
      ? /^thread ([0-9a-f-]{36}) is not materialized yet; thread\/turns\/list is unavailable before first user message$/i.exec(reply.message)
      : null;
    return new SharedRequestError(code, empty?.[1]);
  }
}
export interface SharedTurns {
  probe?(): Promise<boolean>;
  reconnectSupport?(): "supported" | "legacy" | undefined;
  read(id: string): Promise<DesktopSnapshot | undefined>;
  control(id: string, turnId: string, steer?: { input: unknown[]; clientUserMessageId: string }): Promise<void>;
  close(): void;
}

// One independent reader. Never start, resume, subscribe to approvals, or
// shut down a desktop thread on behalf of the phone.
export class SharedRpc {
  private readonly calls = new Map<string, (value?: unknown, failure?: SharedRequestError) => void>();
  constructor(private readonly ws: WebSocket) {
    ws.on("message", raw => {
      try {
        const reply = JSON.parse(raw.toString());
        if (!reply.method) this.calls.get(reply.id)?.(reply.result, reply.error ? SharedRequestError.from(reply.error) : undefined);
      } catch { this.close(); }
    });
    ws.on("error", () => this.close());
    ws.on("close", () => { for (const finish of this.calls.values()) finish(); });
  }
  get ready() { return this.ws.readyState === WebSocket.OPEN; }
  close() { this.ws.terminate(); }
  static async open(endpoint: Endpoint) {
    const ws = new WebSocket("ws://127.0.0.1:" + endpoint.port, {
      headers: { Authorization: "Bearer " + endpoint.token }, handshakeTimeout: 2200, perMessageDeflate: false,
    });
    const client = new SharedRpc(ws);
    try {
      await new Promise<void>((resolve, reject) => {
        ws.once("open", resolve);
        ws.once("close", () => reject(new Error("Shared service offline")));
      });
      await client.request("initialize", {
        clientInfo: { name: "rovedock_control", version: "1.0.0" }, capabilities: { experimentalApi: true },
      });
      ws.send(JSON.stringify({ method: "initialized" }));
      return client;
    } catch { client.close(); throw new Error("Shared service unavailable"); }
  }
  request(method: string, params: unknown): Promise<unknown> {
    if (!this.ready) return Promise.reject(new Error("Shared client offline"));
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(), 4500);
      const finish = (result?: unknown, failure?: SharedRequestError) => {
        clearTimeout(timer);
        this.calls.delete(id);
        if (failure) reject(failure);
        else if (result === undefined) reject(new Error("No confirmed shared response"));
        else resolve(result);
      };
      this.calls.set(id, finish);
      this.ws.send(JSON.stringify({ id, method, params }), error => { if (error) finish(); });
    });
  }
}

export async function loadedSnapshot(rpc: Pick<SharedRpc, "request">, threadId: string) {
  let cursor: string | undefined;
  for (let page = 0; page < 100; page++) {
    const list = asRecord(await rpc.request("thread/loaded/list", { cursor, limit: 100 }));
    if (!Array.isArray(list?.data)) return;
    if (list.data.includes(threadId)) {
      const [meta, latest] = await Promise.all([
        rpc.request("thread/read", { threadId, includeTurns: false }),
        rpc.request("thread/turns/list", { threadId, limit: 1, sortDirection: "desc", itemsView: "full" }),
      ]);
      const thread = asRecord(asRecord(meta)?.thread);
      const turns = asRecord(latest)?.data;
      if (!thread || thread.id !== threadId || !Array.isArray(turns) || turns.length !== 1) return;
      const turn = asRecord(turns[0]);
      if (!turn || (turn.threadId && turn.threadId !== threadId)) return;
      const active = statusType(thread.status) === "active";
      if (active !== turnInProgress(turn) || (!active && statusType(thread.status) !== "idle")) return;
      const snapshot = nativeSnapshot(threadId, { thread, turns });
      if (snapshot) snapshot.thread = { ...thread, sharedTurnId: active ? turn.id : undefined };
      return snapshot;
    }
    if (typeof list.nextCursor !== "string" || !list.nextCursor || list.nextCursor === cursor) return;
    cursor = list.nextCursor;
  }
}

export class SharedTurnClient implements SharedTurns {
  private connection?: Promise<SharedRpc>;
  private readonly workers = new Map<string, Promise<SharedRpc>>();
  private readonly detached = new Map<string, { file: string; turnId: string }>();
  private readonly pids = new WeakMap<SharedRpc, number>();
  private readonly launchers = new WeakMap<SharedRpc, number>();
  private readonly resumable = new WeakMap<SharedRpc, boolean>();
  private probed?: SharedRpc;
  private closedGeneration = 0;
  private stamp = "";
  private retryAfter = 0;
  constructor(private readonly descriptor: string,
    private readonly connect = async (file: string): Promise<SharedRpc> => {
      const endpoint = await sharedDescriptor(file);
      const rpc = await SharedRpc.open(endpoint);
      this.pids.set(rpc, endpoint.pid);
      this.resumable.set(rpc, !!(endpoint.instance && endpoint.profile && endpoint.account));
      if (endpoint.launcher) this.launchers.set(rpc, endpoint.launcher);
      return rpc;
    }, private readonly list = workerFiles) {}
  close() {
    this.closedGeneration++;
    for (const pending of this.workers.values()) void pending.then(rpc => rpc.close(), () => {});
    this.workers.clear();
    this.detached.clear();
    this.disconnect();
  }
  private disconnect() {
    this.probed = undefined;
    void this.connection?.then(rpc => rpc.close(), () => {});
    this.connection = undefined;
  }
  private async get() {
    const s = await stat(this.descriptor).catch(() => undefined);
    const stamp = s ? s.mtimeMs + ":" + s.size : "";
    if (stamp !== this.stamp) { this.disconnect(); this.stamp = stamp; this.retryAfter = 0; }
    if (!s || s.size < 100 || s.size > 8192 || Date.now() < this.retryAfter) return;
    const pending = this.connection ??= this.connect(this.descriptor);
    const rpc = await pending.catch(() => undefined);
    if (pending !== this.connection) return;
    if (rpc?.ready) {
      const launcher = this.launchers.get(rpc);
      try {
        if (launcher) process.kill(launcher, 0);
        return rpc;
      } catch { /* Detached worker control is still available below. */ }
    }
    this.disconnect();
    this.retryAfter = Date.now() + 3000;
  }
  async probe(): Promise<boolean> {
    // No thread is opened or resumed. Each command still revalidates its turn.
    const rpc = await this.get();
    if (!rpc) return false;
    const page = asRecord(await rpc.request("thread/loaded/list", { limit: 1 }));
    if (!rpc.ready || !Array.isArray(page?.data) || rpc !== await this.connection) return false;
    this.probed = rpc;
    return true;
  }
  reconnectSupport() {
    if (!this.probed?.ready) return;
    const capable = this.resumable.get(this.probed);
    return capable === undefined ? undefined : capable ? "supported" as const : "legacy" as const;
  }
  private async locate(id: string) {
    const generation = this.closedGeneration;
    const rpc = await this.get();
    let uncertain = false;
    const current = rpc && await loadedSnapshot(rpc, id).catch(() => { uncertain = true; return undefined; });
    if (generation !== this.closedGeneration) return;
    if (rpc && current?.thread.sharedTurnId && rpc === await this.connection) {
      this.detached.delete(id);
      return { rpc, snapshot: current, detached: false };
    }
    // Only a positive, active owner can supersede a desktop snapshot. Never
    // subscribe or resume to discover it, even when a window has disappeared.
    const files = await this.list(this.descriptor);
    if (generation !== this.closedGeneration) return;
    for (const [key, pending] of this.workers) {
      if (files.some(w => w.file === key)) continue;
      this.workers.delete(key);
      void pending.then(worker => worker.close(), () => {});
    }
    const candidates = files.filter(row => !rpc || row.pid !== this.pids.get(rpc));
    const previous = this.detached.get(id);
    let ended: { rpc: SharedRpc; snapshot: DesktopSnapshot; detached: true } | undefined;
    const found = await Promise.all(candidates.map(async row => {
      const pending = this.workers.get(row.file) ?? this.connect(row.file);
      this.workers.set(row.file, pending);
      let expired = false;
      const worker = await pending.catch(error => { expired = error instanceof ExpiredWorker; return undefined; });
      if (!worker?.ready || (this.pids.has(worker) && this.pids.get(worker) !== row.pid)) {
        if (!expired) uncertain = true;
        if (this.workers.get(row.file) === pending) this.workers.delete(row.file);
        worker?.close();
        return;
      }
      const snapshot = await loadedSnapshot(worker, id).catch(() => { uncertain = true; return undefined; });
      if (snapshot?.thread.sharedTurnId && worker.ready && this.workers.get(row.file) === pending) {
        snapshot.thread.sharedDetached = true;
        return { rpc: worker, snapshot, detached: true, file: row.file };
      }
      // A disconnected worker can finish between polls. Only consume the
      // exact turn's terminal record from that authenticated execution service.
      if (previous?.file === row.file && snapshot && worker.ready && this.workers.get(row.file) === pending) {
        const turn = snapshot.turns.at(-1);
        if (turn?.id === previous.turnId && ["completed", "interrupted", "failed"].includes(String(turn.status))
          && Number(turn.completedAt ?? turn.completedAtMs) > 0)
          ended = { rpc: worker, snapshot, detached: true };
      }
    }));
    if (generation !== this.closedGeneration) return;
    const live = found.filter(Boolean);
    if (live.length > 1 || (!live.length && uncertain))
      throw new GatewayRequestError("shared_unconfirmed", "未能核实唯一的执行服务，请刷新对话。");
    if (live[0]) {
      this.detached.set(id, { file: live[0].file, turnId: String(live[0].snapshot.thread.sharedTurnId) });
      return live[0];
    }
    if (previous && this.detached.get(id) === previous && (ended || !files.some(w => w.file === previous.file)))
      this.detached.delete(id);
    return ended ?? (rpc && current ? { rpc, snapshot: current, detached: false } : undefined);
  }
  async read(id: string) {
    return (await this.locate(id))?.snapshot;
  }
  async control(threadId: string, turnId: string, steer?: { input: unknown[]; clientUserMessageId: string }) {
    const owner = await this.locate(threadId).catch(() => undefined);
    if (!owner || !turnId || owner.snapshot.thread.sharedTurnId !== turnId)
      throw new GatewayRequestError("no_active_turn", "当前轮次已变化或共享服务已断开，未发送操作。请刷新对话。");
    const { rpc } = owner;
    if (steer && (owner.detached || await this.get() !== rpc))
      throw new GatewayRequestError("no_active_turn", "原窗口已断开。只能停止原轮次，请用原账号重新连接后再引导。");
    try {
      const reply = asRecord(steer
        ? await rpc.request("turn/steer", { threadId, expectedTurnId: turnId, input: steer.input, clientUserMessageId: steer.clientUserMessageId })
        : await rpc.request("turn/interrupt", { threadId, turnId }));
      if (!reply || (steer && reply.turnId !== turnId)) throw new Error("Unconfirmed turn");
    } catch {
      throw new GatewayRequestError("submission_state_unknown", "电脑未确认操作结果，请查看当前轮次。不会自动重试。");
    }
  }
}
