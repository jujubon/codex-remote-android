import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { taskCenter, type CenterIO } from "../src/task-center.js";
import { windowService } from "../src/shared-registry.js";
import { ExpiredWorker } from "../src/shared-windows.js";

const file = "isolated-" + randomUUID() + "/shared-endpoint.dpapi";
const d = { pid: 77, instance: randomUUID(), workerBirth: "time", port: 1, profile: "private-profile",
  manager: 5, token: "private-credential", account: "private-email", recoverable: true };
const entry = { pid: d.pid, file: "private-file", instance: d.instance };
function mock() {
  const state = { live: true, turn: "turn-a", pending: false, mismatched: false, terminal: false };
  const actions: unknown[] = [];
  const monitor = () => ({
    ready: true, close: vi.fn(),
    async request(method: string, params: any): Promise<any> {
      if (method === "server/diagnostics") return { process: { id: state.mismatched ? 1 : 77 },
        gauges: Object.entries({ "core.turns.active": Number(state.live), "app.requests.in_flight": 1,
          "core.mailbox.pending": Number(state.pending), "app.server_requests.pending": 0,
          "core.threads.live": 1, "app.requests.queued": 0 }).map(([name, value]) => ({ name, value })) };
      if (method === "thread/loaded/list") return { data: ["fixture-thread"] };
      if (method === "thread/read") {
        expect(params.includeTurns).toBe(false);
        return { thread: { id: params.threadId, name: "示例\n任务", preview: "private-body",
          status: { type: state.live ? "active" : "idle", activeFlags: state.live ? ["waitingOnApproval"] : [] } } };
      }
      if (method === "thread/turns/list") {
        expect(params.itemsView).toBe("notLoaded");
        return { data: [{ id: state.turn, status: state.live ? "inProgress" : "completed", startedAt: 10, completedAt: 12 }] };
      }
      if (method === "thread/queue/list") return { data: [] };
      if (method === "thread/backgroundTerminals/list") return { data: state.terminal ? [{}] : [] };
      if (method === "thread/goal/get") return { goal: null };
      if (method === "turn/interrupt") { actions.push(params); return {}; }
      throw new Error(method);
    },
  });
  const io: CenterIO = {
    inspect: async () => ({ kind: "absent", server: 0 }),
    list: async () => [entry], worker: async () => d, current: async () => d, open: async () => monitor(),
    wait: vi.fn(async () => {}), release: vi.fn(async () => true),
  };
  const run = (action = "list", key?: string): Promise<any> => taskCenter(file, { action, key }, io);
  return { run, state, io, actions };
}

describe("local task center", () => {
  it("only lists metadata and revalidates the chosen turn", async () => {
    const { run, actions, state, io } = mock();
    const result = await run();
    expect(result).toMatchObject({ services: 1, running: 1, loaded: 1, incomplete: false });
    expect(JSON.stringify(result)).not.toContain("private-");
    const [turn, service] = result.rows;
    expect(turn).toMatchObject({ title: "示例 任务", state: "待审批", canStop: true });
    expect((await run("stop", service.key)).ok).toBe(false);
    expect((await run("release", service.key)).ok).toBe(false);
    state.turn = "other";
    expect((await run("stop", turn.key)).ok).toBe(false);
    expect(actions).toEqual([]);
    expect((await run("stop", (await run()).rows[0].key)).ok).toBe(true);
    expect(actions).toEqual([{ threadId: "fixture-thread", turnId: "other" }]);
    expect(io.release).not.toHaveBeenCalled();
  });
  it("binds reconnect to exactly the selected instance, never falling back to cold start", async () => {
    const { run, io } = mock();
    const key = (await run()).rows[1].key;
    expect(await run("reconnect", key)).toEqual({ ok: true, instance: d.instance });
    io.inspect = async () => ({ kind: "normal", server: 0 });
    expect((await run("reconnect", key)).ok).toBe(false);
    const start = vi.fn(async () => { throw new Error("must not launch"); });
    await expect(windowService(file, async () => "identity", start, d.instance)).rejects.toThrow("unavailable");
    expect(start).not.toHaveBeenCalled();
  });
  it("requires independent stable idle reads and a missing manager", async () => {
    const { run, io, state } = mock();
    state.live = false;
    const [service] = (await run()).rows;
    expect(service.canRelease).toBe(true);
    expect((await run("release", service.key)).ok).toBe(true);
    expect(io.wait).toHaveBeenCalledWith(3000);
    expect(io.release).toHaveBeenCalledWith(entry, d);
  });
  it("accepts the lazy counters on idle live threads but still requires turn and queue evidence", async () => {
    const { run, io, state } = mock();
    state.live = false;
    const open = io.open;
    const skip = new Set(["core.mailbox.pending", "app.server_requests.pending"]);
    io.open = async d => {
      const rpc = await open(d);
      const request = rpc.request.bind(rpc);
      rpc.request = async (method, params) => {
        const value = await request(method, params) as any;
        if (method === "server/diagnostics") value.gauges = value.gauges.filter((g: any) => !skip.has(g.name));
        return value;
      };
      return rpc;
    };
    expect((await run()).rows[0].canRelease).toBe(true);
    for (const gauge of ["app.requests.queued", "core.turns.active"]) {
      skip.add(gauge);
      expect((await run()).rows[0].canRelease).toBe(false);
      skip.delete(gauge);
    }
  });
  it.each(["live", "turn", "pending", "desktop", "terminal", "manager", "identity"] as const)(
    "rejects an idle release if %s changes between observations", async change => {
      const { run, io, state } = mock();
      state.live = false;
      const [selected] = (await run()).rows;
      io.wait = async () => {
        if (change === "desktop") io.inspect = async () => ({ kind: "shared", server: d.pid });
        else if (change === "turn") state.turn = "next";
        else if (change === "manager") io.worker = async () => ({ ...d, recoverable: false, manager: 6 });
        else if (change === "identity") io.worker = async () => ({ ...d, workerBirth: "other" });
        else state[change] = true;
      };
      expect((await run("release", selected.key)).ok).toBe(false);
      expect(io.release).not.toHaveBeenCalled();
    });
  it("can inspect the original shared desktop before its launcher is upgraded", async () => {
    const { run, io } = mock();
    io.inspect = async () => ({ kind: "shared", server: d.pid });
    io.list = async () => [];
    io.current = async () => ({ pid: 77, token: d.token, port: d.port });
    const result = await run();
    expect(result.rows[0].canStop).toBe(true);
    expect(result.rows[1]).toMatchObject({ canReconnect: false, canRelease: false });
    expect(result.notice).toContain("旧版");
  });
  it("reports uncertain inventory and ignores PID reuse", async () => {
    const { run, io, state } = mock();
    state.mismatched = true;
    expect(await run()).toMatchObject({ running: 0, incomplete: true });
    io.worker = async () => { throw new ExpiredWorker(); };
    expect((await run()).incomplete).toBe(true);
    io.worker = async () => undefined;
    expect(await run()).toMatchObject({ services: 0, incomplete: false });
    await expect(run("shell", "not-an-id")).rejects.toThrow();
  });
});
