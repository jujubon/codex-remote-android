import { afterEach, describe, expect, it, vi } from "vitest";
import { MobileDispatch } from "../src/mobile-dispatch.js";

describe("mobile login confirmation", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("waits for reload, survives an unavailable or wrong account and releases only once", async () => {
    vi.useFakeTimers();
    const drain = vi.fn();
    const gate = new MobileDispatch(drain, () => false);
    const verify = vi.fn(async () => true).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(false);
    gate.replace({ deferred: true, verify });
    await vi.advanceTimersByTimeAsync(15000);
    expect(verify).not.toHaveBeenCalled();
    gate.reloaded();
    await vi.advanceTimersByTimeAsync(5000);
    expect(gate.blocked).toBe(true);
    expect(gate.requireReady.bind(gate)).toThrow();
    await vi.advanceTimersByTimeAsync(10000);
    expect(gate.blocked).toBe(false);
    expect(drain).toHaveBeenCalledOnce();
  });

  it("discards a slow confirmation after a newer manual switch", async () => {
    const drain = vi.fn();
    const gate = new MobileDispatch(drain, () => false);
    let finish!: (result: boolean) => void;
    gate.replace({ deferred: false, verify: () => new Promise(resolve => { finish = resolve; }) });
    gate.replace({ deferred: true });
    finish(true);
    await new Promise(resolve => setImmediate(resolve));
    expect(drain).not.toHaveBeenCalled();
    expect(gate.blocked).toBe(true);
    gate.reloaded();
    expect(drain).toHaveBeenCalledOnce();
  });
});
