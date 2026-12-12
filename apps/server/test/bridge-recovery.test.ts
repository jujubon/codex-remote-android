import { describe, expect, it, vi } from "vitest";
import { AppServerBridge } from "../src/app-server-bridge.js";
import { storeInstallation } from "../src/store-codex.js";

describe("Codex recovery", () => {
  it("recognizes only the signed Store family path layout", () => {
    const path = "C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.2.3.4_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe";
    expect(storeInstallation(path)?.version).toBe("1.2.3.4");
    expect(storeInstallation(path.replace("2p2nqsd0c76g0", "other"))).toBeUndefined();
    expect(storeInstallation("codex")).toBeUndefined();
  });

  it("coalesces startup failures, backs off, and never retries after stop", async () => {
    vi.useFakeTimers();
    const resolveBinary = vi.fn(async () => { throw new Error("unavailable"); });
    const bridge = new AppServerBridge({ codexBin: "", resolveBinary });
    const offline = vi.fn();
    bridge.on("offline", offline);
    try {
      await Promise.allSettled([bridge.start(), bridge.start()]);
      await expect(bridge.request("thread/list")).rejects.toThrow();
      expect(resolveBinary).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2999);
      expect(resolveBinary).toHaveBeenCalledTimes(2);
      expect(offline).toHaveBeenCalledTimes(1);
      await bridge.stop();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(resolveBinary).toHaveBeenCalledTimes(2);
    } finally { await bridge.stop(); vi.useRealTimers(); }
  });

  it("recovers from a vanished binary and a rejected initialization without restarting the host", async () => {
    let attempts = 0;
    const bridge = new AppServerBridge({
      codexBin: process.execPath,
      resolveBinary: async () => ++attempts === 1 ? "missing-codex-fixture-0000" : process.execPath,
      restartDelayMs: 30,
      get codexArgs() {
        const reply = attempts === 2 ? { error: { code: -1, message: "busy" } } : { result: {} };
        return ["-e", "require('readline').createInterface({input:process.stdin}).on('line',line=>{const {id}=JSON.parse(line);if(id)console.log(JSON.stringify({id,..." + JSON.stringify(reply) + "}))})", "--"];
      },
    });
    const offline = vi.fn();
    bridge.on("offline", offline);
    try {
      await expect(bridge.start()).rejects.toThrow();
      await vi.waitFor(() => expect(bridge.ready).toBe(true), { timeout: 4000 });
      expect(attempts).toBe(3);
      expect(offline).toHaveBeenCalledTimes(1);
    } finally { await bridge.stop(); }
  });
});
