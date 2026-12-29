import { appendFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { asRecord } from "./gateway-values.js";
import { SharedRequestError, SharedRpc, type Endpoint } from "./shared-turns.js";

type Monitor = Pick<SharedRpc, "ready" | "request" | "close">;
type Worker = Pick<import("node:child_process").ChildProcess, "pid" | "exitCode" | "signalCode" | "kill">;
type Hold = "incomplete" | "busy" | "pending" | "unconfirmed" | "retry";
type Inspection = { hold: Hold } | { stamp: string; detached: boolean };
type Reason = Hold | "recheck" | "recheck-child" | "released";
type Options = {
  connect?: (endpoint: Endpoint) => Promise<Monitor>;
  delay?: (ms: number) => Promise<void>;
  report?: (reason: Reason) => void;
  // A new window can attach between any two awaits, even inside a single scan.
  generation?: () => number | undefined;
  retire?: (generation: number) => boolean;
  cancelRetirement?: (generation: number) => void;
  terminate?: () => Promise<boolean>;
};

// No session IDs, endpoint details, prompts or RPC errors in this local log.
export function releaseLog(descriptor: string, pid: number | undefined) {
  const file = join(dirname(descriptor), "shared-release.log");
  let previous: Reason | undefined;
  return (reason: Reason) => {
    if (reason === previous) return;
    previous = reason;
    void stat(file).then(s => s.size, () => 0).then(size => {
      if (size < 96 * 1024) return appendFile(file, new Date().toISOString() + " " + pid + " " + reason + "\n");
    }).catch(() => {});
  };
}

const unsupported = Symbol("unsupported");
async function optional(monitor: Monitor, method: string, params: Record<string, unknown>) {
  try { return asRecord(await monitor.request(method, params)); }
  catch (error) {
    // Only explicit method-not-found can identify an older protocol. A timeout
    // or permission failure never counts as a successful empty check.
    if (error instanceof SharedRequestError && error.code === -32601) return unsupported;
    throw error;
  }
}

export async function loadedIds(monitor: Monitor) {
  const cursors = new Set<string>(), ids = new Set<string>();
  let cursor: string | undefined;
  for (let pageNumber = 0; pageNumber < 100; pageNumber++) {
    const page = asRecord(await monitor.request("thread/loaded/list", { limit: 1000, ...(cursor ? { cursor } : {}) }));
    if (!Array.isArray(page?.data)) return;
    for (const id of page.data) {
      if (typeof id !== "string" || !id.trim() || ids.has(id)) return;
      ids.add(id);
    }
    if (page.nextCursor == null) return [...ids].sort();
    if (typeof page.nextCursor !== "string" || !page.nextCursor || cursors.has(page.nextCursor)) return;
    cursor = page.nextCursor;
    cursors.add(cursor);
  }
}

const counters = ["core.turns.active", "core.mailbox.pending", "app.server_requests.pending", "app.requests.queued"];
async function quietServer(monitor: Monitor, pid: number, count: number, detached: boolean, strict = false) {
  const info = await optional(monitor, "server/diagnostics", {});
  if (info === unsupported) return !detached && !strict;
  if (asRecord(info?.process)?.id !== pid || !Array.isArray(info?.gauges)) return false;
  const values = new Map<string, number>();
  for (const item of info.gauges) {
    const gauge = asRecord(item);
    if (typeof gauge?.name !== "string") return false;
    if (!counters.includes(gauge.name) && gauge.name !== "core.threads.live" && gauge.name !== "app.requests.in_flight") continue;
    if (typeof gauge.value !== "number" ||
        !Number.isSafeInteger(gauge.value) || gauge.value < 0 || values.has(gauge.name)) return false;
    values.set(gauge.name, gauge.value);
  }
  // A fresh service has not necessarily registered unused counters yet.
  // For a detached child we require positive zero readings for every one.
  if (values.get("app.requests.in_flight") !== 1 || (values.get("core.threads.live") ?? 0) !== count) return false;
  // With ordinary idle threads the server registers pending request/mailbox
  // gauges lazily. Manual recovery still needs positive turn/queue readings,
  // a complete thread inventory and all per-thread checks on both connections.
  if (strict && (values.get("app.requests.queued") !== 0 || values.get("core.turns.active") !== 0)) return false;
  return counters.every(name => values.get(name) === 0 || (!detached && !values.has(name)));
}

async function noPendingWork(monitor: Monitor, threadId: string, detached: boolean, ephemeral: boolean) {
  // Ephemeral sessions have no queue, stored turns or goals, but can have a live terminal.
  const methods = ephemeral ? ["thread/backgroundTerminals/list"] : ["thread/queue/list", "thread/backgroundTerminals/list"];
  for (const name of methods) {
    const result = await optional(monitor, name, { threadId, limit: 1 });
    if (result === unsupported && !detached) continue;
    if (result === unsupported || !Array.isArray(result?.data) || result.data.length || result.nextCursor != null) return false;
  }
  if (ephemeral) return true;
  const result = await optional(monitor, "thread/goal/get", { threadId });
  if (result === unsupported) return !detached;
  if (result?.goal === null) return true;
  const goal = asRecord(result?.goal);
  return goal?.threadId === threadId && typeof goal.status === "string" &&
    ["complete", "paused", "blocked", "budgetLimited", "usageLimited"].includes(goal.status);
}

function detachedChild(thread: Record<string, unknown>, ids: Set<string>) {
  const parent = thread.parentThreadId;
  const source = asRecord(asRecord(asRecord(thread.source)?.subAgent)?.thread_spawn);
  return typeof parent === "string" && !!parent.trim() && !ids.has(parent) && source?.parent_thread_id === parent &&
    (thread.canAcceptDirectInput === false || thread.canAcceptDirectInput === null);
}

// Only after the original desktop transport has ended. Never resume, interrupt,
// unsubscribe or archive a thread to try to release a writer.
export async function inspectReleasedService(monitor: Monitor, pid: number, strict = false): Promise<Inspection> {
  const list = await loadedIds(monitor);
  if (!list) return { hold: "incomplete" };
  // Avoid walking a full workspace repeatedly while a long-running turn is
  // still visible in the service counters. Recheck them last in every case.
  if (list.length > 1 && !await quietServer(monitor, pid, list.length, false)) return { hold: "unconfirmed" };
  const ids = new Set(list);
  const stamps = [];
  let detached = false;
  for (const threadId of list) {
    const thread = asRecord(asRecord(await monitor.request("thread/read", { threadId, includeTurns: false }))?.thread);
    if (thread?.id !== threadId) return { hold: "incomplete" };
    const state = asRecord(thread.status);
    if (state?.type === "active" || (state?.activeFlags !== undefined &&
        (!Array.isArray(state.activeFlags) || state.activeFlags.length))) return { hold: "busy" };
    const staleChild = state?.type !== "idle";
    const ephemeral = thread.ephemeral === true;
    if (staleChild && (ephemeral || !(state?.type === "notLoaded" || state?.type === "systemError") || !detachedChild(thread, ids)))
      return { hold: "unconfirmed" };
    // No message bodies, commands or images are requested.
    const page = ephemeral ? unsupported : await optional(monitor, "thread/turns/list", {
      threadId, limit: 1, sortDirection: "desc", itemsView: "notLoaded",
    }).catch(error => {
      if (!staleChild && !thread.parentThreadId && error instanceof SharedRequestError &&
          error.unmaterializedThread === threadId) return { data: [], nextCursor: null };
      throw error;
    });
    let turn: Record<string, unknown> | null = null;
    if (strict && page === unsupported) return { hold: "incomplete" };
    if (page !== unsupported) {
      if (!Array.isArray(page?.data) || page.data.length > 1 || (!page.data.length && page.nextCursor != null))
        return { hold: "incomplete" };
      if (page.data.length) {
        turn = asRecord(page.data[0]);
        if (typeof turn?.id !== "string" || !turn.id.trim() || (turn.threadId != null && turn.threadId !== threadId))
          return { hold: "incomplete" };
        if (typeof turn.status !== "string" || !["completed", "interrupted", "failed"].includes(turn.status)) return { hold: "busy" };
      }
    }
    if (staleChild && (turn?.status !== "completed" || typeof turn.completedAt !== "number" ||
        !Number.isSafeInteger(turn.completedAt) || turn.completedAt <= 0)) return { hold: "unconfirmed" };
    if (!await noPendingWork(monitor, threadId, strict || staleChild, ephemeral)) return { hold: "pending" };
    detached ||= staleChild;
    stamps.push([threadId, thread.parentThreadId, state?.type, turn?.id, turn?.status, turn?.completedAt]);
  }
  const after = await loadedIds(monitor);
  if (!after || after.length !== list.length || after.some((id, i) => id !== list[i])) return { hold: "incomplete" };
  if (!await quietServer(monitor, pid, list.length, detached, strict)) return { hold: "unconfirmed" };
  return { stamp: JSON.stringify(stamps), detached };
}

export async function releaseWhenIdle(cli: Worker, monitor: Monitor, endpoint: Endpoint, options: Options = {}) {
  // A newer account may already own the on-disk descriptor. Reconnect only
  // to this launcher's original private endpoint and retain its child handle.
  const { connect = SharedRpc.open, delay = wait, report } = options;
  const alive = () => cli.exitCode === null && cli.signalCode === null;
  let previous: string | undefined;
  let retryMs = 5000;
  try {
    while (alive() && cli.pid) {
      const generation = options.generation ? options.generation() : 0;
      if (generation === undefined) {
        previous = undefined;
        retryMs = 5000;
        await delay(1000);
        continue;
      }
      let pause: number;
      try {
        if (!monitor.ready) {
          monitor.close();
          monitor = await connect(endpoint);
        }
        if (!alive()) return;
        const scan = await inspectReleasedService(monitor, cli.pid);
        if (!monitor.ready) throw new Error("Monitor disconnected");
        if ("hold" in scan) {
          previous = undefined;
          report?.(scan.hold);
          pause = retryMs;
          retryMs = Math.min(30000, retryMs * 2);
          if (scan.hold === "unconfirmed" || scan.hold === "incomplete" || retryMs === 30000) monitor.close();
        } else {
          const stamp = generation + ":" + scan.stamp;
          if (previous === stamp && alive() && (options.retire?.(generation) ?? true)) {
            let exited = false;
            try {
              exited = options.terminate ? await options.terminate() : cli.kill();
              if (!exited) throw new Error("Worker exit not confirmed");
              report?.("released");
              return;
            } finally {
              // Sending an exit request can fail. Restore the ability to
              // reattach and require two fresh idle observations before retry.
              if (!exited) options.cancelRetirement?.(generation);
            }
          }
          previous = stamp;
          report?.(scan.detached ? "recheck-child" : "recheck");
          retryMs = 5000;
          pause = scan.detached ? 15000 : 3000;
          monitor.close(); // require a second, independent authenticated read
        }
      } catch {
        previous = undefined;
        report?.("retry");
        monitor.close();
        pause = retryMs;
        retryMs = Math.min(30000, retryMs * 2);
      }
      if (alive()) await delay(pause);
    }
  } finally { monitor.close(); }
}
