import { asRecord } from "./gateway-values.js";
import { SharedRpc } from "./shared-turns.js";
import { sharedDescriptor } from "./shared-windows.js";
import { workerFiles } from "./shared-registry.js";

type Worker = Awaited<ReturnType<typeof workerFiles>>[number];
type Reader = Pick<SharedRpc, "request" | "close">;
type Connect = (entry: Worker) => Promise<Reader>;
export type WorkerTask = Worker & { threadId: string; turnId: string; title: string };

async function open(entry: Worker) {
  const d = await sharedDescriptor(entry.file);
  if (d.pid !== entry.pid || d.instance !== entry.instance) throw new Error("Worker changed");
  return SharedRpc.open(d);
}

export async function inspectedThread(rpc: Reader, threadId: string) {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(threadId)) throw new Error("Unknown thread");
  const meta = asRecord(asRecord(await rpc.request("thread/read", { threadId, includeTurns: false }))?.thread);
  if (meta?.id !== threadId) throw new Error("Wrong thread");
  const name = typeof meta.name === "string" ? meta.name : "";
  const title = name.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim().slice(0, 78) || "未命名对话";
  const status = asRecord(meta.status);
  const flags = Array.isArray(status?.activeFlags) ? status.activeFlags : [];
  const active = status?.type === "active";
  const phase = !active ? status?.type === "idle" ? "空闲" : "待核实"
    : flags.includes("waitingOnApproval") ? "待审批" : flags.includes("waitingOnUserInput") ? "待输入" : "执行中";
  const summary = { threadId, title, phase, active, child: !!meta.parentThreadId, turnId: "", since: 0 };
  if (!active) return summary;
  const page = asRecord(await rpc.request("thread/turns/list", {
    threadId, limit: 1, sortDirection: "desc", itemsView: "notLoaded",
  }));
  const latest = Array.isArray(page?.data) && page.data.length === 1 ? asRecord(page.data[0]) : undefined;
  if (latest?.status !== "inProgress" || typeof latest.id !== "string" || !latest.id ||
      (latest.threadId && latest.threadId !== threadId)) return { ...summary, phase: "待核实" };
  return { ...summary, turnId: latest.id, since: typeof latest.startedAt === "number" ? latest.startedAt : 0 };
}

async function task(rpc: Reader, entry: Worker, threadId: string): Promise<WorkerTask | undefined> {
  const { turnId, title } = await inspectedThread(rpc, threadId);
  return turnId ? { ...entry, threadId, turnId, title } : undefined;
}

export async function runningTasks(file: string, connect: Connect = open, list = workerFiles) {
  const result: WorkerTask[] = [];
  let incomplete = false;
  for (const entry of await list(file)) {
    let rpc: Reader | undefined;
    try {
      rpc = await connect(entry);
      let cursor: string | undefined;
      const seen = new Set<string>();
      do {
        const page = asRecord(await rpc.request("thread/loaded/list", { cursor, limit: 100 }));
        if (!Array.isArray(page?.data)) throw new Error("No loaded thread list");
        for (const id of page.data) {
          if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(id)) { incomplete = true; continue; }
          const row = await task(rpc, entry, id).catch(() => { incomplete = true; });
          if (row) result.push(row);
        }
        if (page.nextCursor == null) break;
        if (typeof page.nextCursor !== "string" || seen.has(page.nextCursor) || seen.size >= 100)
          throw new Error("Incomplete thread list");
        cursor = page.nextCursor;
        seen.add(cursor);
      } while (cursor);
    } catch { incomplete = true; }
    finally { rpc?.close(); }
  }
  return { result, incomplete };
}

export async function stopTask(row: WorkerTask, connect: Connect = open) {
  const rpc = await connect(row);
  try {
    const fresh = await task(rpc, row, row.threadId);
    if (fresh?.turnId !== row.turnId) return false;
    const receipt = await rpc.request("turn/interrupt", { threadId: row.threadId, turnId: row.turnId });
    if (!asRecord(receipt)) throw new Error("Unconfirmed stop");
    return true;
  } finally { rpc.close(); }
}
