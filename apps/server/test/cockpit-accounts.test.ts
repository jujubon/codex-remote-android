import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { CockpitAccounts } from "../src/cockpit-accounts.js";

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
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
    vi.unstubAllEnvs();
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
