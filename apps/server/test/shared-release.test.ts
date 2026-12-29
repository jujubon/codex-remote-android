import { describe, expect, it, vi } from "vitest";
import { inspectReleasedService, releaseWhenIdle } from "../src/shared-release.js";
import { SharedRequestError } from "../src/shared-turns.js";
import { WindowLease } from "../src/shared-registry.js";

const pid = 1234;
const endpoint = { port: 12345, token: "synthetic" };
const id = "00000000-0000-0000-0000-000000000000";
const empty = { data: [], nextCursor: null };
const idle = { type: "idle" };
const child = {
  id, status: { type: "notLoaded" }, parentThreadId: "old-parent", canAcceptDirectInput: false,
  source: { subAgent: { thread_spawn: { parent_thread_id: "old-parent" } } },
};
function diagnostics(n = 1, gauges: Record<string, number> = {}) {
  return { process: { id: pid }, gauges: Object.entries({
    "core.turns.active": 0, "app.requests.in_flight": 1, "core.mailbox.pending": 0,
    "app.server_requests.pending": 0, "core.threads.live": n, "app.requests.queued": 0, ...gauges,
  }).map(([name, value]) => ({ name, value })) };
}

type Reply = (p: Record<string, unknown>) => unknown;
function monitor(overrides: Record<string, Reply> = {}) {
  const methods: Record<string, Reply> = {
    "thread/loaded/list": () => ({ data: [id] }),
    "thread/read": p => ({ thread: { id: p.threadId, status: idle } }),
    "thread/turns/list": () => ({ data: [{ id: "turn", status: "completed", completedAt: 100 }] }),
    "thread/queue/list": () => empty, "thread/backgroundTerminals/list": () => empty,
    "thread/goal/get": () => ({ goal: null }),
    "server/diagnostics": () => diagnostics(), ...overrides,
  };
  return {
    ready: true,
    close: vi.fn(function (this: { ready: boolean }) { this.ready = false; }),
    request: vi.fn(async (method: string, params: unknown) => {
      if (!Object.hasOwn(methods, method)) throw new Error("unexpected " + method);
      return methods[method]!(params as Record<string, unknown>);
    }),
  };
}

function paged() {
  return monitor({
    "thread/loaded/list": p => p.cursor ? { data: ["second"] } : { data: ["first"], nextCursor: "next" },
    "server/diagnostics": () => diagnostics(2),
  });
}
function orphan(extra: Record<string, Reply> = {}) {
  return monitor({ "thread/read": () => ({ thread: child }), ...extra });
}

