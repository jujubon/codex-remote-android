import { createHash } from "node:crypto";
import { asRecord, GatewayRequestError } from "./gateway-values.js";

type Row = Record<string, unknown>;
type Page = { data?: Row[]; nextCursor?: string | null; backwardsCursor?: string | null };
const pageBudget = 1280 * 1024;
const detailLimit = 32 * 1024 * 1024;
const chunkBytes = 192 * 1024;

// An extreme turn with thousands of short items (or unbounded metadata)
// can still exceed the budget after projection. Fail only that read.
export function historyPayload(message: unknown, requestId?: string) {
  const payload = JSON.stringify(message);
  if (Buffer.byteLength(payload) <= 2 * 1024 * 1024) return payload;
  return JSON.stringify({ type: "error", requestId, code: "history_too_large",
    message: "这段记录过大，请先在电脑端查看。手机连接已保留。" });
}

// Count whole turns, newest first. Even an unusually large latest turn needs
// its prompt, tool order and final answer, so project its large items below.
export function historyCount(recent: Row[]) {
  let bytes = 0;
  for (let i = 0; i < recent.length; i++) {
    bytes += Buffer.byteLength(JSON.stringify(recent[i])) + 1;
    if (bytes > pageBudget) return Math.max(i, 1);
  }
  return recent.length;
}

// Never slice a page and keep its old nextCursor: that would skip unseen turns.
// Ask the source for the smaller boundary and use its opaque cursor verbatim.
export async function sizedHistory<T extends Page>(limit: number, fetchPage: (limit: number) => Promise<T>) {
  const first = await fetchPage(limit);
  const rows = first.data ?? [];
  const count = historyCount(rows);
  if (count === rows.length) return first;
  const smaller = await fetchPage(count);
  if ((smaller.data?.length ?? 0) > count || (!smaller.nextCursor && (smaller.data?.length ?? 0) < rows.length)) {
    // Some older servers accept a limit but omit cursors. Keep their complete result.
    return first;
  }
  return smaller;
}

const legacyPrefix = "rove-before:";
export function legacyHistory(all: Row[], cursor: string | null, limit: number) {
  const before = cursor?.startsWith(legacyPrefix) ? cursor.slice(legacyPrefix.length) : undefined;
  const end = before ? all.findIndex(turn => turn.id === before) : all.length;
  if (end < 0) throw new GatewayRequestError("history_changed", "历史位置已变化，请重新打开对话。");
  const recent = all.slice(Math.max(0, end - limit), end).reverse();
  const count = historyCount(recent);
  const anchor = recent[count - 1]?.id;
  if (count < end && (typeof anchor !== "string" || !anchor)) {
    throw new GatewayRequestError("history_changed", "历史轮次缺少标识，请重新打开对话。");
  }
  return { data: recent.slice(0, count), nextCursor: count < end ? legacyPrefix + anchor : null };
}

function excerpt(value: unknown, chars: number) {
  if (typeof value !== "string") return undefined;
  return value.length > chars ? value.slice(0, chars) + "…" : value;
}

// Values are only admitted from already-authorized conversation payloads. A
// lookup cannot read a file, start a thread, or substitute another thread's item.
export class HistoryWire {
  private readonly entries = new Map<string, { threadId: string; body: Buffer }>();
  private retained = 0;

  constructor(private readonly budget = 64 * 1024 * 1024) {}

  clear() {
    this.entries.clear();
    this.retained = 0;
  }

  chunk(threadId: string, key: string, offset: number) {
    const entry = this.entries.get(key);
    if (!entry || entry.threadId !== threadId) {
      throw new GatewayRequestError("item_expired", "详情已过期，请重新打开对话并加载这段记录。");
    }
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= entry.body.length || offset % chunkBytes !== 0)
      throw new GatewayRequestError("invalid_item_offset", "详情读取位置无效。");
    this.entries.delete(key);
    this.entries.set(key, entry);
    return { bytes: entry.body.length, data: entry.body.subarray(offset, offset + chunkBytes).toString("base64") };
  }

  private preview(threadId: string, raw: unknown, compact = false) {
    const item = asRecord(raw);
    if (!item) return raw;
    const kind = String(item.type ?? "").toLowerCase();
    const image = kind === "imagegeneration" && typeof item.result === "string" && !!item.result;
    const command = kind.includes("command");
    const json = JSON.stringify(item);
    const bytes = Buffer.byteLength(json);
    // Keep ordinary long answers inline. Oversized pages still get the
    // compact pass, and the phone reads those answers in bounded chunks.
    const answer = kind === "agentmessage" || kind === "assistantmessage";
    if (!image && bytes <= (compact ? 1536 : command ? 8192 : answer ? 256 * 1024 : 65536)) return raw;
    // Never replace a pending question with a tool preview.
    if (Array.isArray(item.questions) && item.questions.length) return raw;
    const stub: Row = {};
    for (const field of ["id", "itemId", "type", "status", "phase", "durationMs", "createdAt", "created_at",
      "clientUserMessageId", "clientId", "serverUserMessageId", "exitCode", "name", "server", "tool"]) {
      const value = item[field];
      if (typeof value === "number" || (typeof value === "string" && value.length <= 512)) stub[field] = value;
    }
    const fallback = image ? "生成的图片" : command ? "命令输出" : "完整内容";
    if (command) stub.command = excerpt(item.command, compact ? 96 : 280);
    const preview = excerpt(item.text ?? item.content ?? item.message, compact ? 160 : 520);
    stub.content = image || command ? fallback : preview || fallback;
    if (typeof item.text === "string") stub.text = stub.content;
    if (command) stub.aggregatedOutput = "展开查看完整输出";
    if (bytes > Math.min(detailLimit, this.budget)) {
      stub.content = "单条内容过大，请在电脑端查看。";
      if (command) stub.aggregatedOutput = stub.content;
      if (typeof item.text === "string") stub.text = stub.content;
      return stub;
    }
    const key = createHash("sha256").update(threadId).update("\0").update(json).digest("hex");
    const current = this.entries.get(key);
    if (current) this.entries.delete(key);
    else this.retained += bytes;
    this.entries.set(key, current ?? { threadId, body: Buffer.from(json) });
    while (this.retained > this.budget || this.entries.size > 4096) {
      const oldest = this.entries.keys().next().value!;
      this.retained -= this.entries.get(oldest)!.body.length;
      this.entries.delete(oldest);
    }
    return { ...stub, roveDetail: { key, bytes } };
  }

  turns(threadId: string, turns: unknown[]) {
    const project = (compact: boolean) => turns.map(raw => {
      const turn = asRecord(raw);
      if (!turn || !Array.isArray(turn.items)) return raw;
      return { ...turn, items: turn.items.map(item => this.preview(threadId, item, compact)) };
    });
    const page = project(false);
    if (Buffer.byteLength(JSON.stringify(page)) <= pageBudget) return page;
    return project(true);
  }

  snapshot(thread: Row) {
    if (typeof thread.id !== "string" || !Array.isArray(thread.turns)) return thread;
    return { ...thread, turns: this.turns(thread.id, thread.turns) };
  }

  event(threadId: string, raw: unknown) {
    const params = asRecord(raw);
    if (!params) return raw;
    const thread = asRecord(params.thread);
    if (thread && Array.isArray(thread.turns)) return { ...params, thread: this.snapshot(thread) };
    const turn = asRecord(params.turn);
    if (turn && Array.isArray(turn.items)) return { ...params, turn: this.turns(threadId, [turn])[0] };
    if (params.item) return { ...params, item: this.preview(threadId, params.item) };
    return raw;
  }
}
