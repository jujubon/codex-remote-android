import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { ClashProfile, DeviceTools, WindowsProxy } from "./device-tools.js";
import { FileTransferError } from "./file-transfer.js";
import type { Actor } from "./paired-devices.js";

type Mode = "rule" | "global" | "direct";
type Core = { tun: { enable: boolean }; "mixed-port": number; mode?: unknown };
type Group = { name: string; selected: string; nodes: string[]; selectable: boolean };
type ProfileChange = { type: "profile"; profile: string };
type Change = ProfileChange | { type: "tun"; enabled: boolean } | { type: "system"; enabled: boolean } | { type: "node"; group: string; node: string };
type Previous = { type: "tun"; enabled: boolean } | { type: "system"; enabled: boolean; server: string } |
  ProfileChange | { type: "node"; group: string; node: string };
type Entry = { id: string; actor: string; before: Previous; change: Change; until: number };
type Phase = "applying" | "verifying" | "restoring";
type Snapshot = { installed: boolean; ready: boolean; mode?: Mode; tun?: boolean; system?: boolean; systemReason?: string;
  groups: Group[]; profiles?: ClashProfile[]; pending?: { until: number; phase: Phase }; notice?: string };

const expiry = 40_000;
const pipePattern = /^\\\\\.\\pipe\\verge-mihomo(?:-(?:production|sidecar-release)-[a-f0-9]{64})?$/i;
const nameOk = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 180 &&
  !/[\p{Cc}\p{Cs}]/u.test(value);
const actorKey = (actor: Actor) => actor.kind === "owner" ? "owner" : actor.id;
const clashError = (message: string, status = 409) => new FileTransferError("INVALID_ARGUMENT", message, status);

function matches(change: Change, state: Previous) {
  if (change.type === "profile") return state.type === "profile" && change.profile === state.profile;
  return change.type === "node" && state.type === "node" ? change.group === state.group && change.node === state.node
    : "enabled" in change && "enabled" in state && change.type === state.type && change.enabled === state.enabled;
}

function parseChange(value: Record<string, unknown>): Change {
  if (value.type === "profile" && typeof value.profile === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(value.profile))
    return { type: "profile", profile: value.profile };
  if ((value.type === "system" || value.type === "tun") && typeof value.enabled === "boolean")
    return { type: value.type, enabled: value.enabled };
  if (value.type === "node" && nameOk(value.group) && nameOk(value.node))
    return { type: "node", group: value.group, node: value.node };
  throw clashError("无效的代理控制操作。", 400);
}

function field(text: string, key: string): string {
  return new RegExp("^" + key + ":[ \\t]*([^\\r\\n]*)", "m").exec(text)?.[1]?.trim().replace(/^(['"])(.*)\1$/, "$2") ?? "";
}

async function callCore(socketPath: string, path: string, method = "GET", body?: object, timeout = 2800): Promise<unknown> {
  const data = body && JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path, method, agent: false, signal: AbortSignal.timeout(timeout),
      headers: data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {} }, res => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 2 * 1024 * 1024) res.destroy(new Error("Clash response too large"));
        else chunks.push(chunk);
      });
      res.on("error", reject);
      res.on("end", () => {
        if (res.statusCode === 204) resolve(undefined);
        else if (res.statusCode !== 200) reject(new Error("Clash request failed"));
        else {
          try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
          catch (error) { reject(error); }
        }
      });
    });
    req.on("error", reject);
    req.end(data);
  });
}

function groupList(value: unknown): Group[] {
  const values = (value as { proxies?: Record<string, { type?: unknown; now?: unknown; all?: unknown }> } | null)?.proxies ?? {};
  return Object.entries(values).flatMap(([name, group]) => {
    if (!nameOk(name) || !nameOk(group?.now) || !Array.isArray(group.all)) return [];
    return [{ name, selected: group.now, nodes: group.all.filter(nameOk), selectable: group.type === "Selector" }];
  });
}

class ExternalProfileChange extends Error {}

export class WindowsClash {
  private folder = process.env.APPDATA && join(process.env.APPDATA, "io.github.clash-verge-rev.clash-verge-rev");
  private launch?: Promise<void>;

  constructor(private readonly device: Pick<DeviceTools, "clashInstalled" | "openClash" | "clashProxy" | "clashProfiles" | "clashTray">) {}