const worker = () => ({ pid, exitCode: null as number | null, signalCode: null, kill: vi.fn(() => true) });
const noDelay = async () => {};
describe("retiring only the original service after desktop exit", () => {
  it.each(["false", "throw"])("restores the lease after a failed exit (%s) and samples twice again", async mode => {
    const cli = worker(), lease = new WindowLease();
    lease.detach();
    let tries = 0, scans = 0;
    const make = () => { scans++; return monitor(); };
    await releaseWhenIdle(cli, make(), endpoint, {
      connect: async () => make(), generation: lease.generation, retire: lease.retire,
      cancelRetirement: lease.cancelRetirement,
      terminate: async () => {
        if (++tries === 1) {
          if (mode === "throw") throw new Error("denied");
          return false;
        }
        return true;
      },
      delay: async () => {
        if (tries === 1 && scans === 2) {
          expect(lease.attach()).toBe(true);
          lease.detach();
        }
        if (scans > 4) throw new Error("no recovery");
      },
    });
    expect(tries).toBe(2);
    expect(scans).toBe(4);
  });
  it("blocks retirement when a new desktop attaches during the final RPC and resets both idle samples", async () => {
    const cli = worker(), lease = new WindowLease();
    expect(lease.attach()).toBe(false);
    lease.detach();
    let scans = 0;
    const make = () => monitor({
      "server/diagnostics": () => {
        if (++scans === 2) expect(lease.attach()).toBe(true);
        return diagnostics();
      },
    });
    await releaseWhenIdle(cli, make(), endpoint, {
      connect: async () => make(), generation: lease.generation, retire: lease.retire,
      delay: async ms => {
        if (ms === 1000) {
          expect(cli.kill).not.toHaveBeenCalled();
          lease.detach();
        }
      },
    });
    expect(scans).toBe(4);
    expect(cli.kill).toHaveBeenCalledTimes(1);
    expect(lease.attach()).toBe(false);
  });
  it("invalidates an idle check even when a new client has already disconnected", () => {
    const lease = new WindowLease();
    lease.detach();
    const before = lease.generation()!;
    expect(lease.attach()).toBe(true);
    expect(lease.attach()).toBe(false);
    lease.detach();
    expect(lease.retire(before)).toBe(false);
    expect(lease.retire(lease.generation()!)).toBe(true);
  });
  it("requires two full scans over separate connections, including every page", async () => {
    const first = paged(), second = paged(), cli = worker();
    const connect = vi.fn(async () => second);
    const delay = vi.fn(noDelay);
    await releaseWhenIdle(cli, first, endpoint, { connect, delay });
    expect(connect).toHaveBeenCalledExactlyOnceWith(endpoint);
    for (const m of [first, second]) {
      expect(m.request).toHaveBeenCalledWith("thread/read", { threadId: "second", includeTurns: false });
      expect(m.request).toHaveBeenCalledWith("thread/turns/list",
        { threadId: "first", limit: 1, sortDirection: "desc", itemsView: "notLoaded" });
      expect(m.ready).toBe(false);
    }
    expect(delay).toHaveBeenCalledExactlyOnceWith(3000);
    expect(cli.kill).toHaveBeenCalledOnce();
  });
  it("requires a longer, stable recheck of a completed detached child", async () => {
    const cli = worker(), delay = vi.fn(noDelay);
    await releaseWhenIdle(cli, orphan(), endpoint, { connect: async () => orphan(), delay });
    expect(delay).toHaveBeenCalledExactlyOnceWith(15000);
    expect(cli.kill).toHaveBeenCalledOnce();
  });
  it("resets a previous receipt after a disconnect and reconnects only to the original endpoint", async () => {
    const cli = worker(), bad = monitor({ "thread/loaded/list": () => { throw new Error("disconnected"); } });
    const connect = vi.fn(async () => monitor()).mockResolvedValueOnce(bad);
    await releaseWhenIdle(cli, monitor(), endpoint, { connect, delay: noDelay });
    expect(connect.mock.calls.map(c => c[0])).toEqual([endpoint, endpoint, endpoint]);
    expect(bad.ready).toBe(false);
    expect(cli.kill).toHaveBeenCalledOnce();
  });
  it("keeps the worker when a new task starts between observations", async () => {
    const cli = worker();
    const active = monitor({ "thread/read": () => ({ thread: { id, status: { type: "active", activeFlags: [] } } }) });
    const reasons: string[] = [];
    await releaseWhenIdle(cli, monitor(), endpoint, {
      connect: async () => active, delay: async () => { if (reasons.length >= 2) cli.exitCode = 0; },
      report: reason => { reasons.push(reason); },
    });
    expect(reasons).toEqual(["recheck", "busy"]);
    expect(cli.kill).not.toHaveBeenCalled();
  });
  it("rejects a different last turn until its own stable recheck", async () => {
    const cli = worker();
    const next = () => monitor({ "thread/turns/list": () => ({ data: [{ id: "later", status: "completed" }] }) });
    const connect = vi.fn(async () => next());
    await releaseWhenIdle(cli, monitor(), endpoint, { connect, delay: noDelay });
    expect(connect).toHaveBeenCalledTimes(2);
    expect(cli.kill).toHaveBeenCalledOnce();
  });
  it("never kills a process after natural exit during confirmation", async () => {
    const cli = worker();
    await releaseWhenIdle(cli, monitor(), endpoint, { connect: async () => monitor({
      "server/diagnostics": () => { cli.exitCode = 0; return diagnostics(); },
    }), delay: noDelay });
    expect(cli.kill).not.toHaveBeenCalled();
  });
  it("backs off without turning a long timeout into permission to stop", async () => {
    const cli = worker(), pauses: number[] = [];
    const make = () => monitor({ "thread/read": () => { throw new Error("no receipt"); } });
    await releaseWhenIdle(cli, make(), endpoint, {
      connect: async () => make(), delay: async ms => { pauses.push(ms); if (pauses.length === 5) cli.exitCode = 1; },
    });
    expect(pauses).toEqual([5000, 10000, 20000, 30000, 30000]);
    expect(cli.kill).not.toHaveBeenCalled();
  });
});

