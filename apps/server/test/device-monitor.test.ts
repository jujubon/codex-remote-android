import { beforeEach, describe, expect, it, vi } from "vitest";
import { DeviceMonitor, collectResources, cpuLoad, parseGpuSample, parseWindowsSample, type ResourceSnapshot } from "../src/device-monitor.js";
import { canAccessHttp } from "../src/device-permissions.js";

const mocks = vi.hoisted(() => ({ run: vi.fn(), readCpu: vi.fn(), access: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile: mocks.run }));
vi.mock("node:os", async original => ({ ...await original<typeof import("node:os")>(),
  cpus: mocks.readCpu, totalmem: () => 1024, freemem: () => 256 }));
vi.mock("node:fs/promises", async original => ({ ...await original<typeof import("node:fs/promises")>(), access: mocks.access }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockResolvedValue(undefined);
  mocks.readCpu.mockReset().mockReturnValueOnce([{ times: { idle: 0, user: 10, sys: 0, nice: 0, irq: 0 } }])
    .mockReturnValue([{ times: { idle: 60, user: 50, sys: 0, nice: 0, irq: 0 } }]);
});

describe("read-only local device metrics", () => {
  it("uses the owner route only, even when a secondary device has every permission", () => {
    const path = "/api/device/monitor";
    expect(canAccessHttp({ kind: "owner" }, "GET", path)).toBe(true);
    const secondary = { kind: "device" as const, id: "fixture", label: "test",
      permissions: ["control", "chat", "approvals", "files"] as ("control" | "chat" | "approvals" | "files")[] };
    expect(canAccessHttp(secondary, "GET", path)).toBe(false);
    expect(canAccessHttp(secondary, "POST", path)).toBe(false);
  });

  it("returns only bounded whitelisted fields even on unexpected helper output", () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({
      kind: i === 0 ? "private" : "python", memoryBytes: 1024, state: i === 9 ? "private" : "running",
      elapsedSeconds: i, commandLine: "private", pid: 42, path: "private", account: "private", logs: "private",
    }));
    const result = parseWindowsSample(JSON.stringify({
      disks: [{ drive: "c:", totalBytes: 200, freeBytes: 100, name: "private" }, { drive: "private", totalBytes: 100, freeBytes: 1 }],
      network: { rxBytesPerSec: 32, txBytesPerSec: -1, ip: "private" },
      processCount: 10, processes: rows, unknown: "private",
    }));
    expect(result.disks).toEqual([{ drive: "C:", totalBytes: 200, freeBytes: 100 }]);
    expect(result.network).toEqual({ rxBytesPerSec: 32, txBytesPerSec: null });
    expect(result.processCount).toBe(10);
    expect(result.processes).toHaveLength(8);
    expect(result.processes?.[0]).toEqual({ kind: "python", elapsedSeconds: 9, state: "unknown", memoryBytes: 1024 });
    expect(JSON.stringify(result)).not.toMatch(/private|pid|logs|account|commandLine/);
    expect(parseWindowsSample("broken")).toEqual({ disks: null, network: null, processCount: null, processes: null });
  });

  it("handles partial GPU drivers and invalid CPU counters without inventing utilization", () => {
    expect(parseGpuSample("0, 11, 10, 20\r\n1, [N/A], N/A, [N/A]\r\n")).toEqual([
      { index: 0, usagePercent: 11, memory: { usedBytes: 10485760, totalBytes: 20971520 } },
      { index: 1, usagePercent: null, memory: null },
    ]);
    expect(parseGpuSample("driver unavailable")).toBeNull();
    expect(cpuLoad({ total: 20, idle: 10 }, { total: 20, idle: 10 })).toBeNull();
    expect(cpuLoad({ total: 20, idle: 10 }, { total: 40, idle: 9 })).toBeNull();
  });

  it("uses only fixed hidden bounded probes and returns a partial sample on driver timeout", async () => {
    mocks.run.mockImplementation((program: string, _args: string[], _options: unknown, complete: Function) => {
      if (program.endsWith("powershell.exe")) complete(null, JSON.stringify({ processes: [], processCount: 0 }));
      else complete(new Error("private driver timeout"));
    });
    const sample = await collectResources(undefined, true);
    expect(sample).toMatchObject({ cpuPercent: 40, memory: { usedBytes: 768, totalBytes: 1024 }, gpus: null, processes: [], processCount: 0 });
    expect(mocks.run).toHaveBeenCalledTimes(2);
    for (const [program, args, options] of mocks.run.mock.calls) {
      expect(program).toMatch(/(?:powershell|nvidia-smi)\.exe$/);
      expect(options).toMatchObject({ windowsHide: true, shell: false, timeout: 4000, maxBuffer: 32768 });
      expect(Object.keys(options.env).sort()).toEqual(["PATH", "ProgramFiles", "SystemRoot", "WINDIR"]);
      if (program.endsWith("powershell.exe")) {
        expect(args).toContain("Hidden");
        const script = Buffer.from(args.at(-1), "base64").toString("utf16le");
        expect(script).toContain("GetIPStatistics");
        expect(script).not.toMatch(/CommandLine|\.UserName|Stop-Process|Start-Process|Get-Content|\.Kill\(|IPAddress|\.MainModule|\.Path\b/i);
      }
    }
    expect(JSON.stringify(sample)).not.toContain("private");
  });

  it("coalesces overlapping reads and caches failures without disclosing command errors", async () => {
    let now = 1000;
    const sample: ResourceSnapshot = { sampledAt: now, cpuPercent: 50, memory: null, disks: null, network: null,
      gpus: null, processes: null, processCount: null };
    const probe = vi.fn().mockResolvedValueOnce(sample).mockRejectedValueOnce(new Error("private"));
    const monitor = new DeviceMonitor(probe, () => now);
    const first = monitor.read();
    expect(monitor.read()).toBe(first);
    expect(await first).toEqual(sample);
    now += 7999;
    expect(await monitor.read()).toEqual(sample);
    expect(probe).toHaveBeenCalledTimes(1);
    now++;
    expect(await monitor.read()).toEqual({ ...sample, cpuPercent: null, sampledAt: now });
    await monitor.read();
    expect(probe).toHaveBeenCalledTimes(2);
  });
});