  private async findCore(): Promise<{ pipe: string; config: Core } | undefined> {
    if (!this.folder) return;
    const config = await readFile(join(this.folder, "clash-verge.yaml"), "utf8").catch(() => "");
    const raw = field(config, "external-controller-pipe");
    const pipes = pipePattern.test(raw) ? [raw.replace("-sidecar-release-", "-production-"), raw] : [];
    for (const pipe of new Set(pipes)) {
      const info = await callCore(pipe, "/configs").catch(() => undefined) as Core | undefined;
      if (typeof info?.tun?.enable === "boolean" && Number.isInteger(info["mixed-port"])) return { pipe, config: info };
    }
  }

  private async requireCore() {
    const core = await this.findCore();
    if (!core) throw clashError("Clash Verge 内核尚未就绪，请先启动。");
    return core;
  }

  private async systemTarget(port: number, proxy: WindowsProxy): Promise<{ endpoint?: string; reason?: string }> {
    const config = this.folder && await readFile(join(this.folder, "verge.yaml"), "utf8").catch(() => undefined);
    if (!config || port < 1 || port > 65535) return { reason: "无法读取 Clash Verge 的本机代理设置。" };
    const configuredHost = field(config, "proxy_host");
    const host = /^(?:null|~)?$/i.test(configuredHost) ? "127.0.0.1" : configuredHost;
    if (!["127.0.0.1", "localhost"].includes(host)) return { reason: "代理地址须为电脑本机地址。" };
    if (field(config, "enable_proxy_guard") === "true") return { reason: "Clash Verge 已启用代理守卫，请在电脑上调整。" };
    if (!proxy.perUser || proxy.pac || field(config, "proxy_auto_config") === "true")
      return { reason: "PAC 或系统策略正在管理 Windows 代理，请在电脑上调整。" };
    const endpoint = host + ":" + port;
    if (proxy.enabled && !["127.0.0.1:" + port, "localhost:" + port].includes(proxy.server.toLowerCase()))
      return { reason: "Windows 正在使用其他系统代理。" };
    return { endpoint };
  }

  async status(): Promise<Snapshot> {
    const [installed, core] = await Promise.all([this.device.clashInstalled(), this.findCore()]);
    if (!core) return { installed, ready: false, groups: [] };
    const [proxy, groups, profiles] = await Promise.all([this.device.clashProxy(),
      callCore(core.pipe, "/proxies").then(groupList).catch(() => []), this.device.clashProfiles().catch(() => [])]);
    const system = await this.systemTarget(core.config["mixed-port"], proxy);
    const { mode } = core.config;
    return { installed, ready: true, mode: mode === "rule" || mode === "global" || mode === "direct" ? mode : undefined,
      tun: core.config.tun.enable, system: system.endpoint ? proxy.enabled : undefined,
      systemReason: system.reason, groups, profiles };
  }

  open() {
    return this.launch ??= this.start().finally(() => { this.launch = undefined; });
  }

  private async start() {
    if (await this.findCore()) return;
    if (!await this.device.clashInstalled()) throw clashError("电脑上未检测到 Clash Verge。");
    await this.device.openClash();
    for (let attempt = 0; attempt < 20; attempt++) {
      await delay(400);
      if (await this.findCore()) return;
    }
    throw clashError("已尝试启动 Clash Verge，内核暂未就绪，请刷新状态。");
  }

  async before(change: Change): Promise<Previous> {
    const core = await this.requireCore();
    if (change.type === "profile") {
      const profiles = await this.device.clashProfiles();
      const active = profiles.filter(p => p.active);
      if (active.length !== 1 || !profiles.some(p => p.id === change.profile))
        throw clashError("请刷新电脑上的订阅列表，确认当前和目标订阅均可用。");
      return { type: "profile", profile: active[0]!.id };
    }
    if (change.type === "tun") return { type: "tun", enabled: core.config.tun.enable };
    if (change.type === "system") {
      const proxy = await this.device.clashProxy();
      const target = await this.systemTarget(core.config["mixed-port"], proxy);
      if (!target.endpoint) throw clashError(target.reason!);
      return { type: "system", enabled: proxy.enabled, server: proxy.server };
    }
    const group = await this.nodeGroup(core.pipe, change.group, change.node);
    if (!group.nodes.includes(group.selected)) throw clashError("无法确定该策略组原来的节点。");
    return { type: "node", group: group.name, node: group.selected };
  }

  private async nodeGroup(pipe: string, name: string, node: string) {
    const group = groupList(await callCore(pipe, "/proxies")).find(group => group.name === name);
    if (!group?.selectable || !group.nodes.includes(node)) throw clashError("节点已变化，或该策略组无法手动切换。");
    return group;
  }