describe("positive idle evidence", () => {
  it.each([
    ["unknown state", "thread/read", { thread: { id, status: { type: "notLoaded" } } }],
    ["wrong id", "thread/read", { thread: { id: "different", status: idle } }],
    ["approval", "thread/read", { thread: { ...child, status: { type: "active", activeFlags: ["waitingOnApproval"] } } }],
    ["needs input", "thread/read", { thread: { ...child, status: { type: "idle", activeFlags: ["waitingOnUserInput"] } } }],
    ["ongoing child", "thread/read", { thread: { ...child, status: { type: "active", activeFlags: [] } } }],
    ["ongoing turn", "thread/turns/list", { data: [{ id: "t", status: "inProgress" }] }],
    ["mismatched turn", "thread/turns/list", { data: [{ id: "t", status: "completed", threadId: "other" }] }],
    ["queued prompt", "thread/queue/list", { data: [{}] }],
    ["partial queue", "thread/queue/list", { data: [], nextCursor: "incomplete" }],
    ["terminal", "thread/backgroundTerminals/list", { data: [{}] }],
    ["active goal", "thread/goal/get", { goal: { threadId: id, status: "active" } }],
    ["changed service", "server/diagnostics", { ...diagnostics(), process: { id: 5678 } }],
    ["mailbox", "server/diagnostics", diagnostics(1, { "core.mailbox.pending": 1 })],
    ["live requests", "server/diagnostics", diagnostics(1, { "app.requests.in_flight": 2 })],
    ["queue", "server/diagnostics", diagnostics(1, { "app.requests.queued": 1 })],
    ["pending review", "server/diagnostics", diagnostics(1, { "app.server_requests.pending": 1 })],
    ["active turn in worker", "server/diagnostics", diagnostics(1, { "core.turns.active": 1 })],
    ["missing live id", "server/diagnostics", diagnostics(2)],
    ["duplicate page", "thread/loaded/list", { data: [id, id] }],
    ["cursor loop", "thread/loaded/list", { data: [], nextCursor: "loop" }],
  ] as const)("protects %s", async (_name, method, response) => {
    expect(await inspectReleasedService(monitor({ [method]: () => response }), pid)).toHaveProperty("hold");
  });
  it("never accepts a changing list, even with unchanged number of threads", async () => {
    let first = true;
    const m = monitor({ "thread/loaded/list": () => { first = !first; return { data: [first ? "new" : id] }; } });
    expect(await inspectReleasedService(m, pid)).toEqual({ hold: "incomplete" });
  });
  it("checks pending work before releasing an empty service", async () => {
    const m = monitor({ "thread/loaded/list": () => empty, "server/diagnostics": () => diagnostics(0) });
    expect(await inspectReleasedService(m, pid)).toMatchObject({ detached: false });
    expect(await inspectReleasedService(monitor({ "thread/loaded/list": () => empty }), pid)).toHaveProperty("hold");
  });
  it("skips expensive per-thread reads when a large workspace is still active", async () => {
    const m = monitor({
      "thread/loaded/list": () => ({ data: Array.from({ length: 120 }, (_, n) => "thread-" + n) }),
      "server/diagnostics": () => diagnostics(120, { "core.turns.active": 1 }),
    });
    expect(await inspectReleasedService(m, pid)).toHaveProperty("hold");
    expect(m.request.mock.calls.map(c => c[0])).toEqual(["thread/loaded/list", "server/diagnostics"]);
  });
  it("requires the final process counters even after an idle preflight", async () => {
    const m = paged();
    let checks = 0;
    const read = m.request.getMockImplementation()!;
    m.request.mockImplementation(async (method, params) => {
      if (method === "server/diagnostics" && ++checks === 2) return diagnostics(2, { "core.turns.active": 1 });
      return read(method, params);
    });
    expect(await inspectReleasedService(m, pid)).toHaveProperty("hold");
    expect(checks).toBe(2);
  });
  it("recognizes only the specific first-message response for the requested idle thread", async () => {
    const err = (t: string) => SharedRequestError.from({
      code: -32600, message: "thread " + t + " is not materialized yet; thread/turns/list is unavailable before first user message",
    });
    const blank = (t: string) => monitor({ "thread/turns/list": () => { throw err(t); } });
    expect(await inspectReleasedService(blank(id), pid)).toMatchObject({ detached: false });
    await expect(inspectReleasedService(blank(id.replace("0", "a")), pid)).rejects.toThrow();
    const redacted = SharedRequestError.from({ code: -32600, message: "private contents" });
    expect(JSON.stringify(redacted)).not.toContain("private");
    expect(redacted.unmaterializedThread).toBeUndefined();
  });
  it("still checks a temporary session for running terminals", async () => {
    const m = monitor({
      "thread/read": () => ({ thread: { id, status: idle, ephemeral: true } }),
      "thread/backgroundTerminals/list": () => ({ data: [{}] }),
    });
    expect(await inspectReleasedService(m, pid)).toMatchObject({ hold: "pending" });
    expect(m.request.mock.calls.map(c => c[0])).not.toContain("thread/turns/list");
  });
  it("requires proof of detached child identity, completed last turn and positive zero counters", async () => {
    const older = diagnostics();
    older.gauges = older.gauges.filter(g => g.name !== "core.turns.active");
    for (const m of [
      orphan({ "thread/read": () => ({ thread: { ...child, parentThreadId: "mismatch" } }) }),
      orphan({ "thread/read": () => ({ thread: { ...child, canAcceptDirectInput: true } }) }),
      orphan({ "thread/turns/list": () => empty }),
      orphan({ "thread/turns/list": () => ({ data: [{ id: "t", status: "completed" }] }) }),
      orphan({ "thread/turns/list": () => ({ data: [{ id: "t", status: "failed", completedAt: 100 }] }) }),
      orphan({ "server/diagnostics": () => older }),
      orphan({ "thread/queue/list": () => { throw new SharedRequestError(-32601); } }),
    ]) expect(await inspectReleasedService(m, pid)).toHaveProperty("hold");
    expect(await inspectReleasedService(orphan(), pid)).toMatchObject({ detached: true });
  });
  it("retains legacy idle support only when newer methods are explicitly unavailable", async () => {
    const unavailable = () => { throw new SharedRequestError(-32601); };
    const m = monitor({ "thread/turns/list": unavailable, "thread/goal/get": unavailable, "server/diagnostics": unavailable });
    expect(await inspectReleasedService(m, pid)).toMatchObject({ detached: false });
    await expect(inspectReleasedService(monitor({ "server/diagnostics": () => { throw new SharedRequestError(-32600); } }), pid)).rejects.toThrow();
  });
});
