import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CompanionUpdates } from "../src/companion-updates.js";
import { canAccessHttp } from "../src/device-permissions.js";
import { HostUpdateWork, startsDeviceWork } from "../src/host-update-work.js";

vi.mock("../src/config.js", () => ({ HOST_VERSION: "2.22.3" }));

const script = new URL("../../../windows/Update-Companion.ps1", import.meta.url);
const version = "99.0.0";

describe("Windows companion update cancellation", () => {
  let home: string, marker: string, updater: string;
  let updates: CompanionUpdates;
  const resume = vi.fn();
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "rovedock-update-"));
    const root = join(home, "CodexMobileRemote", "DesktopLifecycle");
    await mkdir(root, { recursive: true });
    marker = join(root, "update.json");
    updater = join(home, "Update-Companion.ps1");
    await writeFile(updater, await readFile(script));
    await writeFile(join(root, "settings.json"), JSON.stringify({
      enabled: true, companion: join(home, "Start-CodexMobile.ps1"),
    }));
    resume.mockClear();
    const work = new HostUpdateWork(() => true, resume);
    updates = new CompanionUpdates(() => work.begin(), () => work.end(), marker);
  });
  afterEach(async () => {
    updates.close();
    await rm(home, { recursive: true, force: true });
  });

  it("limits rollback to the verified pair, requires explicit confirmation and will not adopt a duplicate", async () => {
    expect(updates.rollbackTarget).toBe("2.22.2");
    await expect(updates.start("2.22.2", true)).rejects.toMatchObject({ httpStatus: 409 });
    await expect(updates.rollback("2.22.3", "2.22.2", "yes")).rejects.toMatchObject({ httpStatus: 409 });
    await expect(updates.rollback("2.18.1", "2.22.2", true)).rejects.toMatchObject({ httpStatus: 409 });
    await expect(updates.rollback("2.22.3", "2.14.1", true)).rejects.toMatchObject({ httpStatus: 409 });
    expect(await updates.status()).toBeUndefined();
    const receipt = await updates.rollback("2.22.3", "2.22.2", true);
    expect(receipt).toMatchObject({ version: "2.22.2", rollbackFrom: "2.22.3", stage: "pending" });
    expect(receipt.attemptId).toMatch(/^[a-f0-9]{32}$/);
    await expect(updates.rollback("2.22.3", "2.22.2", true)).rejects.toMatchObject({ httpStatus: 409 });
    await expect(updates.start(version, true)).rejects.toMatchObject({ httpStatus: 409 });
    expect(await updates.cancel(receipt.attemptId)).toEqual({ version: "2.22.2", stage: "cancelled" });
    expect(resume).toHaveBeenCalledOnce();
  });

  it("refuses to rollback during active work or with an old updater", async () => {
    const pause = vi.fn(() => true);
    const unknown = new CompanionUpdates(pause, resume, marker, async () => { throw new Error("offline"); });
    await expect(unknown.rollback("2.22.3", "2.22.2", true)).rejects.toThrow("状态未核实");
    expect(pause).not.toHaveBeenCalled();
    const occupied = new CompanionUpdates(() => false, resume, marker);
    await expect(occupied.rollback("2.22.3", "2.22.2", true)).rejects.toThrow("任务正在运行");
    await writeFile(updater, "# RoveDock update gate v1");
    await expect(updates.rollback("2.22.3", "2.22.2", true)).rejects.toThrow("不支持安全回退");
    expect(await updates.status()).toBeUndefined();
    expect(resume).not.toHaveBeenCalled();
  });

  it("does not grant diagnostic refresh or rollback to secondary devices", () => {
    for (const path of ["/api/device/update/rollback", "/api/device/compatibility"]) {
      expect(canAccessHttp({ kind: "owner" }, "POST", path)).toBe(true);
      expect(canAccessHttp({ kind: "device", id: "d", label: "test", permissions: ["chat","approvals","files","control"] }, "POST", path)).toBe(false);
    }
    expect(startsDeviceWork("POST", "/api/device/update/rollback")).toBe(false);
    expect(startsDeviceWork("POST", "/api/device/compatibility")).toBe(true);
  });

  it("releases the busy guard once and rejects an old cancellation after an immediate same-version retry", async () => {
    const pending = await updates.start(version, true);
    expect(pending.attemptId).toMatch(/^[0-9a-f]{32}$/);
    expect(await updates.status(false)).toEqual({ stage: "pending", version });
    expect(await updates.start(version, true)).toEqual(pending);
    await expect(updates.start(version)).rejects.toMatchObject({ httpStatus: 409 });
    expect(await updates.cancel(pending.attemptId)).toEqual({ version, stage: "cancelled" });
    expect(resume).toHaveBeenCalledOnce();
    const retry = await updates.start(version, true);
    expect(retry.attemptId).not.toBe(pending.attemptId);
    await expect(updates.cancel(pending.attemptId)).rejects.toMatchObject({ httpStatus: 409 });
    expect(await updates.status()).toEqual(retry);
    await updates.cancel(retry.attemptId);
    expect(resume).toHaveBeenCalledTimes(2);
  });

  it("keeps local installers, old scripts and already claimed attempts non-cancellable", async () => {
    const update = new CompanionUpdates(() => true, resume, marker);
    expect(await update.start(version)).toEqual({ version, stage: "pending" });
    await expect(update.cancel("../update.json")).rejects.toMatchObject({ httpStatus: 400 });
    update.close();
    await writeFile(marker, JSON.stringify({ version, stage: "failed" }));
    await writeFile(updater, "# legacy");
    expect(await updates.start(version, true)).toEqual({ version, stage: "pending" });
    await expect(updates.cancel("a".repeat(32))).rejects.toMatchObject({ httpStatus: 409 });
    expect(await updates.status()).toEqual({ version, stage: "pending" });
  });

  it("repairs the cancelled marker on restart after a successful gate claim", async () => {
    const attempt = await updates.start(version, true);
    updates.close();
    const gate = marker + "." + attempt.attemptId;
    await rename(gate, gate + ".cancelled");
    const pause = vi.fn(() => true);
    const restarted = new CompanionUpdates(pause, resume, marker);
    await restarted.restoreGuard();
    expect(pause).not.toHaveBeenCalled();
    expect(JSON.parse(await readFile(marker, "utf8"))).toEqual({ version, stage: "cancelled" });
  });

  it("does not lose the busy guard when the install claim wins but switching is not yet published", async () => {
    const attempt = await updates.start(version, true);
    const gate = marker + "." + attempt.attemptId;
    await rename(gate, gate + ".install");
    expect(await updates.status()).toEqual({ stage: "switching", version });
    await expect(updates.cancel(attempt.attemptId)).rejects.toMatchObject({ httpStatus: 409 });
    expect(resume).not.toHaveBeenCalled();
  });

  it("preserves download progress across a restart and never exposes the gate to delegated devices", async () => {
    const attempt = await updates.start(version, true);
    updates.close();
    const progress = { version, stage: "downloading", downloadedBytes: 50, totalBytes: 100 };
    await writeFile(marker, "\uFEFF" + JSON.stringify({ ...progress, attemptId: attempt.attemptId, previousCompanion: "private" }));
    const pause = vi.fn(() => true);
    updates = new CompanionUpdates(pause, resume, marker);
    await updates.restoreGuard();
    expect(pause).toHaveBeenCalledOnce();
    expect(await updates.status(false)).toEqual(progress);
    expect(await updates.status()).toEqual({ ...progress, attemptId: attempt.attemptId });
    await updates.cancel(attempt.attemptId);
    expect(resume).toHaveBeenCalledOnce();
  });

  it("requires the owner and leaves cancellation available while busy", () => {
    const path = "/api/device/update/cancel";
    expect(startsDeviceWork("POST", path)).toBe(false);
    expect(canAccessHttp({ kind: "owner" }, "POST", path)).toBe(true);
    expect(canAccessHttp({ kind: "device", id: "test", label: "Test", permissions: ["control"] }, "POST", path)).toBe(false);
  });

  // Exercise the packaged updater's real gate, marker, failure and finally
  // paths. Replace networking and extraction, and use an isolated mutex.
  async function worker(race: "cancel" | "install" | "corrupt") {
    const source = await readFile(script, "utf8");
    const start = source.indexOf("function Read-Health");
    const end = source.indexOf("$mutex = [Threading.Mutex]");
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const mocks = `
function Wait-TestSignal([string]$Name) {
    [IO.File]::WriteAllText((Join-Path $PSScriptRoot $Name), 'ready')
    $deadline = [datetime]::UtcNow.AddSeconds(8)
    while (![IO.File]::Exists((Join-Path $PSScriptRoot "$Name.go"))) {
        if ([datetime]::UtcNow -gt $deadline) { throw 'Test coordination timed out' }
        Start-Sleep -Milliseconds 15
    }
}
function Invoke-RestMethod {
    return @{tag_name='v99.0.0';assets=@(@{name='Codex-Remote-Windows-99.0.0.zip';state='uploaded';size=1;
        digest='sha256:4bf5122f344554c53bde2ebb8cd2b7e3d1600ad631c385a5d7cce23c7785459a'})}
}
function Save-ReleaseDownload($Uri, $ExpectedBytes, $Update) {
    [IO.File]::WriteAllBytes($archive,[byte[]]@(${race === "corrupt" ? 2 : 1}))
    $Update.downloadedBytes = 1
    $Update.totalBytes = 1
    Save-Progress $Update
    if ('${race}' -eq 'cancel') { Wait-TestSignal 'late'; Save-Progress $Update }
}
function Expand-CompanionArchive { Wait-TestSignal 'install'; throw 'Simulated extraction failure' }
function Read-Health { throw 'Unexpected activation' }
`;
    const testScript = (source.slice(0, start) + mocks + source.slice(end))
      .replace("CodexRemoteCompanionUpdate", randomUUID())
      .replace("try { Save-Json $updatePath $Update }", race === "cancel"
        ? "try { if ($Update.downloadedBytes -eq 1) { Wait-TestSignal 'locked' }; Save-Json $updatePath $Update }"
        : "try { Save-Json $updatePath $Update }");
    await writeFile(updater, testScript);
    return promisify(execFile)("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", updater,
    ], { timeout: 15000, windowsHide: true, env: { ...process.env, LOCALAPPDATA: home, PSModulePath: undefined } });
  }

  async function ready(name: string) {
    await vi.waitFor(() => access(join(home, name)), { timeout: 5500, interval: 20 });
  }
  const release = (name: string) => writeFile(join(home, name + ".go"), "go");

  it.skipIf(process.platform !== "win32")("cancels during a progress write and prevents stale PowerShell progress or failure after retry", async () => {
    const attempt = await updates.start(version, true);
    const job = worker("cancel");
    try {
      await ready("locked");
      const cancelled = updates.cancel(attempt.attemptId);
      await sleep(100);
      expect(resume).not.toHaveBeenCalled();
      await release("locked");
      expect(await cancelled).toEqual({ version, stage: "cancelled" });
      await ready("late");
      const next = await updates.start(version, true);
      await release("late");
      await job;
      expect(await updates.status()).toEqual(next);
      await updates.cancel(next.attemptId);
    } finally {
      await release("locked"); await release("late"); await job;
    }
  }, 20000);

  it.skipIf(process.platform !== "win32")("checks the locally pinned prior asset instead of accepting the mocked latest version", async () => {
    await mkdir(join(home, "apps/server/dist"), { recursive: true });
    await writeFile(join(home, "apps/server/dist/config.js"), 'export const HOST_VERSION = "2.22.3";');
    await updates.rollback("2.22.3", "2.22.2", true);
    await worker("corrupt");
    await expect(access(join(home, "install"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await updates.status()).toEqual({ version: "2.22.2", stage: "failed", failure: "integrity" });
  }, 20000);

  it.skipIf(process.platform !== "win32")("rejects a same-size corrupted archive before claiming installation", async () => {
    await updates.start(version, true);
    await worker("corrupt");
    await expect(access(join(home, "install"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await updates.status()).toEqual({ version, stage: "failed", failure: "integrity" });
  }, 20000);

  it.skipIf(process.platform !== "win32")("rejects cancellation once the PowerShell worker has entered extraction", async () => {
    const attempt = await updates.start(version, true);
    const job = worker("install");
    try {
      await ready("install");
      expect(await updates.status()).toEqual({ version, stage: "switching" });
      await expect(updates.cancel(attempt.attemptId)).rejects.toMatchObject({ httpStatus: 409 });
      expect(resume).not.toHaveBeenCalled();
    } finally {
      await release("install"); await job;
    }
    expect(await updates.status()).toEqual({ version, stage: "failed", failure: "extract" });
  }, 20000);
});
