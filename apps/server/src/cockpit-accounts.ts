import { createHash, randomUUID } from "node:crypto";
import { lstat, open } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import { cockpitWindows } from "@codex-mobile/protocol";
import { codexPlan } from "./gateway-model-options.js";
import type { AppServerBridge } from "./app-server-bridge.js";
import type { IdleDesktop, SwitchDesktop } from "./switch-desktop.js";
import { codexLoginIdentity } from "./codex-login-watch.js";
import type { PendingLogin } from "./mobile-dispatch.js";
import { FileTransferError } from "./file-transfer.js";

type Operation = { operation: "list"; platform: "codex" } |
  { operation: "quota"; platform: "codex"; accountId: string; refresh: boolean } |
  { operation: "switch"; platform: "codex"; accountId: string };
type Target = { id: string; key: string; email?: string; label: string; plan?: string };
type SwitchStatus = { id: string; stage: "waiting" | "cancelled" | "switching" | "verified" | "unverified" | "failed"; desktop?: "open" | "unconfirmed"; connection?: "normal" | "shared"; message?: string };
type IdleRequest = { operation: SwitchStatus; login: string; email: string; target: Target; previous?: IdleDesktop };
type VerifyAccount = () => Promise<boolean>;

function row(value: unknown) {
  return value && typeof value === "object" ? value as Record<string, unknown> : undefined;
}

function conflict(message: string) {
  return new FileTransferError("INVALID_ARGUMENT", message, 409);
}

class CockpitOffline extends FileTransferError {
  constructor() {
    super("INVALID_ARGUMENT", "Cockpit Tools 的本地 WebSocket 服务未连接。", 409);
  }
}

function timestamp(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value < 10_000_000_000 ? value * 1000 : null;
}

function quotaSnapshot(reply: unknown, accountId: string, accountPlan?: string, refreshed = false) {
  const data = row(reply);
  if (data?.platform !== "codex" || data.accountId !== accountId) throw conflict("Cockpit Tools 未确认目标账号的额度。");
  const quota = row(data.quota);
  const status = quota?.status;
  if (status !== "available" && status !== "stale" && status !== "failed" && status !== "unavailable") {
    throw conflict("Cockpit Tools 未返回有效的额度快照。");
  }
  const fields = row(quota?.data);
  const snapshotPlan = codexPlan(fields?.planType) ?? codexPlan(fields?.plan) ?? codexPlan(quota?.planType);
  // Cached data may predate a plan change. Only prefer a snapshot's own
  // plan after a successful explicit refresh for this same account.
  const plan = refreshed && status === "available" ? snapshotPlan ?? accountPlan : accountPlan ?? snapshotPlan;
  const windows = (["hourly", "weekly"] as const).flatMap(kind => {
    const window = row(fields?.[kind]);
    const percent = window?.remainingPercent;
    if (typeof percent !== "number" || !Number.isFinite(percent) || percent < 0 || percent > 100) return [];
    const minutes = window?.windowMinutes;
    return [{ kind, remainingPercent: percent, minutes: typeof minutes === "number" && Number.isSafeInteger(minutes) && minutes > 0 ? minutes : null,
      resetsAt: timestamp(window?.resetAt) }];
  });
  return { status, plan, checkedAt: timestamp(quota?.updatedAt), windows: cockpitWindows(windows, plan) };
}

async function readJson(path: string, limit = 8192): Promise<unknown> {
  const handle = await open(path, "r");
  try {
    if (!(await handle.stat()).isFile()) throw new Error();
    const buffer = Buffer.alloc(limit + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead === buffer.length) throw new Error();
    return JSON.parse(buffer.toString("utf8", 0, bytesRead).replace(/^\uFEFF/, ""));
  } finally { await handle.close(); }
}