  async measure(group: unknown, node: unknown) {
    if (!nameOk(group) || !nameOk(node)) throw clashError("无效的节点。", 400);
    const { pipe } = await this.requireCore();
    await this.nodeGroup(pipe, group, node);
    const query = new URLSearchParams({ url: "https://www.gstatic.com/generate_204", timeout: "5000" });
    const result = await callCore(pipe, "/proxies/" + encodeURIComponent(node) + "/delay?" + query, "GET", undefined, 6500)
      .catch(() => undefined) as { delay?: number } | undefined;
    return { delay: Number.isFinite(result?.delay) ? result!.delay : null };
  }

  private async applyDesktop(change: Exclude<Change, { type: "node" }>, restoring: boolean, expected?: string) {
    const target = change.type === "profile" ? change.profile : change.enabled;
    const changed = await this.device.clashTray(change.type, target, expected).catch(() => {
      if (restoring && change.type !== "profile") return false;
      throw clashError("无法操作 Clash Verge 托盘，请确认桌面已登录且菜单可用。");
    });
    // If the tray was already checked, only the OS or runtime needs reconciliation.
    if (!changed && change.type !== "profile") return false;
    const until = Date.now() + 7500;
    do {
      await delay(250);
      const actual = await this.before(change).catch(() => undefined);
      if (actual && matches(change, actual)) return true;
    } while (Date.now() < until);
    throw clashError("Clash Verge 未确认更改。");
  }

  async write(change: Change, before: Previous, restoring = false) {
    if (change.type === "profile" && before.type === "profile") {
      const desired = restoring ? before : change;
      const expected = restoring ? change : before;
      const current = await this.before(desired);
      if (matches(desired, current)) return;
      if (!matches(expected, current)) {
        if (restoring) throw new ExternalProfileChange();
        throw clashError("当前订阅已变化，请刷新。");
      }
      await this.applyDesktop(desired, restoring, expected.profile);
      return;
    }
    if (change.type === "system" && before.type === "system") {
      const current = await this.device.clashProxy();
      const core = await this.findCore();
      const target = core && await this.systemTarget(core.config["mixed-port"], current);
      if (!restoring && !target?.endpoint) throw clashError(target?.reason || "Clash Verge 未就绪。");
      if (restoring && current.enabled && !target?.endpoint && current.server !== before.server)
        throw clashError("系统代理已由其他程序接管，无法自动覆盖。");
      if (!restoring && (before.enabled !== current.enabled || before.server !== current.server))
        throw clashError("系统代理状态已变化，请重新读取。");
      const enabled = restoring ? before.enabled : change.enabled;
      const server = restoring ? before.server : (enabled ? target!.endpoint! : null);
      if (current.enabled === enabled && (server === null || current.server === server)) return;
      if (target?.endpoint && current.enabled !== enabled && await this.applyDesktop({ type: "system", enabled }, restoring)) return;
      const actual = await this.device.clashProxy({ enabled, server, expectedEnabled: current.enabled, expectedServer: current.server });
      if (actual.enabled !== enabled || (server !== null && actual.server !== server)) throw clashError("Windows 未确认代理状态。");
      return;
    }
    const { pipe, config } = await this.requireCore();
    if (change.type === "tun" && before.type === "tun") {
      const enabled = restoring ? before.enabled : change.enabled;
      if (config.tun.enable === enabled) return;
      if (await this.applyDesktop({ type: "tun", enabled }, restoring)) return;
      await callCore(pipe, "/configs", "PATCH", { tun: { enable: enabled } }, 7000);
      if ((await this.requireCore()).config.tun.enable !== enabled) throw clashError("Clash Verge 未确认 TUN 状态。");
    } else if (change.type === "node" && before.type === "node") {
      const node = restoring ? before.node : change.node;
      const group = await this.nodeGroup(pipe, change.group, node);
      if (group.selected === node) return;
      await callCore(pipe, "/proxies/" + encodeURIComponent(group.name), "PUT", { name: node });
      if ((await this.nodeGroup(pipe, group.name, node)).selected !== node) throw clashError("Clash Verge 未确认已选节点。");
    }
  }
}

export class ClashControls {
  private current?: Entry;
  private phase?: Phase;
  private notice?: string;
  private timer?: NodeJS.Timeout;
  private tail = Promise.resolve<unknown>(undefined);

