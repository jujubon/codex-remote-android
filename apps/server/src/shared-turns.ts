import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { WebSocket } from "ws";
import { asRecord, GatewayRequestError } from "./gateway-values.js";
import { nativeSnapshot, type DesktopSnapshot } from "./desktop-sync.js";
import { statusType, turnInProgress } from "./gateway-thread-projection.js";
import { sharedDescriptor } from "./shared-windows.js";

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
  for (let page = 0; page < 10; page++) {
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
  private stamp = "";
  private retryAfter = 0;
  constructor(private readonly descriptor: string,
    private readonly connect = async (file: string) => SharedRpc.open(await sharedDescriptor(file))) {}
  close() {
    void this.connection?.then(rpc => rpc.close(), () => {});
    this.connection = undefined;
  }
  private async get() {
    const s = await stat(this.descriptor).catch(() => undefined);
    const stamp = s ? s.mtimeMs + ":" + s.size : "";
    if (stamp !== this.stamp) { this.close(); this.stamp = stamp; this.retryAfter = 0; }
    if (!s || s.size < 100 || s.size > 8192 || Date.now() < this.retryAfter) return;
    const pending = this.connection ??= this.connect(this.descriptor);
    const rpc = await pending.catch(() => undefined);
    if (pending !== this.connection) return;
    if (rpc?.ready) return rpc;
    this.close();
    this.retryAfter = Date.now() + 3000;
  }
  async probe(): Promise<boolean> {
    // No thread is opened or resumed. Each command still revalidates its turn.
    const rpc = await this.get();
    if (!rpc) return false;
    const page = asRecord(await rpc.request("thread/loaded/list", { limit: 1 }));
    return rpc.ready && Array.isArray(page?.data) && rpc === await this.connection;
  }
  async read(id: string) {
    const rpc = await this.get();
    return rpc ? loadedSnapshot(rpc, id) : undefined;
  }
  async control(threadId: string, turnId: string, steer?: { input: unknown[]; clientUserMessageId: string }) {
    const rpc = await this.get();
    const live = rpc && await loadedSnapshot(rpc, threadId).catch(() => undefined);
    if (!rpc || !turnId || live?.thread.sharedTurnId !== turnId)
      throw new GatewayRequestError("no_active_turn", "当前轮次已变化或共享服务已断开，未发送操作。请刷新对话。");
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
