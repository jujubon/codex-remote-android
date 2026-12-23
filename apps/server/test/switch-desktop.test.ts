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
    request: vi.fn(async (method: string) => {
      if (method === "thread/loaded/list") return { data: ["thread"] };
      if (method === "thread/read") return { thread: { id: "thread", status: { type: status } } };
      if (method === "account/read") return { account: { email } };
      throw new Error("unexpected action");
    }),
    close: vi.fn(),
  };
  const connect = vi.fn(async () => rpc);
  return { desktop: new WindowsSwitchDesktop("", inspect, connect), inspect, rpc, connect };
}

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
  it("rejects the wrong account even when the desktop is open", async () => {
    const { desktop } = fixture([snapshot("shared","new"), snapshot("unknown")]);
    expect(await desktop.confirm("old","other@example.test")).toBe("unconfirmed");
  });
});
