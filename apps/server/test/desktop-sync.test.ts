import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DesktopSync, historySnapshot, nativeSnapshot, type DesktopSnapshot } from "../src/desktop-sync.js";
import { DesktopIpcBridge } from "../src/desktop-ipc-bridge.js";
import { codexCompatibility } from "../src/codex-compatibility.js";

function sample(status: string, turn = "t", id = "a"): DesktopSnapshot {
  return { source: "native", thread: { id, status: { type: status === "inProgress" ? "active" : "idle" } },
    turns: [{ id: turn, status, items: [{ id: "msg", type: "agentMessage", text: status }] }] };
}

function harness() {
  const selected = new Set(["a"]);
  const eligible = vi.fn(() => true);
  const read = vi.fn(async (id: string): Promise<DesktopSnapshot | undefined> => sample("inProgress", "t", id));
  const history = vi.fn(async (): Promise<DesktopSnapshot | undefined> => undefined);
  const publish = vi.fn(async (_id: string, _data: DesktopSnapshot, _complete: boolean) => {});
  const mode = vi.fn();
  const sync = new DesktopSync({ home: ".", selected: () => selected, eligible, read, history, publish, mode });
  sync.start();
  return { sync, read, history, publish, selected, eligible, mode };
}

describe("read-only desktop synchronization", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("does not treat another app-server's incomplete rollout as a real interrupt", () => {
    const meta = { thread: { id: "a", status: { type: "notLoaded" } } };
    const turn = { id: "t", status: "interrupted", items: [], completedAt: null };
    const page = { data: [turn] };
    expect(historySnapshot("a", meta, page, "t")?.turns[0].status).toBe("inProgress");
    expect(historySnapshot("a", meta, page)?.turns[0].status).toBe("unknown");
    expect(historySnapshot("a", meta, page, "other")).toBeUndefined();
    expect(historySnapshot("b", meta, page)).toBeUndefined();
    expect(historySnapshot("a", meta, { data: [{ ...turn, completedAt: 100 }] }, "t")?.turns[0].status).toBe("interrupted");
    expect(nativeSnapshot("b", sample("completed"))).toBeUndefined();
    expect(nativeSnapshot("a", { thread: { id: "a" }, turns: [null] })).toBeUndefined();
  });

  it("seeds an open turn, suppresses repeated snapshots and reports its completion once after disconnect", async () => {
    const { sync, read, publish, selected } = harness();
    sync.opened("a", undefined, sample("inProgress"));
    await vi.advanceTimersByTimeAsync(3000);
    expect(read.mock.calls.length).toBeGreaterThan(1);
    expect(publish).not.toHaveBeenCalled();
    selected.clear();
    read.mockResolvedValue(sample("completed"));
    await vi.advanceTimersByTimeAsync(12_000);
    expect(publish.mock.calls.map(call => call[2])).toEqual([true]);
    expect(sync.activeIds()).toEqual([]);
    const count = read.mock.calls.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(read.mock.calls.length).toBe(count);
    sync.close();
  });

  it("retries the verified reader after a failure without restarting the turn", async () => {
    const { sync, read, history, publish, mode } = harness();
    read.mockRejectedValueOnce(new Error("Desktop restarting"));
    history.mockResolvedValue({ ...sample("inProgress"), source: "history" });
    await vi.advanceTimersByTimeAsync(2500);
    expect(publish.mock.calls.map(call => call[1].source)).toEqual(["history", "native"]);
    expect(mode).toHaveBeenLastCalledWith("native");
    expect(history).toHaveBeenCalledTimes(1);
    sync.close();
  });

  it("recovers a final reply when the desktop queue has already moved on", async () => {
    const { sync, read, history, publish } = harness();
    sync.opened("a", undefined, sample("inProgress", "old"));
    read.mockResolvedValue(sample("inProgress", "next"));
    const page = { data: [...sample("inProgress", "next").turns, ...sample("completed", "old").turns] };
    history.mockResolvedValue(historySnapshot("a", { thread: { id: "a" } }, page, "old"));
    await vi.advanceTimersByTimeAsync(3000);
    expect(publish.mock.calls.map(([, data, completed]) => [data.turns[0].id, completed]))
      .toEqual([["old", true], ["next", false]]);
    sync.close();
  });

  it("ignores the previous turn while waiting for delivery and tracks longer than the receipt timeout", async () => {
    const { sync, selected, read, publish } = harness();
    selected.clear();
    sync.submitted("a", "old", "t");
    read.mockResolvedValueOnce(sample("completed", "old"));
    await vi.advanceTimersByTimeAsync(500);
    expect(publish).not.toHaveBeenCalled();
    expect(sync.hasPending("a")).toBe(true);
    await vi.advanceTimersByTimeAsync(185_000);
    expect(sync.active("a")).toBe(true);
    read.mockResolvedValue(sample("completed"));
    await vi.advanceTimersByTimeAsync(7000);
    expect(publish.mock.calls.map(call => call[2])).toEqual([false, true]);
    sync.close();
  });

  it("partitions subscriptions and never commits a late read after ownership changes", async () => {
    const { sync, read, publish, selected, eligible } = harness();
    selected.add("b");
    let finish!: (data: DesktopSnapshot) => void;
    read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await vi.advanceTimersByTimeAsync(750);
    expect(read).toHaveBeenCalledTimes(2);
    expect(publish.mock.calls.map(call => call[0])).toEqual(["b"]);
    eligible.mockReturnValue(false);
    finish(sample("completed"));
    await vi.advanceTimersByTimeAsync(3000);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(sync.activeIds()).toEqual([]);
    sync.close();
  });

  it("keeps a known active boundary when IPC goes away, without announcing old history", async () => {
    const { sync, read, publish, selected } = harness();
    selected.add("b");
    sync.lostOwner("a", "t");
    read.mockImplementation(async id => sample("completed", "t", id));
    await vi.advanceTimersByTimeAsync(6000);
    expect(publish.mock.calls.map(call => [call[0], call[2]])).toEqual([["a", true], ["b", false]]);
    sync.close();
  });

  it("withdraws ownership on an unknown stream and can recover on a supported snapshot", () => {
    const ipc = new DesktopIpcBridge(true);
    const peer = ipc as unknown as { clientId: string; socket: { writable: boolean; write: () => void }; handleFrame(frame: unknown): void };
    peer.clientId = "local";
    peer.socket = { writable: true, write: vi.fn() };
    const frame = { type: "broadcast", sourceClientId: "host", params: { conversationId: "a", hostId: "local",
      following: true, change: { type: "snapshot", revision: 1, conversationState: { id: "a", turns: [] } } } };
    peer.handleFrame({ ...frame, method: "thread-stream-following-changed", version: 1 });
    const stream = (version: number) => peer.handleFrame({ ...frame, method: "thread-stream-state-changed", version });
    stream(13);
    expect(ipc.hasOwner("a")).toBe(true);
    stream(99);
    expect(ipc.ready).toBe(false);
    expect(ipc.hasOwner("a")).toBe(false);
    expect(codexCompatibility(true, ipc).desktopIpc).toBe("incompatible");
    stream(13);
    expect(ipc.ready && ipc.hasOwner("a")).toBe(true);
  });
});
