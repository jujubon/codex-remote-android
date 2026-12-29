import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { readWorker } from "../src/shared-registry.js";
import { ExpiredWorker } from "../src/shared-windows.js";

describe("worker discovery", () => {
  const row = { file: fileURLToPath(import.meta.url), pid: 123, instance: "fixture" };
  const ok = { ...row, workerBirth: "start", port: 1, token: "fixture" };
  it("excludes a verified stale record even when the PID has been reused", async () => {
    expect(await readWorker(row, async () => { throw new ExpiredWorker(); })).toBeUndefined();
  });
  it("recovers from one transient read but blocks a duplicate service when evidence is missing", async () => {
    const read = vi.fn(async () => ok).mockRejectedValueOnce(new Error("busy"));
    expect(await readWorker(row, read)).toEqual(ok);
    expect(read).toHaveBeenCalledTimes(2);
    await expect(readWorker(row, async () => ({ ...ok, pid: 124 }))).rejects.toThrow("not confirmed");
    await expect(readWorker(row, async () => { throw new Error("busy"); })).rejects.toThrow("not confirmed");
  });
});