async function cockpitDirectory(home: string) {
  const override = process.env.COCKPIT_TOOLS_DATA_DIR?.trim();
  const preference = override ?? await readJson(join(home, ".cockpit_tools-data-root.json")).catch(error => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (preference != null && (typeof preference !== "string" || !isAbsolute(preference))) throw new Error();
  return typeof preference === "string" ? preference : undefined;
}

// Cockpit dispatches the specified app before acknowledging a switch, but
// the shared launcher's window can take several seconds to appear.
async function usesSharedLauncher(home: string): Promise<boolean> {
  try {
    const directory = await cockpitDirectory(home) ?? join(home, ".cockpit_tools");
    const config = row(await readJson(join(directory, "config.json"), 1024 * 1024));
    const expected = join(home, ".codex-mobile-remote", "CodexShortcut", "CodexShortcut.exe");
    return config?.codex_restart_specified_app_on_switch === true &&
      typeof config.codex_specified_app_path === "string" &&
      config.codex_specified_app_path.toLowerCase() === expected.toLowerCase();
  } catch { return false; }
}

// Check only the two opt-in launch routes. Do not contact Cockpit or inspect
// account data, and keep all paths out of the diagnostic payload.
export async function cockpitLaunchRoutes(home = homedir(), cliPath = process.env.COCKPIT_CODEX_DESKTOP_CLI_PATH) {
  const dir = join(home, ".codex-mobile-remote", "CodexShortcut");
  const regular = (name: string) => lstat(join(dir, name)).then(s => s.isFile() && !s.isSymbolicLink(), () => false);
  if (!await lstat(dir).then(s => s.isDirectory() && !s.isSymbolicLink(), () => false))
    return { shortcut: false, cli: false };
  const [configured, shortcut, original, adapter, root] = await Promise.all([
    usesSharedLauncher(home), regular("CodexShortcut.exe"), regular("Original.lnk"),
    regular("CockpitCodexCli.exe"), regular("desktop-root.txt"),
  ]);
  return { shortcut: configured && shortcut && original, cli: shortcut && adapter && root
    && cliPath?.toLowerCase() === join(dir, "CockpitCodexCli.exe").toLowerCase() };
}

async function localStatus(home: string) {
  const preference = await cockpitDirectory(home);
  const directory = preference ?? join(home, ".cockpit_tools");
  const status = await readJson(join(directory, "server.json")).then(data => ({ data, directory })).catch(async error => {
    if (preference != null || error.code !== "ENOENT") throw error;
    const legacy = join(home, ".antigravity_cockpit");
    return { data: await readJson(join(legacy, "server.json")), directory: legacy };
  });
  const data = row(status.data);
  return { directory: status.directory, port: data?.ws_port, token: data?.auth_token, version: data?.automation_version };
}

// Automation reports the plan but not its expiry. Only read the local summary
// index and join by the exact automation ID, never by email or list position.
async function subscriptionDates(home: string) {
  const { directory } = await localStatus(home);
  const index = row(await readJson(join(directory, "codex_accounts.json"), 1024 * 1024));
  const dates = new Map<string, number>();
  if (Array.isArray(index?.accounts)) {
    for (const entry of index.accounts) {
      const account = row(entry);
      const until = account?.subscription_active_until;
      if (typeof account?.id !== "string" || typeof until !== "string" ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(until)) continue;
      const time = Date.parse(until);
      if (Number.isFinite(time)) dates.set(account.id, time);
    }
  }
  return dates;
}

async function automation(home: string, command: Operation, timeout?: number): Promise<unknown> {
  const status = await localStatus(home).catch(error => {
    if (error.code === "ENOENT") throw new CockpitOffline();
    throw conflict("无法读取 Cockpit Tools 的本地连接信息，请在电脑上检查 WebSocket 设置。");
  });
  if (status.version !== 1) throw conflict("当前 Cockpit Tools 缺少兼容的账号自动化接口。请在电脑上更新至 1.5.3 或更新版本。");
  const { port, token } = status;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535 ||
    typeof token !== "string" || token.length < 16 || token.length > 512) {
    throw conflict("Cockpit Tools 的本地连接信息无效。请重开 Cockpit Tools 后重试。");
  }
  const requestId = randomUUID();
  return new Promise((accept, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`, { handshakeTimeout: Math.min(3500, timeout ?? 3500), maxPayload: 512 * 1024 });
    let connected = false;
    const unavailable = () => conflict(command.operation === "switch"
      ? "暂未收到 Cockpit Tools 切换回执，请先在电脑上核对当前账号。"
      : "无法连接 Cockpit Tools。请确认桌面应用在线并启用了本地服务。");
    const disconnected = () => finish(connected ? unavailable() : new CockpitOffline());
    const timer = setTimeout(disconnected, timeout ?? (command.operation === "switch" ? 120_000 : command.operation === "quota" ? 18_000 : 7000));
    let settled = false;
    function finish(error?: Error, data?: unknown) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.terminate();
      if (error) reject(error); else accept(data);
    }
    socket.once("open", () => {
      connected = true;
      socket.send(JSON.stringify({ type: "request.automation",
        payload: { version: 1, requestId, authToken: token, command } }), error => { if (error) finish(unavailable()); });
    });
    socket.on("error", disconnected);
    socket.once("close", disconnected);
    socket.on("message", (message, binary) => {
      if (binary) return;
      let event;
      try { event = row(JSON.parse(message.toString())); } catch { return; }
      const payload = row(event?.payload);
      if (event?.type !== "response.automation" || payload?.requestId !== requestId) return;
      if (payload.version === 1 && payload.status === "ok") finish(undefined, payload.data);
      else finish(conflict(payload.code === "unauthorized" ? "Cockpit Tools 本地认证失效，请重开 Cockpit Tools。"
        : command.operation === "quota" ? "Cockpit Tools 暂未更新该账号的额度，请在电脑上核对。"
        : "Cockpit Tools 未确认操作。请在电脑上检查账号登录和默认实例设置。"));
    });
  });
}

export class CockpitAccounts {
  private current?: SwitchStatus;
  private sequence = 0;
  private history: { at: number; sequence: number; stage: SwitchStatus["stage"]; reason?: string }[] = [];
  private get operation(): SwitchStatus | undefined { return this.current; }
  private set operation(value: SwitchStatus) {
    if (this.current?.id !== value.id) this.sequence++;
    // Never journal a user-visible message verbatim. A queued request may
    // contain a personal account label, and providers can return arbitrary text.
    const message = value.message ?? "";
    const reason = /再次切号|登录已变化/.test(message) ? "电脑登录已变化"
      : /任务空闲|托管任务/.test(message) ? "等待已有任务"
      : /窗口|桌面/.test(message) ? "桌面状态待核实"
      : /回执/.test(message) ? "切换回执不完整"
      : value.stage === "failed" ? "切换未完成，请在电脑核对"
      : value.stage === "unverified" ? "登录状态待核实" : undefined;
    this.history = [{ at: Date.now(), sequence: this.sequence, stage: value.stage, reason }, ...this.history].slice(0, 12);
    this.current = value;
  }
  private readonly idlePollMs = 5000;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private pendingConfirmation?: { operationId: string; email: string; previous?: string };
  private rechecking = false;
  private loginChanging = false;
  private accepting = false;
  private starting?: Promise<unknown>;
  private readonly refreshing = new Set<string>();
  private readonly home: string;

  constructor(private readonly bridge: Pick<AppServerBridge, "request"> & { restart(): Promise<void | "deferred"> },
    private readonly acquireSwitch: (switchDuringTasks: boolean) => boolean,
    private readonly releaseIdle: (verifyUsageAccount?: VerifyAccount, applied?: boolean, pending?: PendingLogin) => void,
    private readonly ensureDesktopOpen: (waitForLauncher: boolean) => Promise<boolean>,
    private readonly openCockpitTools: () => Promise<boolean>,
    private readonly codexHome: string, home = homedir(), private readonly desktop?: SwitchDesktop) {
    this.home = home;
    this.supported = process.platform === "win32" && resolve(codexHome).toLowerCase() === resolve(home, ".codex").toLowerCase();
  }

  readonly supported: boolean;

  private async listWithStartup(): Promise<unknown> {
    const command = { operation: "list", platform: "codex" } as const;
    try {
      return await automation(this.home, command);
    } catch (error) {
      if (!(error instanceof CockpitOffline)) throw error;
    }
    const launched = await this.openCockpitTools().catch(() => {
      throw conflict("Windows 未能启动 Cockpit Tools，请检查电脑上的登录会话。");
    });
    if (!launched) throw conflict("电脑上未找到已注册的 Cockpit Tools 安装，请在电脑上安装或打开它。");
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      try {
        return await automation(this.home, command, Math.min(2500, deadline - Date.now()));
      } catch (error) {
        if (!(error instanceof CockpitOffline)) throw error;
      }
      await delay(400);
    }
    throw conflict("已请求启动 Cockpit Tools。请在电脑上确认已启用本地 WebSocket 服务，然后重试。");
  }

  private async targets(startIfOffline = false): Promise<Target[]> {
    if (!this.supported) throw conflict("切换账号需要 Windows 上的 Codex 默认实例。");
    if (startIfOffline) this.starting ??= this.listWithStartup().finally(() => { this.starting = undefined; });
    const list = await (this.starting ?? automation(this.home, { operation: "list", platform: "codex" }));
    if (!Array.isArray(list)) throw conflict("Cockpit Tools 未返回有效的 Codex 账号列表。");
    return list.slice(0, 200).flatMap((value): Target[] => {
      const data = row(value);
      if (!data || typeof data.id !== "string" || !data.id || data.id.length > 512) return [];
      const key = createHash("sha256").update(data.id).digest("hex");
      const email = typeof data.email === "string" && /^[^\s@]+@[^\s@]+$/.test(data.email) && data.email.length <= 254
        ? data.email.toLowerCase() : undefined;
      const [local, domain] = email?.split("@") ?? [];
      const label = local ? `${local.slice(0, Math.max(0, Math.min(3, local.length - 1)))}•••@${domain}` : "Codex 账号";
      const plan = codexPlan(data.plan) ?? codexPlan(data.planType);
      return [{ id: data.id, key, email, label, plan }];
    });
  }

  private async currentEmail(): Promise<string | undefined> {
    const reply = await this.bridge.request("account/read", { refreshToken: false }, 2500).catch(() => undefined);
    const email = row(row(reply)?.account)?.email;
    return typeof email === "string" ? email.toLowerCase() : undefined;
  }

  async list(startIfOffline = false) {
    const accounts = await this.targets(startIfOffline);
    const savedQuotas = this.savedQuotas(accounts);
    const operation = this.operation;
    const supports = this.desktop?.supportsIdle?.().catch(() => false);
    const email = operation?.stage === "switching" || this.loginChanging ? undefined : await this.currentEmail();
    if (operation?.stage === "unverified" && operation === this.operation &&
      this.pendingConfirmation?.operationId === operation.id && this.pendingConfirmation.previous === undefined &&
      this.pendingConfirmation.email === email) {
      this.operation = { ...operation, stage: "verified", message: undefined };
      this.pendingConfirmation = undefined;
    }
    const [quotas, dates, registered] = await Promise.all([savedQuotas, subscriptionDates(this.home).catch(() => undefined), supports]);
    // While mobile work drains, the bridge can still report the old login.
    // Only a verified replacement shared desktop may override that value.
    const displayedEmail = operation?.stage === "unverified" && operation.connection === "shared" &&
      this.pendingConfirmation?.operationId === operation.id ? this.pendingConfirmation.email : email;
    const matches = displayedEmail ? accounts.filter(account => account.email === displayedEmail) : [];
    return { accounts: accounts.map(({ id, key, label, plan }) => ({
      key, label: `${label} · ${key.slice(0, 4)}`, plan: quotas.get(key)?.plan ?? plan, subscriptionUntil: dates?.get(id), quota: quotas.get(key),
      current: !this.loginChanging && operation?.id === this.operation?.id && matches.length === 1 && matches[0]?.key === key,
    })), ...this.status(), supportsIdleSwitch: !!this.desktop?.idleDesktop && registered !== false };
  }

  private async savedQuotas(accounts: Target[]) {
    const quotas = new Map<string, ReturnType<typeof quotaSnapshot>>();
    const deadline = Date.now() + 3_000;
    for (let offset = 0; offset < accounts.length && Date.now() < deadline; offset += 6) {
      await Promise.all(accounts.slice(offset, offset + 6).map(async target => {
        const reply = await automation(this.home, { operation: "quota", platform: "codex", accountId: target.id, refresh: false },
          Math.max(1, deadline - Date.now())).then(value => quotaSnapshot(value, target.id, target.plan)).catch(() => undefined);
        if (reply) quotas.set(target.key, reply);
      }));
    }
    return quotas;
  }

  async refreshQuota(key: unknown) {
    if (typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key)) throw new FileTransferError("INVALID_ARGUMENT", "账号编号无效。", 400);
    if (this.accepting || this.operation?.stage === "switching") throw conflict("请等待账号切换完成后刷新额度。");
    if (this.refreshing.has(key)) throw conflict("正在刷新这个账号的额度。");
    this.refreshing.add(key);
    try {
      const target = (await this.targets()).find(account => account.key === key);
      if (!target) throw conflict("账号列表已变化，请刷新后重试。");
      const reply = await automation(this.home, { operation: "quota", platform: "codex", accountId: target.id, refresh: true });
      return quotaSnapshot(reply, target.id, target.plan, true);
    } finally { this.refreshing.delete(key); }
  }

  async start(key: unknown, allowTrayExit = false, switchDuringTasks = false, waitForIdle = false) {
    if (typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key)) throw new FileTransferError("INVALID_ARGUMENT", "账号编号无效。", 400);
    if (this.accepting || this.operation?.stage === "switching" || this.operation?.stage === "waiting")
      throw conflict("已有账号切换正在处理，请先核对进度或取消等待。");
    if (this.refreshing.size) throw conflict("正在刷新账号额度，请稍候再切号。");
    this.accepting = true;
    try {
      const login = waitForIdle ? await codexLoginIdentity(this.codexHome) : undefined;
      const accounts = await this.targets(true);
      const target = accounts.find(account => account.key === key);
      if (!target) throw conflict("账号列表已变化，请刷新后再选择。");
      if (waitForIdle) {
        if (switchDuringTasks || allowTrayExit || !this.desktop?.idleDesktop) throw conflict("当前连接不支持空闲后切换。");
        const email = await this.currentEmail();
        if (!login || !email || !target.email || email === target.email ||
            accounts.filter(a => a.email === email).length !== 1 || accounts.filter(a => a.email === target.email).length !== 1)
          throw conflict("无法唯一确认当前账号与目标账号，未预约。请在电脑上核对。");
        const operation: SwitchStatus = { id: randomUUID(), stage: "waiting",
          message: `已预约切换至 ${target.label} · ${target.key.slice(0, 4)}。正在等待桌面和手机任务空闲。` };
        this.operation = operation;
        this.pendingConfirmation = undefined;
        void this.checkIdle({ operation, login, email, target });
        return operation;
      }
      if (!this.acquireSwitch(switchDuringTasks)) throw conflict(switchDuringTasks
        ? "电脑正在更新或切换账号，请稍后再试。" : "电脑仍在处理任务或更新，请等当前操作结束再切号。");
      const operation: SwitchStatus = { id: randomUUID(), stage: "switching" };
      this.operation = operation;
      this.pendingConfirmation = undefined;
      void this.complete(operation, target, Boolean(target.email && accounts.filter(account => account.email === target.email).length === 1), allowTrayExit, switchDuringTasks);
      return operation;
    } finally { this.accepting = false; }
  }

  status() {
    return { operation: this.operation, history: this.history,
      canRecheck: !!this.pendingConfirmation && !this.loginChanging && this.pendingConfirmation.operationId === this.operation?.id };
  }

  async recheck(id: unknown) {
    const job = this.operation, expected = this.pendingConfirmation;
    if (this.rechecking || this.accepting || this.loginChanging || !expected || !job ||
        job.id !== id || job.stage !== "unverified" || expected.operationId !== id)
      throw conflict("当前账号或操作已变化，请刷新列表。");
    this.rechecking = true;
    try {
      const stillCurrent = () => !this.loginChanging && !this.accepting && expected === this.pendingConfirmation && this.operation === job;
      if (await this.currentEmail() !== expected.email || !stillCurrent()) throw conflict("尚未确认目标登录，未重复切号。");
      let connection = job.connection;
      if (expected.previous !== undefined) {
        const verified = await this.desktop?.confirm(expected.previous, expected.email).catch(() => "unconfirmed" as const);
        if (!verified || verified === "unconfirmed") throw conflict("尚未确认新窗口，请稍后再核实。");
        connection = verified;
      }
      if (!stillCurrent() || await this.currentEmail() !== expected.email || !stillCurrent())
        throw conflict("核实期间账号或操作发生变化，请刷新列表。");
      this.pendingConfirmation = undefined;
      this.operation = { id: job.id, stage: "verified", connection, desktop: connection ? "open" : job.desktop };
      return this.status();
    } finally { this.rechecking = false; }
  }

  cancel(id: unknown, message = "已取消等待，本次未切换账号。"): SwitchStatus {
    if (typeof id !== "string" || this.operation?.id !== id || this.operation.stage !== "waiting")
      throw conflict("这次请求已不在等待中，无法取消。请刷新核对。");
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    return this.operation = { id, stage: "cancelled", message };
  }

  onExternalLoginChange() {
    if (this.operation?.stage === "waiting") this.cancel(this.operation.id, "电脑登录已变化，预约已取消。");
    if (this.operation?.stage === "switching") return;
    this.loginChanging = true;
    this.pendingConfirmation = undefined;
    if (this.operation?.stage === "unverified" || this.operation?.stage === "verified")
      this.operation = { id: this.operation.id, stage: "unverified", message: "电脑已再次切号，正在重新核对当前账号。" };
  }

  onLoginReloaded() {
    if (this.loginChanging && this.operation?.stage === "unverified")
      this.operation = { id: this.operation.id, stage: "unverified", message: "电脑已再次切号，请以当前账号为准。之前的队列需要手动确认。" };
    this.loginChanging = false;
  }

  private async verifyLogin(request: IdleRequest) {
    if (request.login !== await codexLoginIdentity(this.codexHome) || request.email !== await this.currentEmail())
      throw conflict("原登录已变化或无法核实，预约已取消。");
  }

  // In memory only. Waiting does not block sending, approvals, or a switch
  // started outside RoveDock. Only these read-only checks are retried.
  private async checkIdle(request: IdleRequest) {
    const { operation, previous, target, email } = request;
    if (this.operation !== operation) return;
    try {
      await this.verifyLogin(request);
      if (this.operation !== operation) return;
      const desktop = await this.desktop!.idleDesktop!(email);
      if (this.operation !== operation) return;
      if (previous && (previous.identity !== desktop.identity || previous.server !== desktop.server))
        throw conflict("桌面已重新启动，预约已取消。");
      request.previous = desktop;
      if (desktop.stamp && previous?.stamp === desktop.stamp && !this.refreshing.size) {
        const accounts = await this.targets();
        if (!accounts.some(a => a.id === target.id && a.email === target.email) ||
            accounts.filter(a => a.email === target.email).length !== 1 || accounts.filter(a => a.email === email).length !== 1)
          throw conflict("账号列表已变化，预约已取消。");
        await this.verifyLogin(request);
        if (this.operation !== operation) return;
        if (!this.refreshing.size && this.acquireSwitch(false)) {
          const switching: SwitchStatus = { id: operation.id, stage: "switching" };
          this.operation = switching;
          void this.complete(switching, target, true, false, false, request);
          return;
        }
      }
      this.idleTimer = setTimeout(() => void this.checkIdle(request), this.idlePollMs);
      this.idleTimer.unref();
    } catch (error) {
      if (this.operation === operation) this.operation = { id: operation.id, stage: "cancelled",
        message: error instanceof FileTransferError ? error.message : "无法核实原桌面，预约已取消。请在电脑上核对。" };
    }
  }

  private async complete(operation: SwitchStatus, target: Target, identifiable: boolean, allowTrayExit: boolean, switchDuringTasks: boolean, waiting?: IdleRequest) {
    const verifyUsageAccount = async () => identifiable && await this.currentEmail() === target.email;
    let quotaGuard: VerifyAccount | undefined;
    let pending: PendingLogin | undefined;
    let applied = false;
    try {
      const previous = waiting ? await this.desktop!.prepare(false, false, {
        ...waiting.previous!, email: waiting.email, checkLogin: () => this.verifyLogin(waiting),
      }) : await this.desktop?.prepare(allowTrayExit, switchDuringTasks);
      if (waiting) await this.verifyLogin(waiting);
      const receipt = row(await automation(this.home, { operation: "switch", platform: "codex", accountId: target.id }));
      if (receipt?.accountId !== target.id || receipt.platform !== "codex") throw conflict("切换回执不完整，请在电脑上核对账号。");
      applied = true;
      this.loginChanging = false;
      quotaGuard = verifyUsageAccount;
      const [reloaded, opened] = await Promise.all([
        this.bridge.restart().then(result => result === "deferred" ? "deferred" as const : true, () => false),
        usesSharedLauncher(this.home).then(wait => this.ensureDesktopOpen(wait)).catch(() => false),
      ]);
      if (reloaded === "deferred" || identifiable) {
        pending = { deferred: reloaded === "deferred", verify: identifiable ? verifyUsageAccount : undefined };
      }
      let verified = false;
      if (identifiable && reloaded !== "deferred") {
        for (let attempt = 0; attempt < 6 && !verified; attempt++) {
          if (attempt > 0) await delay(600);
          verified = await verifyUsageAccount();
          // Cockpit can acknowledge before the new credentials become visible to the child.
          if (!verified && attempt === (reloaded ? 2 : 1)) await this.bridge.restart().catch(() => undefined);
        }
      }
      if (verified) pending = undefined;
      const connection = this.desktop && previous !== undefined
        ? (opened && identifiable && target.email
            ? await this.desktop.confirm(previous, target.email).catch(() => "unconfirmed" as const)
            : "unconfirmed")
        : undefined;
      if (connection === "unconfirmed") {
        if (previous !== undefined && identifiable && target.email)
          this.pendingConfirmation = { operationId: operation.id, email: target.email, previous };
        this.operation = { id: operation.id, stage: "unverified", desktop: "unconfirmed",
          message: "Cockpit 已应用切换，但尚未核实新窗口和登录账号。请在电脑上核对，避免重复切换。" };
        return;
      }
      if (verified) quotaGuard = undefined;
      if (!verified && identifiable && target.email) this.pendingConfirmation = { operationId: operation.id, email: target.email };
      const message = reloaded === "deferred" && connection === "shared"
        ? "新共享桌面已切换。手机托管任务结束后将同步登录状态和额度。" : undefined;
      this.operation = { id: operation.id, stage: verified ? "verified" : "unverified", connection, message,
        desktop: opened ? "open" : "unconfirmed" };
    } catch (error) {
      this.operation = { id: operation.id, stage: "failed", message: error instanceof FileTransferError
        ? error.message : "暂未确认切换，请在电脑上核对当前账号。" };
    } finally {
      if (pending) this.releaseIdle(quotaGuard, applied, pending);
      else this.releaseIdle(quotaGuard, applied);
    }
  }
}