  constructor(private readonly backend: Pick<WindowsClash, "status" | "open" | "before" | "write" | "measure">,
    private readonly file: string) {}

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.tail.then(operation);
    this.tail = next.catch(() => undefined);
    return next;
  }

  async recover() {
    try {
      const entry = JSON.parse(await readFile(this.file, "utf8")) as Entry;
      const change = parseChange(entry.change);
      const before = parseChange(entry.before);
      if (!nameOk(entry.id) || !nameOk(entry.actor) || change.type !== before.type ||
        (entry.before.type === "system" && (typeof entry.before.server !== "string" || entry.before.server.length > 2048)) ||
        (before.type === "node" && (change.type !== "node" || before.group !== change.group))) throw new Error("Invalid recovery record");
      this.current = { ...entry, change };
      this.phase = "restoring";
      this.schedule(0, () => this.restore("电脑配套服务重启，已恢复原代理设置。"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.notice = "无法读取上次代理控制记录，请在电脑上检查代理设置。";
        console.warn("[clash] Could not recover the proxy change");
      }
    }
  }

  async status(): Promise<Snapshot> {
    const snapshot = await this.backend.status();
    return { ...snapshot, pending: this.current && this.phase ? { until: this.current.until, phase: this.phase } : undefined,
      notice: this.notice };
  }

  open() { return this.serial(async () => { this.ensureIdle(); await this.backend.open(); return this.status(); }); }
  measure(group: unknown, node: unknown) { return this.backend.measure(group, node); }

  async begin(body: Record<string, unknown>, actor: Actor) {
    const change = parseChange(body);
    return this.serial(async () => {
      this.ensureIdle();
      const before = await this.backend.before(change);
      if (matches(change, before)) return { unchanged: true as const };
      const entry = { id: randomUUID(), actor: actorKey(actor), before, change, until: Date.now() + expiry };
      const staged = this.file + "." + entry.id;
      try {
        await writeFile(staged, JSON.stringify(entry), { flag: "wx", mode: 0o600, flush: true });
        await rename(staged, this.file);
      } finally { await rm(staged, { force: true }).catch(() => undefined); }
      this.notice = undefined;
      this.current = entry;
      this.phase = "applying";
      this.schedule(300, async () => {
        try {
          await this.backend.write(change, before);
          this.phase = "verifying";
          this.schedule(entry.until - Date.now(), () => this.restore("连接验证超时，电脑已恢复原代理设置。"));
        } catch (error) {
          const reason = error instanceof FileTransferError ? error.message : "切换未能完成。";
          await this.restore(reason + "电脑已恢复原代理设置。");
        }
      });
      return { id: entry.id, until: entry.until };
    });
  }

  verificationState(actor: Actor) {
    if (!this.current || actorKey(actor) !== this.current.actor || this.current.until <= Date.now()) return "expired";
    return this.phase === "verifying" ? "ready" : this.phase === "applying" ? "waiting" : "expired";
  }

  confirm(id: unknown, actor: Actor, alive = () => true) {
    return this.serial(async () => {
      const entry = this.current;
      if (!entry || id !== entry.id || this.verificationState(actor) !== "ready" || !alive()) return "expired";
      const actual = await this.backend.before(entry.change).catch(() => undefined);
      if (!actual || !matches(entry.change, actual) || this.verificationState(actor) !== "ready" || !alive()) return "expired";
      await this.clear();
      this.notice = "连接验证通过，已保留更改。";
      return "confirmed";
    });
  }

  restoreOnShutdown() {
    return this.serial(() => this.restore("电脑配套服务停止，已恢复原代理设置。"));
  }

  private ensureIdle() {
    if (this.current) throw clashError("正在处理上一次代理更改，请稍后重试。");
  }

  private schedule(ms: number, fn: () => Promise<void>) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.serial(fn).catch(() => console.warn("[clash] Proxy recovery failed")); }, Math.max(0, ms));
    this.timer.unref();
  }

  private async clear() {
    await rm(this.file, { force: true });
    clearTimeout(this.timer);
    this.current = undefined;
    this.phase = undefined;
  }

  private async restore(message: string) {
    if (!this.current) return;
    const { change, before } = this.current;
    this.phase = "restoring";
    try {
      await this.backend.write(change, before, true);
      await this.clear();
      this.notice = message;
    } catch (error) {
      if (error instanceof ExternalProfileChange) {
        await this.clear();
        this.notice = "电脑已另选订阅，已保留桌面选择。";
        return;
      }
      this.notice = "电脑暂未能恢复原代理设置，正在重试。";
      this.schedule(5000, () => this.restore(message));
    }
  }
}
