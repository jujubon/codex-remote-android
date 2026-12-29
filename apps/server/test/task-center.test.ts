import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { idleForRollback, taskCenter, type CenterIO } from "../src/task-center.js";
import { windowService } from "../src/shared-registry.js";
import { ExpiredWorker } from "../src/shared-windows.js";

const file = "isolated-" + randomUUID() + "/shared-endpoint.dpapi";
const d = { pid: 77, instance: randomUUID(), workerBirth: "time", port: 1, profile: "private-profile",
  manager: 5, token: "private-credential", account: "private-email", recoverable: true };
const entry = { pid: d.pid, file: "private-file", instance: d.instance };
function mock() {
  const state = { live: true, turn: "turn-a", pending: false, mismatched: false, terminal: false,
    approval: true, confirmed: true };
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
          status: { type: state.live ? "active" : "idle", activeFlags: state.live && state.approval ? ["waitingOnApproval"] : [] } } };
      }
      if (method === "thread/turns/list") {
        expect(params.itemsView).toBe("notLoaded");
        return { data: [{ id: state.turn, status: state.live ? "inProgress" : "completed", startedAt: 10, completedAt: 12 }] };
      }
      if (method === "thread/queue/list") return { data: [] };
      if (method === "thread/backgroundTerminals/list") return { data: state.terminal ? [{}] : [] };
      if (method === "thread/goal/get") return { goal: null };
      if (method === "turn/interrupt") { actions.push(params); return {}; }
      if (method === "turn/steer") { actions.push(params); return { turnId: state.confirmed ? state.turn : "other" }; }
      throw new Error(method);
    },
  });
  const io: CenterIO = {
    inspect: async () => ({ kind: "absent", server: 0 }),
    list: async () => [entry], worker: async () => d, current: async () => d, open: async () => monitor(),
    wait: vi.fn(async () => {}), release: vi.fn(async () => true),
  };
  const run = (action = "list", key?: string, text?: string): Promise<any> => taskCenter(file, { action, key, text }, io);
  return { run, state, io, actions };
}

describe("local task center", () => {
  it("blocks rollback for running, terminal, unknown or changed writers without mutating them", async () => {
    const { io, state, actions } = mock();
    expect(await idleForRollback(file, io)).toBe(false);
    state.live = false;
    expect(await idleForRollback(file, io)).toBe(true);
    state.terminal = true;
    expect(await idleForRollback(file, io)).toBe(false);
    state.terminal = false;
    io.inspect = async () => ({ kind: "unknown", server: 0 });
    expect(await idleForRollback(file, io)).toBe(false);
    io.inspect = async () => ({ kind: "absent", server: 0 });
    let n = 0;
    io.worker = async () => ++n === 1 ? d : { ...d, workerBirth: "reused" };
    expect(await idleForRollback(file, io)).toBe(false);
    expect(actions).toHaveLength(0);
    expect(io.release).not.toHaveBeenCalled();
  });
  it("aims opening at the verified window, never approves, and cannot steer a detached or changed target", async () => {
    const { run, actions, state, io } = mock();
    let identity = "119-639051501234567890-88-77";
    io.inspect = async () => ({ kind: "shared", server: d.pid, identity });
    io.navigate = vi.fn(async () => {});
    const approval = (await run()).rows[0];
    expect(approval).toMatchObject({ canOpen: true, canSteer: false, canStop: true });
    expect((await run("open", approval.key)).ok).toBe(true);
    expect(io.navigate).toHaveBeenCalledWith("fixture-thread", identity);
    expect((await run("steer", approval.key, "no")).ok).toBe(false);
    state.approval = false;
    const row = (await run()).rows[0];
    expect(row.canSteer).toBe(true);
    await expect(run("steer", row.key, "  ")).rejects.toThrow();
    await expect(run("steer", row.key, "x".repeat(4001))).rejects.toThrow();
    identity = "120-639051501234567892-88-77";
    expect((await run("open", row.key)).ok).toBe(false);
    expect((await run("steer", row.key, "no")).ok).toBe(false);
    const newRow = (await run()).rows[0];
    state.turn = "turn-b";
    expect((await run("steer", newRow.key, "no")).ok).toBe(false);
    io.inspect = async () => ({ kind: "absent", server: 0 });
    const other = (await run()).rows[0];
    expect(other).toMatchObject({ canStop: true, canOpen: false, canSteer: false });
    expect((await run("steer", other.key, "no")).ok).toBe(false);
    expect(actions).toEqual([]);
    expect(io.navigate).toHaveBeenCalledOnce();
  });
  it("requires the original writer and exact steer response with no retry on uncertainty", async () => {
    const { run, actions, state, io } = mock();
    state.approval = false;
    io.inspect = async () => ({ kind: "cockpit", server: d.pid, identity: "119-639051501234567890" });
    const row = (await run()).rows[0];
    expect((await run("steer", row.key, "  guide  ")).ok).toBe(true);
    expect(actions).toEqual([{ threadId: "fixture-thread", expectedTurnId: "turn-a",
      input: [{ type: "text", text: "guide", text_elements: [] }], clientUserMessageId: expect.any(String) }]);
    state.confirmed = false;
    expect((await run("steer", row.key, "next")).message).toContain("不会自动重发");
    let count = 0;
    io.current = async () => ++count === 1 ? d : { ...d, token: "changed" };
    expect((await run("steer", row.key, "wrong writer")).ok).toBe(false);
    expect(actions).toHaveLength(2);
  });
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
