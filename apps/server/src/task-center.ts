import { createHash, randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { asRecord } from "./gateway-values.js";
import { exclusiveStartup, readWorker, workerFiles } from "./shared-registry.js";
import { inspectReleasedService, loadedIds } from "./shared-release.js";
import { SharedRpc } from "./shared-turns.js";
import { publishEndpoint, retireRecovered, sharedDescriptor, type WorkerDescriptor } from "./shared-windows.js";
import { inspectDesktop } from "./switch-desktop.js";
import { inspectedThread, stopTask } from "./worker-tasks.js";
import { HOST_VERSION } from "./config.js";
import { desktopAction } from "./windows-desktop.js";

type Entry = Awaited<ReturnType<typeof workerFiles>>[number];
type Reader = Pick<SharedRpc, "request" | "close" | "ready">;
type Item = Awaited<ReturnType<typeof inspectedThread>>;
type Service = { entry: Entry; endpoint: WorkerDescriptor; connected: boolean; legacy: boolean };
type Desktop = Pick<Awaited<ReturnType<typeof inspectDesktop>>, "kind" | "server"> & { identity?: string };
type Row = {
  key: string; title: string; state: string; source: string; detail: string; advice: string;
  active: boolean; canStop: boolean; canRelease: boolean; canReconnect: boolean; since: number;
  canOpen?: boolean; canSteer?: boolean;
};
export type CenterIO = {
  inspect(): Promise<Desktop>;
  navigate?(threadId: string, desktopIdentity: string): Promise<void>;
  list: typeof workerFiles;
  worker: (entry: Entry) => Promise<WorkerDescriptor | undefined>;
  current: typeof sharedDescriptor;
  open: (endpoint: WorkerDescriptor) => Promise<Reader>;
  wait: (ms: number) => Promise<void>;
  release: (entry: Entry, endpoint: WorkerDescriptor) => Promise<boolean>;
};

export const localCenterIO: CenterIO = {
  async navigate(threadId, desktopIdentity) { await desktopAction({ action: "open", threadId, desktopIdentity }); },
  inspect: inspectDesktop, list: workerFiles, worker: readWorker, current: sharedDescriptor,
  open: SharedRpc.open, wait: delay,
  async release(entry, endpoint) {
    // No lock file or desktop is touched. Register this short-lived local
    // manager so the existing handle-pinned retirement checks also apply.
    const record = { ...endpoint, manager: process.pid, recoverable: undefined };
    await publishEndpoint(entry.file, record, entry.pid);
    if (!await retireRecovered(entry.file, record)) return false;
    await unlink(entry.file).catch(() => {}); // only the private record of the proven exit
    return true;
  },
};

function key(d: WorkerDescriptor, item?: Item, desktopIdentity?: string) {
  return createHash("sha256").update(JSON.stringify([d.instance, d.pid, d.port, d.workerBirth,
    item?.threadId, item?.turnId, desktopIdentity])).digest("hex");
}
function same(a: WorkerDescriptor | undefined, b: WorkerDescriptor): a is WorkerDescriptor {
  return !!a && key(a) === key(b) && a.token === b.token;
}
async function checkedReader(io: CenterIO, d: WorkerDescriptor) {
  const rpc = await io.open(d);
  try {
    const result = asRecord(await rpc.request("server/diagnostics", {}));
    if (!rpc.ready || asRecord(result?.process)?.id !== d.pid) throw new Error("Service changed");
    return rpc;
  } catch (e) { rpc.close(); throw e; }
}

async function discover(file: string, io: CenterIO) {
  const [desktop, entries] = await Promise.all([io.inspect().catch((): Desktop => ({ kind: "unknown", server: 0 })), io.list(file)]);
  const shared = desktop.kind === "shared" || desktop.kind === "cockpit";
  const current = shared ? await io.current(file).catch(() => undefined) : undefined;
  let incomplete = shared && (!current || current.pid !== desktop.server);
  const services: Service[] = [];
  // Stale descriptors do not count as work. Limit parallel PowerShell processes.
  for (let offset = 0; offset < entries.length; offset += 3) {
    const batch = entries.slice(offset, offset + 3);
    const results = await Promise.allSettled(batch.map(entry => io.worker(entry)));
    results.forEach((r, i) => {
      if (r.status === "rejected") { incomplete = true; return; }
      if (!r.value) return;
      const connected = r.value.pid === desktop.server && same(current, r.value);
      services.push({ entry: batch[i], endpoint: r.value, connected, legacy: false });
    });
  }
  if (current && current.pid === desktop.server && !services.some(s => s.connected)) {
    if (current.instance) incomplete = true;
    else services.push({ entry: { file, instance: "", pid: current.pid }, endpoint: current, connected: true, legacy: true });
  }
  return { desktop, services, incomplete };
}

async function inspectService(io: CenterIO, service: Service) {
  const { endpoint } = service;
  const rpc = await checkedReader(io, endpoint);
  try {
    const ids = await loadedIds(rpc);
    if (!ids || ids.length > 4096) throw new Error("Incomplete inventory");
    const items: Item[] = [];
    let incomplete = false;
    for (let n = 0; n < ids.length; n += 6) {
      const group = await Promise.allSettled(ids.slice(n, n + 6).map(id => inspectedThread(rpc, id)));
      for (const item of group) {
        if (item.status !== "fulfilled") { incomplete = true; continue; }
        if (item.value.active && !item.value.turnId) incomplete = true;
        items.push(item.value);
      }
    }
    if (!rpc.ready) throw new Error("Disconnected");
    return { items, incomplete };
  } finally { rpc.close(); }
}

async function idleSample(io: CenterIO, service: Service) {
  const d = await io.worker(service.entry);
  if (!same(d, service.endpoint) || !d.recoverable || !d.workerBirth || !d.instance || d.manager !== service.endpoint.manager) return;
  const rpc = await checkedReader(io, d);
  try {
    const scan = await inspectReleasedService(rpc, d.pid, true);
    if (rpc.ready && "stamp" in scan && !scan.detached) return scan.stamp;
  } finally { rpc.close(); }
}

// Both entry points must use the same read-only checks. The companion has
// no right to stop or release a shared writer in order to satisfy this guard.
export async function idleForRollback(file: string, io: CenterIO = localCenterIO) {
  const { desktop, services, incomplete } = await discover(file, io);
  if (incomplete || !["absent", "normal", "shared", "cockpit"].includes(desktop.kind)) return false;
  for (const service of services) {
    const rpc = await checkedReader(io, service.endpoint);
    try {
      const scan = await inspectReleasedService(rpc, service.endpoint.pid, true);
      if (!rpc.ready || !("stamp" in scan) || scan.detached) return false;
    } finally { rpc.close(); }
  }
  const final = await discover(file, io);
  return !final.incomplete && desktop.identity === final.desktop.identity && desktop.kind === final.desktop.kind &&
    desktop.server === final.desktop.server && services.length === final.services.length &&
    services.every(old => final.services.some(row => same(old.endpoint, row.endpoint)));
}

export async function releaseIdleOrphan(file: string, service: Service, io: CenterIO = localCenterIO) {
  if (service.connected || service.legacy || !service.endpoint.recoverable) return false;
  const first = await idleSample(io, service);
  if (!first) return false;
  await io.wait(3000);
  return exclusiveStartup(file, async () => {
    if ((await io.inspect()).kind !== "absent" || await idleSample(io, service) !== first) return false;
    const final = await io.worker(service.entry);
    if (!same(final, service.endpoint) || !final.recoverable || final.manager !== service.endpoint.manager) return false;
    return io.release(service.entry, final);
  });
}

const desktopNames: Record<Desktop["kind"], string> = {
  shared: "共享桌面", cockpit: "Cockpit 共享", normal: "普通桌面", multiple: "多个窗口",
  starting: "桌面启动中", absent: "未开桌面", unknown: "待核实", changed: "窗口已变更", closed: "已关闭", pending: "待确认",
};
const notices: Partial<Record<Desktop["kind"], string>> = {
  normal: "普通窗口由 Codex 管理。请在原窗口操作，随行台不会接管或关闭它。",
  multiple: "检测到多个桌面实例。请先在电脑上核实，不会自动关闭任何窗口。",
  unknown: "无法核实桌面连接。请在原窗口确认，或稍后刷新。",
  starting: "桌面正在启动，等待窗口就绪后再刷新。",
};
const changed = { ok: false, message: "任务或窗口状态已变，未执行操作。请刷新核对。" };

// A desktop action is valid only for the same displayed writer, window and
// turn. Do not resume, cold-start, enqueue, or automatically retry a mutation.
async function useWindow(file: string, io: CenterIO, desktop: Desktop, service: Service,
  item: Item, guide?: string) {
  if (!desktop.identity || !service.connected) return changed;
  const now = await io.inspect();
  if (now.kind !== desktop.kind || now.identity !== desktop.identity || now.server !== service.endpoint.pid) return changed;
  const current = await io.current(file);
  if (!same(current, service.endpoint)) return changed;
  const rpc = await checkedReader(io, current);
  try {
    const ids = await loadedIds(rpc);
    if (!ids?.includes(item.threadId)) return changed;
    const fresh = await inspectedThread(rpc, item.threadId);
    if (fresh.turnId !== item.turnId || fresh.active !== item.active || fresh.phase !== item.phase || !rpc.ready
        || !same(await io.current(file), current)) return changed;
    if (guide === undefined) {
      if (!io.navigate) return changed;
      try { await io.navigate(item.threadId, desktop.identity); }
      catch { return { ok: false, message: "原窗口未确认打开。请在 Codex 中核对，未发送新消息。" }; }
      return { ok: true, message: "原窗口已确认打开这段对话。" };
    }
    if (!fresh.turnId || fresh.phase !== "执行中") return changed;
    const result = await rpc.request("turn/steer", {
      threadId: item.threadId, expectedTurnId: fresh.turnId,
      clientUserMessageId: randomUUID(), input: [{ type: "text", text: guide, text_elements: [] }],
    }).catch(() => undefined);
    if (asRecord(result)?.turnId !== fresh.turnId)
      return { ok: false, message: "未收到匹配的引导回执，请先核对原对话。不会自动重发。" };
    return { ok: true, message: "原服务已确认收到当前轮次的引导。" };
  } finally { rpc.close(); }
}

export async function taskCenter(file: string, request: unknown, io: CenterIO = localCenterIO) {
  const query = asRecord(request);
  const action = query?.action;
  if (!query || typeof action !== "string" || !["list", "reconnect", "stop", "release", "open", "steer"].includes(action)
    || (action !== "list" && (typeof query.key !== "string" || !/^[0-9a-f]{64}$/.test(query.key))))
    throw new Error("Invalid local request");
  const guide = typeof query.text === "string" ? query.text.trim() : "";
  if (action === "steer" && (!guide || guide.length > 4000 || guide.includes("\0"))) throw new Error("Invalid steering text");
  const { desktop, services, incomplete: partial } = await discover(file, io);
  let incomplete = partial;
  const rows: Row[] = [];
  let running = 0, loaded = 0;
  for (const service of services) {
    const { entry, endpoint: d, legacy, connected } = service;
    const result = await inspectService(io, service).catch(() => undefined);
    if (!result || result.incomplete) incomplete = true;
    const items = result?.items ?? [];
    const active = items.filter(item => item.active);
    const canReconnect = !!(result && !partial && desktop.kind === "absent" && d.instance && d.profile && d.account && !legacy);
    const canRelease = !!(canReconnect && d.recoverable && !result?.incomplete && !active.length &&
      items.every(item => item.phase === "空闲") && await idleSample(io, service).catch(() => undefined));
    const source = (legacy ? "旧版窗口" : connected ? "当前窗口" : d.recoverable ? "启动器离线" : "后台服务") + "  ·  PID " + entry.pid;
    const advice = !result ? "无法核对服务状态。请保留现场，稍后刷新。"
      : legacy ? "旧版窗口不支持重连。当前任务结束后，通过共享入口正常重开即可升级。"
      : connected ? "当前桌面持有这段对话。可直接回到原窗口操作。"
      : canRelease ? "原启动器已退出。释放前会再次核对空闲状态，不会删除对话或锁文件。"
      : canReconnect ? "请使用启动时的账号和配置。只连接原服务，核对失败时不会新建服务。"
      : d.recoverable ? "启动器已退出。请先保留任务，待原账号和桌面状态可核实后再重连。"
      : "请用原账号接回。窗口关闭后，服务会在确认没有待办、终端和活动轮次时自动释放。";
    if (query.key === key(d)) {
      if (action === "reconnect" && canReconnect) return { ok: true, instance: d.instance };
      if (action === "release" && canRelease)
        return await releaseIdleOrphan(file, service, io) ? { ok: true, message: "已释放选中的空闲服务。对话历史已保留。" } : changed;
    }
    loaded += items.length;
    running += active.length;
    rows.push({ key: key(d), title: source, source: connected ? desktopNames[desktop.kind] : "后台",
      detail: items.length + " 个已加载对话  ·  " + active.length + " 个运行中",
      state: !result || result.incomplete ? "待核实" : active.length ? "使用中" : canRelease ? "可释放" : connected ? "已连接" : "待复核",
      advice, active: false, canStop: false, canRelease, canReconnect, since: 0 });
    for (const item of items) {
      const target = key(d, item, connected ? desktop.identity : undefined);
      const canUse = !!(connected && !partial && !result?.incomplete && desktop.identity &&
        /^\d+-\d{18,19}(?:-\d+-\d+)?$/.test(desktop.identity) && item.phase !== "待核实");
      const canOpen = canUse && !!io.navigate && !item.child;
      const canSteer = canUse && !!item.turnId && item.phase === "执行中";
      if (target === query.key && (action === "open" && canOpen || action === "steer" && canSteer))
        return useWindow(file, io, desktop, service, item, action === "steer" ? guide : undefined);
      if (action === "stop" && target === query.key && item.active && item.turnId) {
        const now = legacy ? await io.current(file) : await io.worker(entry);
        if (!same(now, d)) return changed;
        const stopped = await stopTask({ ...entry, ...item }, async () => checkedReader(io, now));
        return stopped ? { ok: true, message: "电脑已收到停止请求，请核对刷新后的轮次状态。" } : changed;
      }
      rows.push({ key: target, title: item.title, state: item.phase, source,
        detail: (item.child ? "子对话" : "对话") + "  ·  " + item.threadId.slice(0, 8),
        advice: item.active ? advice : "已加载的对话可能在其他窗口显示为占用。" + advice,
        active: item.active, canStop: !!item.turnId, canOpen, canSteer, canReconnect: false, canRelease: false, since: item.since });
    }
  }
  if (action !== "list") return changed;
  const notice = incomplete ? "部分服务尚未核实，列表可能不完整。不会根据缺失信息释放任务。"
    : notices[desktop.kind] ?? (services.some(s => s.legacy) ? "当前为旧版共享窗口。可核对并停止已确认的轮次，下次正常启动后支持重连。" : "");
  return { ok: true, version: HOST_VERSION, desktop: desktopNames[desktop.kind], running, loaded, services: services.length,
    incomplete, notice, rows: rows.sort((a, b) => Number(b.active) - Number(a.active)) };
}
