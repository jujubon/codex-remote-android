import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ClashControls, WindowsClash } from "../src/clash-controls.js";
import { canAccessHttp } from "../src/device-permissions.js";
import type { Actor } from "../src/paired-devices.js";

const owner: Actor = { kind: "owner" };
const phone: Actor = { kind: "device", id: "a".repeat(32), label: "Phone", permissions: ["control"] };
const observer: Actor = { ...phone, id: "b".repeat(32), permissions: [] };
let directory: string;
let file: string;
let enabled: boolean;
let backend: Pick<WindowsClash, "status" | "open" | "before" | "write" | "measure">;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "cmr-clash-"));
  file = join(directory, "pending.json");
  enabled = true;
  backend = {
    status: async () => ({ installed: true, ready: true, tun: enabled, groups: [] }),
    open: async () => {},
    before: async () => ({ type: "tun", enabled }),
    write: vi.fn(async (change, before, restoring) => {
      if (change.type === "tun" && before.type === "tun") enabled = restoring ? before.enabled : change.enabled;
    }),
    measure: async () => ({ delay: 42 }),
  };
  vi.useFakeTimers();
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(directory, { recursive: true, force: true });
});

it("persists the old state before applying, and confirms only for the initiating phone", async () => {
  const controller = new ClashControls(backend, file);
  const operation = await controller.begin({ type: "tun", enabled: false }, phone);
  expect(JSON.parse(await readFile(file, "utf8")).before.enabled).toBe(true);
  expect(controller.verificationState(phone)).toBe("waiting");
  expect(enabled).toBe(true);
  await expect(controller.begin({ type: "tun", enabled: false }, owner)).rejects.toThrow("上一次");
  await vi.advanceTimersByTimeAsync(300);
  expect(enabled).toBe(false);
  expect(controller.verificationState(phone)).toBe("ready");
  expect(await controller.confirm(operation.id, owner)).toBe("expired");
  expect(await controller.confirm(operation.id, phone, () => false)).toBe("expired");
  expect(await controller.confirm(operation.id, phone)).toBe("confirmed");
  await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
  await vi.advanceTimersByTimeAsync(40_000);
  expect(enabled).toBe(false);
});

it("restores the old TUN state when the phone never reconnects", async () => {
  const controller = new ClashControls(backend, file);
  await controller.begin({ type: "tun", enabled: false }, owner);
  await vi.advanceTimersByTimeAsync(300);
  expect(enabled).toBe(false);
  await vi.advanceTimersByTimeAsync(39_700);
  await controller.confirm(null, owner); // Wait for the queued rollback to clear the journal.
  expect(enabled).toBe(true);
  expect((await controller.status()).notice).toContain("验证超时");
  await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
});

it("recovers interrupted switches and retries a failed restoration", async () => {
  const controller = new ClashControls(backend, file);
  enabled = false;
  await writeFile(file, JSON.stringify({ id: "interrupted", actor: "owner", until: Date.now() + 1000,
    before: { type: "tun", enabled: true }, change: { type: "tun", enabled: false } }));
  vi.mocked(backend.write).mockRejectedValueOnce(new Error("core is starting"));
  await controller.recover();
  await vi.advanceTimersByTimeAsync(1);
  expect((await controller.status()).pending?.phase).toBe("restoring");
  expect(enabled).toBe(false);
  await vi.advanceTimersByTimeAsync(5000);
  await controller.confirm(null, owner);
  expect(enabled).toBe(true);
  expect((await controller.status()).pending).toBeUndefined();
});

it("verifies the new subscription and rolls back an unconfirmed change", async () => {
  let active = "first";
  backend.before = async () => ({ type: "profile", profile: active });
  backend.write = async (change, before, restoring) => {
    if (change.type === "profile" && before.type === "profile") active = restoring ? before.profile : change.profile;
  };
  const controller = new ClashControls(backend, file);
  await expect(controller.begin({ type: "profile", profile: "https://example.invalid" }, phone)).rejects.toThrow("无效");
  await controller.begin({ type: "profile", profile: "second" }, phone);
  await vi.advanceTimersByTimeAsync(300);
  expect(active).toBe("second");
  await vi.advanceTimersByTimeAsync(39_700);
  await controller.confirm(null, phone);
  expect(active).toBe("first");
  const operation = await controller.begin({ type: "profile", profile: "second" }, phone);
  await vi.advanceTimersByTimeAsync(300);
  expect(await controller.confirm(operation.id, phone)).toBe("confirmed");
  expect(active).toBe("second");
});

it("uses the desktop switches and checks the OS, core and local subscription after applying", async () => {
  vi.useRealTimers();
  let system = false;
  let active = "first";
  const device = {
    clashInstalled: async () => true, openClash: async () => {},
    clashProxy: async () => ({ enabled: system, server: "127.0.0.1:7890", perUser: true, pac: false }),
    clashProfiles: async () => ["first", "second"].map(id => ({ id, name: id, active: active === id })),
    clashTray: vi.fn(async (kind: string, value: string | boolean, expected?: string) => {
      if (kind === "tun") enabled = Boolean(value);
      if (kind === "system") system = Boolean(value);
      if (kind === "profile" && active === expected) active = String(value);
      return true;
    }),
  };
  const windows = new WindowsClash(device);
  Object.assign(windows, {
    findCore: async () => ({ pipe: "fixture", config: { "mixed-port": 7890, tun: { enable: enabled } } }),
    systemTarget: async () => ({ endpoint: "127.0.0.1:7890" }),
  });
  await expect(windows.before({ type: "profile", profile: "unknown" })).rejects.toThrow("订阅");
  for (const change of [{ type: "system", enabled: true }, { type: "tun", enabled: false }, { type: "profile", profile: "second" }] as const) {
    await windows.write(change, await windows.before(change));
    expect(await windows.before(change)).toMatchObject(change);
  }
  expect(device.clashTray).toHaveBeenCalledTimes(3);
});

it("requires the computer-control permission", () => {
  expect(canAccessHttp(phone, "GET", "/api/device/clash/status")).toBe(true);
  expect(canAccessHttp(phone, "POST", "/api/device/clash/change")).toBe(true);
  expect(canAccessHttp(observer, "GET", "/api/device/clash/status")).toBe(false);
  expect(canAccessHttp(observer, "POST", "/api/device/clash/change")).toBe(false);
});
