import { describe, expect, it, vi } from "vitest";
import { confirmedIdle, releaseWhenIdle } from "../src/shared-launcher.js";

function monitor(last = "idle") {
  return { ready: true, close: vi.fn(), request: vi.fn(async (method: string, params: unknown) => {
    const p = params as { cursor?: string; threadId?: string };
    if (method === "thread/loaded/list") return p.cursor ? { data: ["second"] } : { data: ["first"], nextCursor: "next" };
    return { thread: { id: p.threadId, status: { type: p.threadId === "first" ? "idle" : last } } };
  }) };
}

describe("old shared service cleanup", () => {
  it("reconnects to the original endpoint and checks every page before releasing its child", async () => {
    const child = { exitCode: null, signalCode: null, kill: vi.fn(() => true) };
    const endpoint = { port: 12345, token: "synthetic" };
    const next = monitor();
    const connect = vi.fn(async () => next);
    await releaseWhenIdle(child, { ...monitor(), ready: false }, endpoint, connect);
    expect(connect).toHaveBeenCalledWith(endpoint);
    expect(next.request).toHaveBeenCalledWith("thread/read", { threadId: "second", includeTurns: false });
    expect(child.kill).toHaveBeenCalledOnce();
    expect(next.close).toHaveBeenCalledOnce();
  });

  it("keeps active, unknown, mismatched, or partially scanned workers", async () => {
    expect(await confirmedIdle(monitor("active"))).toBe(false);
    expect(await confirmedIdle(monitor("notLoaded"))).toBe(false);
    const bad = monitor();
    bad.request.mockResolvedValueOnce({ data: ["one"] }).mockResolvedValueOnce({ thread: { id: "another", status: { type: "idle" } } });
    expect(await confirmedIdle(bad)).toBe(false);
    bad.request.mockResolvedValue({ data: [], nextCursor: "loop" });
    expect(await confirmedIdle(bad)).toBe(false);
  });
});
