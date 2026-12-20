import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { publishEndpoint } from "../src/shared-windows.js";

describe.skipIf(process.platform !== "win32")("Cockpit post-switch launch", () => {
  let home: string, profile: string, file: string, launcher: string;
  const stock = {
    codex_launch_on_switch: true, codex_specified_app_path: "", codex_restart_specified_app_on_switch: false,
    codex_app_path: "ChatGPT.exe", codex_auto_switch_enabled: false, codex_auto_switch_while_running: true,
    nested: { text: "keep my preferences" },
  };
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "rovedock-switch-"));
    profile = join(home, "test cockpit");
    file = join(profile, "config.json");
    const folder = join(home, ".codex-mobile-remote", "CodexShortcut");
    launcher = join(folder, "CodexShortcut.exe");
    await mkdir(profile);
    await mkdir(folder, { recursive: true });
    await writeFile(launcher, "fixture");
    await writeFile(join(folder, "Original.lnk"), "fixture");
    await writeFile(file, JSON.stringify(stock, null, 2));
  });
  afterEach(async () => { await rm(home, { recursive: true, force: true }); });
  const setup = (restore = false) => promisify(execFile)("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
    fileURLToPath(new URL("../../../windows/Set-CockpitShared.ps1", import.meta.url)), ...(restore ? ["-Restore"] : []),
  ], { windowsHide: true, env: { ...process.env, USERPROFILE: home, COCKPIT_TOOLS_DATA_DIR: profile, PSModulePath: undefined } });
  it("backs up only launch settings and restores them without replacing later preferences", async () => {
    await setup();
    await setup();
    const edited = JSON.parse(await readFile(file, "utf8"));
    expect(edited).toEqual({ ...stock, codex_launch_on_switch: false,
      codex_restart_specified_app_on_switch: true, codex_specified_app_path: launcher });
    edited.nested.text = "later change";
    await writeFile(file, JSON.stringify(edited, null, 2));
    await setup(true);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ ...stock, nested: edited.nested });
  }, 20000);
  it("does not overwrite an existing specified app", async () => {
    const before = JSON.stringify({ ...stock, codex_specified_app_path: "another-app.exe" }, null, 2);
    await writeFile(file, before);
    await expect(setup()).rejects.toThrow();
    expect(await readFile(file, "utf8")).toBe(before);
  }, 10000);
  it("does not clear a new session when a previous launcher exits late", async () => {
    const endpoint = { port: 12345, token: randomBytes(32).toString("hex") };
    const state = join(home, "dummy.dpapi");
    await publishEndpoint(state, endpoint, 123);
    const current = await readFile(state, "utf8");
    expect(current).not.toContain(endpoint.token);
    await publishEndpoint(state, undefined, 122);
    expect(await readFile(state, "utf8")).toBe(current);
    await publishEndpoint(state, undefined, 123);
    expect(await readFile(state, "utf8")).toBe("offline");
  }, 20000);
});
