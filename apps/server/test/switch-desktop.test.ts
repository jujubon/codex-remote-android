import { describe, expect, it, vi } from "vitest";
import { WindowsSwitchDesktop, type inspectDesktop } from "../src/switch-desktop.js";

type State = Awaited<ReturnType<typeof inspectDesktop>>;
function snapshot(kind: State["kind"], identity = ""): State { return { kind, identity, server: 123 }; }
const old = snapshot("shared", "old");
function fixture(states: State[], status = "idle", email = "target@example.test") {
  const inspect = vi.fn(async (_expected?: string, checkExit?: () => Promise<boolean>) => {
    const state = states.shift() ?? snapshot("unknown");
    if (checkExit && state.kind === "closed" && !await checkExit()) return snapshot("pending");
    return state;
  });
  const rpc = {
    ready: true,
    request: vi.fn(async (method: string) => {
      if (method === "thread/loaded/list") return { data: ["thread"] };
      if (method === "thread/read") return { thread: { id: "thread", status: { type: status } } };
      if (method === "account/read") return { account: { email } };
      if (method === "thread/turns/list" || method === "thread/queue/list" || method === "thread/backgroundTerminals/list")
        return { data: [] };
      if (method === "thread/goal/get") return { goal: null };
      if (method === "server/diagnostics") return { process: { id: 123 }, gauges: [
        { name: "core.threads.live", value: 1 }, { name: "app.requests.in_flight", value: 1 },
      ] };
      throw new Error("unexpected action");
    }),
    close: vi.fn(),
  };
  const connect = vi.fn(async () => rpc);
  const workers = vi.fn(async (_file: string, current: number) => current === 0 && !inspect.mock.calls.some(([id]) => id === "old"));
  return { desktop: new WindowsSwitchDesktop("", inspect, connect, workers), inspect, rpc, connect, workers };
}

describe("unattended desktop replacement", () => {
  const email = "target@example.test";
  it.each(["normal", "cockpit", "multiple", "unknown", "starting", "absent"] as const)("cannot schedule a close for %s", async kind => {
    const { desktop, inspect, connect } = fixture([snapshot(kind, "unrelated")]);
    await expect(desktop.idleDesktop(email)).rejects.toThrow();
    expect(inspect.mock.calls).toEqual([[]]);
    expect(connect).not.toHaveBeenCalled();
  });
  it("requires the same login and an active worker record", async () => {
    const { desktop, inspect, workers } = fixture([old, old]);
    await expect(desktop.idleDesktop("other@example.test")).rejects.toThrow("账号");
    workers.mockResolvedValue(false);
    await expect(desktop.idleDesktop(email)).rejects.toThrow("未登记");
    expect(inspect.mock.calls).toEqual([[], []]);
  });
  it("holds while a turn or an older service is still running", async () => {
    const { desktop, inspect, workers } = fixture([old, old], "active");
    expect((await desktop.idleDesktop(email)).stamp).toBeUndefined();
    workers.mockResolvedValue(true);
    expect((await desktop.idleDesktop(email)).stamp).toBeUndefined();
    expect(inspect.mock.calls).toEqual([[], []]);
  });
  it("requires matching independent scans, confirmed exit, worker release, and no replacement window", async () => {
    const { desktop, inspect, workers } = fixture([old, old, snapshot("closed"), snapshot("absent"), snapshot("absent")]);
    const checkLogin = vi.fn(async () => {});
    const idle = await desktop.idleDesktop(email);
    expect(idle.stamp).toBeTruthy();
    expect(await desktop.prepare(false, false, { ...idle, email, checkLogin })).toBe("old");
    expect(inspect.mock.calls).toEqual([[], [], ["old"], [], []]);
    expect(workers.mock.calls.map(([, id]) => id)).toEqual([123, 0, 123, 0, 0]);
    expect(checkLogin).toHaveBeenCalledOnce();
  });
  it.each(["changed", "pending"] as const)("never escalates or retries a blocked close (%s)", async kind => {
    const { desktop, inspect } = fixture([old, old, snapshot(kind)]);
    const idle = await desktop.idleDesktop(email);
    await expect(desktop.prepare(true, true, { ...idle, email, checkLogin: async () => {} })).rejects.toThrow("未切号");
    expect(inspect.mock.calls).toEqual([[], [], ["old"]]);
  });
  it("stops if a different desktop opens after the old window exits", async () => {
    const { desktop } = fixture([old, old, snapshot("closed"), snapshot("absent"), snapshot("normal", "new")]);
    const idle = await desktop.idleDesktop(email);
    await expect(desktop.prepare(false, false, { ...idle, email, checkLogin: async () => {} })).rejects.toThrow("新的桌面");
  });
  it("stops before closing if the desktop identity or the login changes", async () => {
    const { desktop, inspect } = fixture([old, snapshot("shared", "new"), old]);
    const idle = await desktop.idleDesktop(email);
    const changed = { ...idle, email, checkLogin: async () => { throw new Error("login changed"); } };
    await expect(desktop.prepare(false, false, changed)).rejects.toThrow("状态已变化");
    await expect(desktop.prepare(false, false, changed)).rejects.toThrow("login changed");
    expect(inspect.mock.calls).toEqual([[], [], []]);
  });
});

