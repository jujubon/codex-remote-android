import { describe, expect, it, vi } from "vitest";
import { Experiments, parseExperimentRequest } from "../src/experiments.js";
import { experimentRoots, sourcesFrom, type Sources } from "../src/experiment-sources.js";
import { canAccessHttp } from "../src/device-permissions.js";
import { startsDeviceWork } from "../src/host-update-work.js";

const id = "1".repeat(32), target = "2".repeat(64);
const valid = { id, target, source: "local", op: "pause", confirmed: true };
const row = { id, target, kind: "cooperative", label: "Test\nRun", project: "Fixture", current: 2, total: 4,
  state: "running", actions: ["pause", "hold", "end", "resume", "program"], pid: 32, path: "private-file", token: "private-key" };
const response = { ok: true, rows: [row] };
const config = sourcesFrom({ version: 1, remote: { alias: "lab", config: "D:\\fixed\\ssh" },
  fleet: { folder: "D:\\scheduler", digest: "a".repeat(64) } });
function mock(settings: Sources = config) {
  const request = vi.fn(async (): Promise<unknown> => response);
  const manager = new Experiments({ configured: true, readConfig: async () => settings, request });
  return { manager, request };
}

describe("owner experiment controls", () => {
  it("limits access to the owner even for a fully paired device and guards replacement", () => {
    const path = "/api/device/experiments";
    expect(canAccessHttp({ kind: "owner" }, "POST", path)).toBe(true);
    expect(canAccessHttp({ kind: "device", id: "x", label: "test", permissions: ["chat", "control", "files", "approvals"] }, "POST", path)).toBe(false);
    expect(startsDeviceWork("POST", path)).toBe(true);
  });
  it("rejects free-form commands, process selection, scheduler changes and missing confirmation", () => {
    for (const delta of [{ command: "test" }, { pid: 12 }, { path: "script" }, { confirmed: false },
      { source: "fleet" }, { id: "../outside" }, { op: "end" }, { op: "start" }, { op: "pauseAll" }, { op: "list" }])
      expect(parseExperimentRequest({ ...valid, ...delta })).toBeUndefined();
    expect(parseExperimentRequest({ ...valid, op: "end", endConfirmation: "结束" })).toMatchObject({ op: "end" });
    expect(() => sourcesFrom({ version: 1, remote: { config: "C:\\test", alias: "-oAlternate" } })).toThrow();
    expect(() => sourcesFrom({ version: 1, remote: { config: "C:\\test", alias: "name arg" } })).toThrow();
  });
  it("hides private process details and only offers applicable controls", async () => {
    const { manager } = mock();
    const list = { op: "list", source: "local" };
    const data = await manager.handle(list);
    expect(data).toMatchObject({ available: true, rows: [{ actions: ["pause", "hold", "end"], title: "Test Run", detail: "2 / 4 步" }] });
    expect(JSON.stringify(data)).not.toContain("private");
    expect(JSON.stringify(data)).not.toContain('"pid"');
  });
  it("separates elapsed and CPU time and omits unavailable values", async () => {
    const { manager, request } = mock();
    request.mockResolvedValueOnce({ ...response, rows: [{ ...row, elapsed: 3600, cpu: 75, resident: 120, checkpointAt: 123 }] });
    expect(await manager.handle({ source: "local", op: "list" })).toMatchObject({ rows: [
      { checkpointAt: 123, resources: "已历时 1 时 0 分  ·  累计 CPU 1 分 15 秒  ·  驻留内存 120 MiB" }] });
    expect(JSON.stringify(await manager.handle({ source: "local", op: "list" }))).not.toContain("MiB");
  });
  it("disables controls if any part of an inventory cannot be verified", async () => {
    const { manager, request } = mock();
    request.mockResolvedValueOnce({ ...response, rows: [row, row] });
    expect(await manager.handle({ source: "local", op: "list" })).toMatchObject({ incomplete: true, rows: [{ actions: [] }] });
    request.mockResolvedValueOnce({ ...response, rows: [{ ...row, pending: "pause" }] });
    expect(await manager.handle({ source: "local", op: "list" })).toMatchObject({ rows: [{ actions: [], badge: "待回执" }] });
  });
  it("does not turn old OS observations into controllable sessions", async () => {
    const { manager, request } = mock({ ...config, observed: [{ source: "local", id, label: "x", project: "test", members: [] }] });
    request.mockResolvedValueOnce({ ...response, rows: [{ ...row, kind: "observed", state: "externalPaused", present: 3 }] });
    expect(await manager.handle({ source: "local", op: "list" })).toMatchObject({ rows: [{ actions: [], badge: "外部暂停" }] });
    expect((await manager.handle(valid)).ok).toBe(false);
    expect(request).toHaveBeenCalledOnce();
  });
  it("reads the original scheduler once and does not expose a job, source folder or private report", async () => {
    const { manager, request } = mock();
    request.mockResolvedValueOnce({ slots: [{ project: "paper", registry: "main", job: "private-job", phase: "closed", plan: "private" }] });
    const list = { op: "list", source: "fleet" };
    const [a,b] = await Promise.all([manager.handle(list), manager.handle(list)]);
    expect(a).toEqual(b);
    expect(a).toMatchObject({ rows: [{ badge: "已收口", actions: [], active: false }] });
    expect(JSON.stringify(a)).not.toContain("private");
    expect(request).toHaveBeenCalledOnce();
  });
  it("does not report a timeout as an accepted or completed operation", async () => {
    const { manager, request } = mock();
    request.mockRejectedValue(new Error("private-timeout"));
    expect(await manager.handle({ op: "list", source: "remote" })).toMatchObject({ available: false, incomplete: true });
    const result = await manager.handle({ ...valid, source: "remote" });
    expect(result.ok).toBe(false);
    expect(result.message).not.toContain("private");
    expect(request).toHaveBeenCalledTimes(2);
  });
  it("coalesces concurrent submissions and keeps the acknowledgement distinct from end state", async () => {
    const { manager, request } = mock();
    request.mockResolvedValueOnce({ ok: true, receipt: "a".repeat(32) });
    const [a,b] = await Promise.all([manager.handle(valid), manager.handle(valid)]);
    expect(a.ok).toBe(true);
    expect(a.message).toContain("等待安全点");
    expect(b.ok).toBe(false);
    expect(request).toHaveBeenCalledOnce();
  });
});

