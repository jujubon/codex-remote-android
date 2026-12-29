import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { CockpitAccounts, cockpitLaunchRoutes } from "../src/cockpit-accounts.js";

describe.skipIf(process.platform !== "win32")("Cockpit Tools account automation", () => {
  const source = { id: "source-id", email: "source@example.test", plan: "plus" };
  const target = { id: "target-id", email: "target@example.test", plan: "pro" };
  const token = randomBytes(32).toString("base64url");
  let home: string;
  let server: WebSocketServer;
  let port: number;
  let activeEmail: string;
  let reloadEmail: string;
  let sentSwitches: string[];
  let quotaRequests: { accountId: string; refresh: boolean }[];
  let receiptId: string;
  let accounts: typeof source[];
  let acquireIdle: ReturnType<typeof vi.fn<() => boolean>>;
  let releaseIdle: ReturnType<typeof vi.fn<() => void>>;
  let restart: ReturnType<typeof vi.fn<() => Promise<void | "deferred">>>;
  let ensureDesktopOpen: ReturnType<typeof vi.fn<() => Promise<boolean>>>;
  let openCockpitTools: ReturnType<typeof vi.fn<() => Promise<boolean>>>;
  let cockpit: CockpitAccounts;

  function statusFile() { return join(home, ".cockpit_tools", "server.json"); }

  async function writeStatus(version?: number, options: { token?: string; port?: number } = {}) {
    await writeFile(statusFile(), JSON.stringify({
      ws_port: options.port ?? port, auth_token: options.token ?? token, automation_version: version,
    }));
  }

  beforeEach(async () => {
    vi.stubEnv("COCKPIT_TOOLS_DATA_DIR", undefined);
    home = await mkdtemp(join(tmpdir(), "cmr-cockpit-test-"));
    await mkdir(join(home, ".cockpit_tools"));
    server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
    port = (server.address() as { port: number }).port;
    await writeStatus(1);
    activeEmail = source.email;
    reloadEmail = target.email;
    sentSwitches = [];
    quotaRequests = [];
    receiptId = target.id;
    accounts = [source, target];
    server.on("connection", socket => socket.on("message", message => {
      const request = JSON.parse(message.toString());
      const { authToken, requestId, command, version } = request.payload;
      const data = command.operation === "list" ? accounts
        : command.operation === "quota" ? { platform: "codex", accountId: command.accountId, quota: {
          status: command.accountId === target.id && !command.refresh ? "stale" : "available", updatedAt: 1780000000,
          data: { hourly: { remainingPercent: command.accountId === source.id ? 0 : command.refresh ? 62 : 74,
              windowMinutes: command.accountId === source.id ? 300 : 10080, resetAt: 1780000200 },
            weekly: { remainingPercent: command.accountId === source.id ? 41 : null, windowMinutes: 10080 }, raw: "private-fixture" },
        } }
        : { platform: "codex", accountId: receiptId, effect: "credentials_written", warnings: [] };
      const reply = { type: "response.automation", payload:
        authToken === token && request.type === "request.automation" && version === 1 && command.platform === "codex"
          ? { version, requestId, status: "ok", data }
          : { version, requestId, status: "error", code: "unauthorized", message: "Fixture rejected the request" },
      };
      if (reply.payload.status === "ok" && command.operation === "switch") sentSwitches.push(command.accountId);
      if (reply.payload.status === "ok" && command.operation === "quota") quotaRequests.push({ accountId: command.accountId, refresh: command.refresh });
      socket.send(JSON.stringify(reply));
    }));
    acquireIdle = vi.fn(() => true);
    releaseIdle = vi.fn();
    restart = vi.fn(async (): Promise<void | "deferred"> => { activeEmail = reloadEmail; });
    ensureDesktopOpen = vi.fn(async () => {
      expect(sentSwitches).toEqual([target.id]);
      return true;
    });
    openCockpitTools = vi.fn(async () => true);
    cockpit = new CockpitAccounts({
      request: async () => ({ account: { type: "chatgpt", email: activeEmail } }),
      restart,
    }, acquireIdle, releaseIdle, ensureDesktopOpen, openCockpitTools, join(home, ".codex"), home);
  });

  afterEach(async () => {
    const job = cockpit?.status().operation;
    if (job?.stage === "waiting") cockpit.cancel(job.id);
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  async function reservable() {
    const auth = join(home, ".codex", "auth.json");
    await mkdir(join(home, ".codex"));
    await writeFile(auth, JSON.stringify({ tokens: { account_id: "fixture-only" } }));
    const idle = { identity: "old", server: 123, stamp: "stable" };
    const idleDesktop = vi.fn(async (): Promise<{ identity: string; server: number; stamp?: string }> => idle);
    const prepare = vi.fn(async () => "old");
    const confirm = vi.fn(async () => "shared");
    Object.assign(cockpit, { desktop: { idleDesktop, prepare, confirm }, idlePollMs: 12 });
    const result = await cockpit.list();
    expect(result.supportsIdleSwitch).toBe(true);
    return { idleDesktop, prepare, auth, idle, key: result.accounts[1]!.key };
  }

  it("does not reserve the bridge until the desktop is quiet twice and mobile work has drained", async () => {
    const { idleDesktop, prepare, idle, key } = await reservable();
    idleDesktop.mockResolvedValueOnce({ ...idle, stamp: undefined });
    acquireIdle.mockReturnValue(false);
    const result = await cockpit.start(key, false, false, true);
    expect(result.stage).toBe("waiting");
    expect(JSON.stringify(cockpit.status())).not.toMatch(/source@example|target@example|source-id|target-id|fixture-only/);
    await vi.waitFor(() => expect(acquireIdle).toHaveBeenCalledWith(false));
    expect(idleDesktop.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(prepare).not.toHaveBeenCalled();
    expect(releaseIdle).not.toHaveBeenCalled();
    expect(sentSwitches).toEqual([]);
    acquireIdle.mockReturnValue(true);
    await vi.waitFor(() => expect(cockpit.status().operation).toMatchObject({ id: result.id, stage: "verified" }));
    expect(prepare).toHaveBeenCalledWith(false, false, expect.objectContaining({ ...idle, email: source.email }));
    expect(prepare).toHaveBeenCalledOnce();
    expect(sentSwitches).toEqual([target.id]);
    expect(releaseIdle).toHaveBeenCalledOnce();
    expect(() => cockpit.cancel(result.id)).toThrow("无法取消");
  });

  it("allows cancellation even with a read in flight and ignores a stale reply", async () => {
    const { idleDesktop, idle, key } = await reservable();
    let resolve!: (value: typeof idle) => void;
    idleDesktop.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const result = await cockpit.start(key, false, false, true);
    await vi.waitFor(() => expect(idleDesktop).toHaveBeenCalledOnce());
    await expect(cockpit.start(key, true, true)).rejects.toThrow("取消等待");
    expect(() => cockpit.cancel("wrong-id")).toThrow("无法取消");
    expect(cockpit.cancel(result.id).stage).toBe("cancelled");
    resolve(idle);
    await new Promise(done => setTimeout(done, 45));
    expect(idleDesktop).toHaveBeenCalledOnce();
    expect(acquireIdle).not.toHaveBeenCalled();
    expect(sentSwitches).toEqual([]);
  });

  it.each(["auth", "bridge", "desktop", "account", "watcher"])("invalidates a pending switch after external %s changes", async kind => {
    const { idleDesktop, prepare, auth, idle, key } = await reservable();
    idleDesktop.mockResolvedValue({ ...idle, stamp: undefined });
    await cockpit.start(key, false, false, true);
    await vi.waitFor(() => expect(idleDesktop).toHaveBeenCalled());
    if (kind === "auth") await writeFile(auth, JSON.stringify({ tokens: { account_id: "other-fixture" } }));
    if (kind === "bridge") activeEmail = target.email;
    if (kind === "account") accounts = [source];
    if (kind === "watcher") cockpit.onExternalLoginChange();
    idleDesktop.mockResolvedValue(kind === "desktop" ? { ...idle, server: 321 } : idle);
    await vi.waitFor(() => expect(cockpit.status().operation?.stage).toBe("cancelled"));
    expect(sentSwitches).toEqual([]);
    expect(prepare).not.toHaveBeenCalled();
    expect(acquireIdle).not.toHaveBeenCalled();
  });

  it.each(["login", "exit", "receipt"])("never retries an uncertain switch after a change in %s", async kind => {
    const { prepare, key } = await reservable();
    if (kind === "exit") prepare.mockRejectedValue(new Error("uncertain exit"));
    if (kind === "login") prepare.mockImplementation(async () => { activeEmail = target.email; return "old"; });
    if (kind === "receipt") receiptId = "wrong-account";
    await cockpit.start(key, false, false, true);
    await vi.waitFor(() => expect(cockpit.status().operation?.stage).toBe("failed"));
    expect(prepare).toHaveBeenCalledOnce();
    expect(sentSwitches).toEqual(kind === "receipt" ? [target.id] : []);
    expect(releaseIdle).toHaveBeenCalledOnce();
    expect(ensureDesktopOpen).not.toHaveBeenCalled();
  });

  it("cannot opt into tray termination or priority in a reservation", async () => {
    const { key } = await reservable();
    await expect(cockpit.start(key, true, false, true)).rejects.toThrow("不支持");
    await expect(cockpit.start(key, false, true, true)).rejects.toThrow("不支持");
    expect(sentSwitches).toEqual([]);
  });

  it("returns masked labels, sends only the selected account, and verifies it after reconnecting", async () => {
    const before = (await cockpit.list()).accounts;
    expect(before).toMatchObject([{ current: true, plan: "plus" }, { current: false, plan: "pro" }]);
    expect(before[1]?.label).toMatch(/^tar•••@example\.test/);
    expect(JSON.stringify(before)).not.toMatch(/source@example|target@example|source-id|target-id|auth_token/);
    const requested = await cockpit.start(before[1]?.key);
    expect(requested.stage).toBe("switching");
    await vi.waitFor(() => expect(cockpit.status().operation).toMatchObject({ id: requested.id, stage: "verified", desktop: "open" }));
    expect(sentSwitches).toEqual([target.id]);
    expect(restart).toHaveBeenCalledOnce();
    expect(ensureDesktopOpen).toHaveBeenCalledOnce();
    expect(releaseIdle).toHaveBeenCalledOnce();
    expect((await cockpit.list()).accounts[1]?.current).toBe(true);
  });

  it("checks both launch routes separately and never dispatches a switch or returns account data", async () => {
    const folder = join(home, ".codex-mobile-remote", "CodexShortcut");
    await mkdir(folder, { recursive: true });
    const adapter = join(folder, "CockpitCodexCli.exe");
    await writeFile(join(home, ".cockpit_tools", "config.json"), JSON.stringify({
      codex_restart_specified_app_on_switch: true, private: "sensitive",
      codex_specified_app_path: join(folder, "CodexShortcut.exe"),
    }));
    expect(await cockpitLaunchRoutes(home, adapter)).toEqual({ shortcut: false, cli: false });
    for (const file of ["CodexShortcut.exe", "Original.lnk", "CockpitCodexCli.exe", "desktop-root.txt"])
      await writeFile(join(folder, file), "fixture");
    expect(await cockpitLaunchRoutes(home, adapter)).toEqual({ shortcut: true, cli: true });
    expect(await cockpitLaunchRoutes(home, "elsewhere")).toEqual({ shortcut: true, cli: false });
    expect(sentSwitches).toEqual([]);
  });

  it.each([true, false])("waits only for the installed shared launcher after a switch (%s)", async shared => {
    await writeFile(join(home, ".cockpit_tools", "config.json"), JSON.stringify({
      codex_restart_specified_app_on_switch: true,
      codex_specified_app_path: shared ? join(home, ".codex-mobile-remote", "CodexShortcut", "CodexShortcut.exe") : "other.exe",
    }));
    await cockpit.start((await cockpit.list()).accounts[1]?.key);
    await vi.waitFor(() => expect(ensureDesktopOpen).toHaveBeenCalledWith(shared));
    expect(sentSwitches).toEqual([target.id]);
  });

  it("does not send a switch or reopen when the shared desktop refuses to exit", async () => {
    Object.assign(cockpit, { desktop: { prepare: async () => { throw new Error("still running"); } } });
    await cockpit.start((await cockpit.list()).accounts[1]?.key);
    await vi.waitFor(() => expect(cockpit.status().operation?.stage).toBe("failed"));
    expect(sentSwitches).toEqual([]);
    expect(ensureDesktopOpen).not.toHaveBeenCalled();
    expect(releaseIdle).toHaveBeenCalledWith(undefined, false);
  });

  it.each(["unconfirmed", "shared", "normal"])("requires a replacement window before reporting verified (%s)", async connection => {
    const prepare = vi.fn(async () => { expect(sentSwitches).toEqual([]); return "old"; });
    const confirm = vi.fn(async () => { expect(sentSwitches).toEqual([target.id]); return connection; });
    Object.assign(cockpit, { desktop: { prepare, confirm } });
    await cockpit.start((await cockpit.list()).accounts[1]?.key);
    const stage = connection === "unconfirmed" ? "unverified" : "verified";
    await vi.waitFor(() => expect(cockpit.status().operation?.stage).toBe(stage));
    expect(prepare).toHaveBeenCalledWith(false, false);
    expect(confirm).toHaveBeenCalledWith("old", target.email);
    expect((await cockpit.list()).operation?.stage).toBe(stage);
    expect(ensureDesktopOpen).toHaveBeenCalledOnce();
  });

  it("rechecks a late window without sending a second switch or retaining private labels", async () => {
    const prepare = vi.fn(async () => "old");
    const confirm = vi.fn().mockResolvedValueOnce("unconfirmed").mockResolvedValueOnce("shared");
    Object.assign(cockpit, { desktop: { prepare, confirm } });
    const job = await cockpit.start((await cockpit.list()).accounts[1]?.key);
    await vi.waitFor(() => expect(cockpit.status().canRecheck).toBe(true));
    expect((await cockpit.list()).operation?.stage).toBe("unverified");
    await expect(cockpit.recheck("stale")).rejects.toThrow();
    const result = await cockpit.recheck(job.id);
    expect(result.operation).toMatchObject({ stage: "verified", connection: "shared" });
    expect(result.history.map(entry => entry.stage)).toEqual(["verified", "unverified", "switching"]);
    expect(JSON.stringify(result.history)).not.toContain(target.email);
    expect(JSON.stringify(result.history)).not.toContain(job.id);
    await expect(cockpit.recheck(job.id)).rejects.toThrow();
    expect(sentSwitches).toEqual([target.id]);
    expect(prepare).toHaveBeenCalledOnce();
    expect(ensureDesktopOpen).toHaveBeenCalledOnce();
  });

  it("drops an outdated reply when the desktop changes accounts mid-check", async () => {
    const confirm = vi.fn().mockResolvedValueOnce("unconfirmed").mockImplementationOnce(async () => {
      cockpit.onExternalLoginChange();
      return "shared";
    });
    Object.assign(cockpit, { desktop: { prepare: async () => "old", confirm } });
    const job = await cockpit.start((await cockpit.list()).accounts[1]?.key);
    await vi.waitFor(() => expect(cockpit.status().canRecheck).toBe(true));
    await expect(cockpit.recheck(job.id)).rejects.toThrow();
    expect(cockpit.status().operation?.stage).toBe("unverified");
    expect(cockpit.status().canRecheck).toBe(false);
    expect(sentSwitches).toEqual([target.id]);
  });

  it("passes manual priority once and verifies the new desktop while a mobile worker drains", async () => {
    const prepare = vi.fn(async () => "old");
    const confirm = vi.fn(async () => "shared");
    Object.assign(cockpit, { desktop: { prepare, confirm } });
    restart.mockResolvedValueOnce("deferred");
    await cockpit.start((await cockpit.list()).accounts[1]?.key, true, true);
    await vi.waitFor(() => expect(cockpit.status().operation?.stage).toBe("unverified"));
    expect(acquireIdle).toHaveBeenCalledWith(true);
    expect(prepare).toHaveBeenCalledWith(true, true);
    expect(sentSwitches).toEqual([target.id]);
    expect(restart).toHaveBeenCalledOnce();
    expect((await cockpit.list()).accounts.map(item => item.current)).toEqual([false, true]);
    expect(cockpit.status().operation?.message).toContain("手机托管任务");
    expect(releaseIdle).toHaveBeenCalledWith(expect.any(Function), true,
      { deferred: true, verify: expect.any(Function) });
    activeEmail = target.email;
    expect((await cockpit.list()).operation?.stage).toBe("verified");
    expect(cockpit.status().operation?.message).toBeUndefined();
  });

  it("invalidates the deferred desktop receipt after an external login change", async () => {
    Object.assign(cockpit, { desktop: { prepare: async () => "old", confirm: async () => "shared",
      supportsIdle: async () => false, idleDesktop: vi.fn() } });
    restart.mockResolvedValueOnce("deferred");
    const inventory = await cockpit.list();
    expect(inventory.supportsIdleSwitch).toBe(false);
    await cockpit.start(inventory.accounts[1]?.key, true, true);
    await vi.waitFor(() => expect(cockpit.status().operation?.stage).toBe("unverified"));
    expect((await cockpit.list()).accounts[1]?.current).toBe(true);
    cockpit.onExternalLoginChange();
    activeEmail = target.email;
    expect((await cockpit.list()).accounts.some(a => a.current)).toBe(false);
    activeEmail = source.email;
    cockpit.onLoginReloaded();
    expect((await cockpit.list()).accounts.map(a => a.current)).toEqual([true, false]);
    expect(cockpit.status().operation?.message).toContain("再次切号");
    expect(sentSwitches).toEqual([target.id]);
  });

  it("prevents duplicate requests and refuses to send a switch while work is active", async () => {
    const key = (await cockpit.list()).accounts[1]?.key;
    acquireIdle.mockReturnValue(false);
    const trying = cockpit.start(key);
    await expect(cockpit.start(key)).rejects.toThrow("已有账号切换正在处理");
    await expect(trying).rejects.toThrow("电脑仍在处理任务");
    expect(sentSwitches).toEqual([]);
    expect(restart).not.toHaveBeenCalled();
    expect(ensureDesktopOpen).not.toHaveBeenCalled();
  });

  it("keeps passive reads quiet and shares one startup between explicit reads", async () => {
    await unlink(statusFile());
    await expect(cockpit.list()).rejects.toThrow("WebSocket 服务未连接");
    expect(openCockpitTools).not.toHaveBeenCalled();
    openCockpitTools.mockImplementation(async () => {
      setTimeout(() => void writeStatus(1), 150);
      return true;
    });
    const [first, second] = await Promise.all([cockpit.list(true), cockpit.list(true)]);
    expect(first.accounts).toHaveLength(2);
    expect(second.accounts).toEqual(first.accounts);
    expect(openCockpitTools).toHaveBeenCalledOnce();
    expect(sentSwitches).toEqual([]);
  });

  it("reopens Cockpit before an already selected switch if its service has stopped", async () => {
    const key = (await cockpit.list()).accounts[1]?.key;
    const stopped = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>(resolve => stopped.once("listening", resolve));
    const stalePort = (stopped.address() as { port: number }).port;
    await new Promise<void>(resolve => stopped.close(() => resolve()));
    await writeStatus(1, { port: stalePort });
    openCockpitTools.mockImplementation(async () => {
      await writeStatus(1);
      return true;
    });
    await cockpit.start(key);
    await vi.waitFor(() => expect(cockpit.status().operation?.stage).toBe("verified"));
    expect(openCockpitTools).toHaveBeenCalledOnce();
    expect(sentSwitches).toEqual([target.id]);
  });

  it("preserves an authentication error without restarting Cockpit", async () => {
    await writeStatus(1, { token: randomBytes(32).toString("base64url") });
    await expect(cockpit.list(true)).rejects.toThrow("本地认证失效");
    expect(openCockpitTools).not.toHaveBeenCalled();
    expect(sentSwitches).toEqual([]);
  });

  it("joins subscription dates by ID without exposing the index or depending on its availability", async () => {
    const path = join(home, ".cockpit_tools", "codex_accounts.json");
    const until = "2030-05-12T00:00:00Z";
    await writeFile(path, JSON.stringify({ accounts: [
      { id: "unrelated", email: source.email, subscription_active_until: until },
      { id: target.id, subscription_active_until: until, private: "private-fixture" },
      { id: source.id, subscription_active_until: "not a date" },
    ] }));
    const result = await cockpit.list();
    expect(result.accounts.map(a => a.subscriptionUntil)).toEqual([undefined, Date.parse(until)]);
    expect(JSON.stringify(result)).not.toContain("private-fixture");
    await writeFile(path, "{");
    expect((await cockpit.list()).accounts.map(a => a.subscriptionUntil)).toEqual([undefined, undefined]);
  });

  it("compares saved quotas by account and refreshes only the chosen account without switching", async () => {
    const before = (await cockpit.list()).accounts;
    expect(before[0]?.quota).toMatchObject({ status: "available", checkedAt: 1780000000000,
      windows: [{ kind: "hourly", remainingPercent: 0, resetsAt: 1780000200000 }, { kind: "weekly", remainingPercent: 41 }] });
    expect(before[1]?.quota).toMatchObject({ status: "stale", plan: "pro", windows: [{ kind: "weekly", remainingPercent: 74 }] });
    expect(JSON.stringify(before)).not.toContain("private-fixture");
    await expect(cockpit.refreshQuota(before[1]?.key)).resolves.toMatchObject({ status: "available", windows: [{ kind: "weekly", remainingPercent: 62 }] });
    expect(quotaRequests.filter(request => request.refresh)).toEqual([{ accountId: target.id, refresh: true }]);
    expect(sentSwitches).toEqual([]);
    expect(restart).not.toHaveBeenCalled();
  });

  it("drops cached five-hour limits for Pro tiers on both list and refresh", async () => {
    accounts = [{ ...source, plan: "ChatGPT Pro (20x)" }, target];
    const [first] = (await cockpit.list()).accounts;
    const expected = { windows: [{ kind: "weekly", remainingPercent: 41, minutes: 10080 }] };
    expect(first.quota).toMatchObject(expected);
    await expect(cockpit.refreshQuota(first.key)).resolves.toMatchObject(expected);
    expect(sentSwitches).toEqual([]);
    expect(restart).not.toHaveBeenCalled();
  });

  it("distinguishes a successful receipt from a confirmed account change", async () => {
    reloadEmail = source.email;
    await cockpit.start((await cockpit.list()).accounts[1]?.key);
    await vi.waitFor(() => expect(cockpit.status().operation?.stage).toBe("unverified"), { timeout: 4500 });
    expect(sentSwitches).toEqual([target.id]);
    activeEmail = target.email;
    const verified = await cockpit.list();
    expect(verified.operation?.stage).toBe("verified");
    expect(verified.accounts[1]?.current).toBe(true);
  });

  it("waits for the newly restarted app server to report the selected account", async () => {
    restart.mockImplementationOnce(async () => {
      setTimeout(() => { activeEmail = target.email; }, 300);
    });
    await cockpit.start((await cockpit.list()).accounts[1]?.key);
    await vi.waitFor(() => expect(cockpit.status().operation?.stage).toBe("verified"), { timeout: 2500 });
    expect(releaseIdle).toHaveBeenCalledWith(undefined, true);
    expect(sentSwitches).toEqual([target.id]);
  });

  it("keeps a verified switch when Windows cannot confirm desktop launch", async () => {
    ensureDesktopOpen.mockRejectedValueOnce(new Error("launch failed"));
    await cockpit.start((await cockpit.list()).accounts[1]?.key);
    await vi.waitFor(() => expect(cockpit.status().operation).toMatchObject({ stage: "verified", desktop: "unconfirmed" }));
    expect(releaseIdle).toHaveBeenCalledOnce();
  });

  it("rejects a mismatched receipt and a legacy server", async () => {
    receiptId = "different-account";
    await cockpit.start((await cockpit.list()).accounts[1]?.key);
    await vi.waitFor(() => expect(cockpit.status().operation?.stage).toBe("failed"));
    expect(restart).not.toHaveBeenCalled();
    expect(ensureDesktopOpen).not.toHaveBeenCalled();
    await writeStatus();
    await expect(cockpit.list()).rejects.toThrow("1.5.3");
  });
});