describe("shared desktop replacement", () => {
  it("requires a confirmed exit and an empty process inventory before switching", async () => {
    const { desktop, inspect, rpc } = fixture([old, snapshot("closed"), snapshot("absent")]);
    expect(await desktop.prepare()).toBe("old");
    expect(inspect.mock.calls).toEqual([[], ["old"], []]);
    expect(rpc.close).toHaveBeenCalledOnce();
  });
  it("requires opt-in for the tray even after a normal close request", async () => {
    const { desktop, inspect } = fixture([old, snapshot("pending")]);
    await expect(desktop.prepare()).rejects.toThrow("未切号");
    expect(inspect.mock.calls).toEqual([[], ["old"]]);
  });
  it("rechecks idle on the same hidden desktop and waits for exiting helpers", async () => {
    const { desktop, inspect, connect } = fixture([old, snapshot("pending"), snapshot("closed"), snapshot("starting"), snapshot("absent")]);
    expect(await desktop.prepare(true)).toBe("old");
    expect(inspect.mock.calls[2]).toEqual(["old", expect.any(Function)]);
    expect(connect.mock.calls).toEqual([[123], [123]]);
  });
  it.each(["pending", "changed"] as const)("blocks on a dialog or changed identity (%s)", async kind => {
    const { desktop, connect } = fixture([old, snapshot("pending"), snapshot(kind)]);
    await expect(desktop.prepare(true)).rejects.toThrow("未切号");
    expect(connect).toHaveBeenCalledOnce();
  });
  it("refuses tray exit if a task started after closing the window", async () => {
    const { desktop, rpc } = fixture([old, snapshot("pending"), snapshot("closed"), snapshot("absent")]);
    rpc.request.mockResolvedValueOnce({ data: [] }).mockResolvedValueOnce({ data: ["thread"] })
      .mockResolvedValueOnce({ thread: { id: "thread", status: { type: "active" } } });
    await expect(desktop.prepare(true)).rejects.toThrow("未切号");
    expect(rpc.close).toHaveBeenCalledTimes(2);
  });
  it.each(["multiple","unknown","starting"] as const)("never closes an ambiguous instance (%s)", async kind => {
    const { desktop, inspect } = fixture([snapshot(kind)]);
    await expect(desktop.prepare()).rejects.toThrow();
    expect(inspect.mock.calls).toEqual([[]]);
  });
  it.each(["active","unknown","systemError"])("never closes non-idle shared tasks (%s)", async status => {
    const { desktop, inspect } = fixture([old], status);
    await expect(desktop.prepare()).rejects.toThrow("空闲");
    expect(inspect.mock.calls).toEqual([[]]);
  });
  it("honors manual priority without sending a turn interrupt or waiting for idle", async () => {
    const { desktop, connect, rpc } = fixture([old, snapshot("pending"), snapshot("closed"), snapshot("absent")], "active");
    expect(await desktop.prepare(true, true)).toBe("old");
    expect(connect.mock.calls).toEqual([[123], [123]]);
    expect(rpc.request).not.toHaveBeenCalled();
    expect(rpc.close).toHaveBeenCalledTimes(2);
  });
  it("keeps independent tray consent mandatory even in priority mode", async () => {
    const { desktop, inspect } = fixture([old, snapshot("pending")], "active");
    await expect(desktop.prepare(false, true)).rejects.toThrow("未切号");
    expect(inspect.mock.calls).toEqual([[], ["old"]]);
  });
  it("rejects a lost endpoint before touching the old desktop even in priority mode", async () => {
    const { desktop, inspect, connect } = fixture([old], "active");
    connect.mockRejectedValueOnce(new Error("endpoint changed"));
    await expect(desktop.prepare(true, true)).rejects.toThrow("未切号");
    expect(inspect.mock.calls).toEqual([[]]);
  });
  it.each(["changed", "pending"] as const)("priority respects changed identity or a visible dialog (%s)", async kind => {
    const { desktop } = fixture([old, snapshot("pending"), snapshot(kind)], "active");
    await expect(desktop.prepare(true, true)).rejects.toThrow("未切号");
  });
  it("confirms native Cockpit sharing without closing a Cockpit-owned desktop", async () => {
    const app = snapshot("cockpit", "native");
    const { desktop, inspect, rpc } = fixture([app, app, app]);
    expect(await desktop.prepare(true, true)).toBe("native");
    expect(inspect.mock.calls).toEqual([[]]);
    expect(await desktop.confirm("prior", "target@example.test")).toBe("shared");
    expect(rpc.request).toHaveBeenCalledWith("account/read", { refreshToken: false });
    expect(inspect.mock.calls).toEqual([[], [], []]);
  });
  it("rejects a replaced Cockpit worker even if the window did not change", async () => {
    const app = snapshot("cockpit", "native");
    const { desktop } = fixture([app, { ...app, server: 321 }, snapshot("unknown")]);
    expect(await desktop.confirm("prior", "target@example.test")).toBe("unconfirmed");
  });
  it("leaves an ordinary desktop for Cockpit", async () => {
    const { desktop, inspect } = fixture([snapshot("normal","ordinary")]);
    expect(await desktop.prepare()).toBe("ordinary");
    expect(inspect.mock.calls).toEqual([[]]);
  });
  it("stops on a fresh process racing the old exit", async () => {
    const { desktop } = fixture([old, snapshot("closed"), snapshot("normal","other")]);
    await expect(desktop.prepare()).rejects.toThrow("未切号");
  });
  it("never credits the previous window or a replaced connection", async () => {
    const { desktop } = fixture([old, snapshot("shared","new"), snapshot("normal","other")]);
    expect(await desktop.confirm("old","target@example.test")).toBe("unconfirmed");
    expect(await desktop.confirm("old","target@example.test")).toBe("unconfirmed");
  });
  it("verifies the new app-server identity and account", async () => {
    const next = snapshot("shared","new");
    const { desktop, rpc } = fixture([next, next]);
    expect(await desktop.confirm("old","target@example.test")).toBe("shared");
    expect(rpc.request).toHaveBeenCalledWith("account/read", { refreshToken: false });
    expect(rpc.close).toHaveBeenCalledOnce();
  });
  it("waits for a slow replacement without closing a window or repeating a switch", async () => {
    const next = snapshot("shared", "next");
    const { desktop, inspect, rpc } = fixture([snapshot("absent"), snapshot("starting"), next, next]);
    expect(await desktop.confirm("old", "target@example.test")).toBe("shared");
    expect(inspect.mock.calls).toEqual([[], [], [], []]);
    expect(rpc.request).toHaveBeenCalledOnce();
  });
  it("rejects the wrong account even when the desktop is open", async () => {
    const { desktop } = fixture([snapshot("shared","new"), snapshot("unknown")]);
    expect(await desktop.confirm("old","other@example.test")).toBe("unconfirmed");
  });
});