describe("read-only experiment discovery", () => {
  it("accepts only local project roots and no caller-supplied search locations", () => {
    const roots = experimentRoots({ "local-projects": {
      a: { name: "Example", rootPaths: ["D:\\work", "\\\\host\\share", "/tmp"] },
    }, "other": "private" });
    expect(roots).toEqual([{ name: "Example", path: "D:\\work" }]);
    expect(parseExperimentRequest({ source: "local", op: "list", roots })).toBeUndefined();
    expect(parseExperimentRequest({ source: "remote", op: "list", discover: true })).toBeUndefined();
  });
  it("only forwards verified measurement fields and never actions or process data", async () => {
    const { manager, request } = mock();
    const data = { ...row, kind: "detected", state: "externalPaused", present: 3,
      target, argv: ["private"], cwd: "private", receipt: id, counter: {
        value: 42, total: 90, unit: "step", at: 1798200000, verified: 0, phase: "collect", source: "private",
      } };
    request.mockResolvedValueOnce({ ...response, discovery: "ok", rows: [data] });
    const view = await manager.handle({ op: "list", source: "remote" });
    expect(view).toMatchObject({ discovery: "ok", rows: [{ kind: "detected", current: 42, total: 90, progressUnit: "步",
      badge: "已暂停", at: 1798200000, progressNote: "采集 · 已核验 0 步", actions: [] }] });
    expect(JSON.stringify(view)).not.toMatch(/private|argv|pid|target|receipt|cwd/i);
  });
  it("does not fabricate progress from time, process counts or malformed data", async () => {
    const { manager, request } = mock();
    for (const counter of [undefined, { value: 20, total: 10, unit: "step", at: 120 },
      { value: 1, total: 10, unit: "unknown", at: 120 }, { total: 20, unit: "step", at: 120 }]) {
      request.mockResolvedValueOnce({ ...response, rows: [{ ...row, kind: "detected", state: "observed", counter }] });
      expect(await manager.handle({ op: "list", source: "local" })).toMatchObject({
        rows: [{ current: 0, total: 0, detail: "暂无进度记录", actions: [] }],
      });
    }
  });
  it("distinguishes separate launches without displaying operating system identifiers", async () => {
    const { manager, request } = mock();
    const sample = { ...row, kind: "detected", state: "observed" };
    request.mockResolvedValueOnce({ ...response, rows: [sample, { ...sample, id: "b".repeat(32) }] });
    expect(await manager.handle({ op: "list", source: "local" })).toMatchObject({
      rows: [{ title: "Test Run · 111111" }, { title: "Test Run · bbbbbb" }],
    });
  });
  it("marks discovery failure independently of existing registrations", async () => {
    const { manager, request } = mock();
    request.mockResolvedValueOnce({ ...response, discovery: "unavailable" });
    expect(await manager.handle({ op: "list", source: "local" })).toMatchObject({
      discovery: "unavailable", message: expect.stringContaining("暂时无法"), rows: [{ kind: "cooperative" }],
    });
  });
});
