import { createHash } from "node:crypto";
import type { ExperimentInventory, ExperimentItem, ExperimentOperation, ExperimentReceipt, ExperimentRequest, ExperimentSource } from "@codex-mobile/protocol";
import { asRecord } from "./gateway-values.js";
import { describeRun } from "./experiment-catalog.js";
import { experimentSources } from "./experiment-sources.js";

const verbs = { hold: "暂停后续", allow: "允许后续", pause: "暂停实验", resume: "继续实验", end: "结束实验" };
const states: Record<string, string> = {
  running: "运行中", paused: "已暂停", waiting: "调度已暂停", completed: "已完成", ended: "已结束",
  failed: "异常结束", lost: "原进程已退出", unverified: "待核实", stale: "状态过期", gone: "原进程已退出",
  externalPaused: "外部暂停", mixed: "部分暂停", observed: "仅观察",
};
const observed = ["externalPaused", "mixed", "observed", "gone", "unverified"];
const terminal = ["completed", "ended", "failed", "lost", "gone"];
const clean = (s: unknown, n: number) => typeof s === "string" ? s.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim().slice(0, n) : "";
const count = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : 0;
const valid = (id: unknown): id is string => typeof id === "string" && /^[0-9a-f]{32}$/.test(id);
const target = (id: unknown): id is string => typeof id === "string" && /^[0-9a-f]{64}$/.test(id);
const operation = (op: unknown): op is ExperimentOperation => typeof op === "string" && Object.hasOwn(verbs, op);

function duration(seconds: number) {
  if (seconds < 60) return seconds + " 秒";
  const min = Math.floor(seconds / 60);
  return min < 60 ? min + " 分 " + seconds % 60 + " 秒" : Math.floor(min / 60) + " 时 " + min % 60 + " 分";
}

function resources(r: Record<string, unknown>, external: boolean) {
  const result: string[] = [];
  if (r.elapsed === count(r.elapsed)) result.push((external ? "最长存续 " : "已历时 ") + duration(count(r.elapsed)));
  if (r.cpu === count(r.cpu) && r.resident === count(r.resident)) {
    result.push("累计 CPU " + duration(count(r.cpu)), "驻留内存 " + r.resident + " MiB");
  }
  return result.join("  ·  ") || undefined;
}

export function parseExperimentRequest(body: unknown): ExperimentRequest | undefined {
  const r = asRecord(body);
  if (!r || (r.source !== "remote" && r.source !== "local" && r.source !== "fleet")) return;
  if (r.op === "list") return Object.keys(r).length === 2 ? { op: "list", source: r.source } : undefined;
  if (r.source === "fleet" || !operation(r.op) || !valid(r.id) || !target(r.target) || r.confirmed !== true ||
     Object.keys(r).some(k => !["op", "source", "id", "target", "confirmed", "endConfirmation"].includes(k))) return;
  if (r.op === "end" && r.endConfirmation !== "结束") return;
  return { source: r.source, op: r.op, id: r.id, target: r.target, confirmed: true };
}

const units: Record<string, string> = {
  step: "步", epoch: "轮", episode: "回合", round: "轮", trial: "次", batch: "批",
  sample: "个样本", frame: "帧", update: "次更新", percent: "%", task: "项",
};

function detectedItem(r: Record<string, unknown>, source: "local" | "remote"): ExperimentItem | undefined {
  if (!valid(r.id) || typeof r.state !== "string" || !observed.includes(r.state) || r.state === "gone") return;
  const counter = asRecord(r.counter);
  const unit = typeof counter?.unit === "string" && Object.hasOwn(units, counter.unit) ? units[counter.unit] : undefined;
  const current = count(counter?.value), total = count(counter?.total), at = count(counter?.at);
  const measured = unit && current === counter?.value && total === counter?.total &&
    (!total || current <= total) && (unit !== "%" || total === 100) && at > 0 && at < 4e9;
  const steps = measured ? unit === "%" ? current + "%" : current + (total ? " / " + total : "") + " " + unit
    : "暂无进度记录";
  const phases: Record<string, string> = {
    collect: "采集", committed: "已写入", post_check: "复核", drain: "等待收尾", combine: "汇总", train: "训练", eval: "评估",
  };
  const phase = typeof counter?.phase === "string" && Object.hasOwn(phases, counter.phase) ? phases[counter.phase] : "";
  const verified = count(counter?.verified);
  const progressNote = measured ? [phase, unit === "步" && verified === counter?.verified && verified <= current
    ? "已核验 " + verified + " 步" : ""].filter(Boolean).join(" · ") || undefined : undefined;
  const processes = count(r.present);
  const recent = measured && at * 1000 <= Date.now() && at * 1000 > Date.now() - 120_000;
  const badge = r.state === "observed" ? (recent ? "进度更新中" : "已启动")
    : r.state === "externalPaused" ? "已暂停" : states[r.state];
  return {
    id: r.id, source, kind: "detected", title: clean(r.label, 70) || "实验", project: clean(r.project, 42) || "自动识别",
    state: r.state, badge, active: true, held: false, actions: [],
    progressUnit: measured ? unit : undefined, progressNote, current: measured ? current : 0, total: measured ? total : 0,
    at: measured ? at : undefined, detail: progressNote ? steps + " · " + progressNote : steps,
    resources: [processes ? processes + " 个进程" : "", resources(r, true)].filter(Boolean).join("  ·  "),
    advice: measured ? "自动识别，只读。进度来自最近写入的记录。" : "自动识别，只读。没有可核实的进度记录。",
  };
}

function mapItem(value: unknown, source: "local" | "remote"): ExperimentItem | undefined {
  const r = asRecord(value);
  if (r?.kind === "detected") return detectedItem(r, source);
  if (!r || !valid(r.id) || typeof r.state !== "string" || !Object.hasOwn(states, r.state)
      || (r.kind !== "observed" && r.kind !== "cooperative")) return;
  const external = r.kind === "observed";
  if (external && !observed.includes(r.state)) return;
  const current = count(r.current), total = count(r.total), group = count(r.group);
  const held = r.held === true;
  const pending = operation(r.pending) ? verbs[r.pending] : r.pending === "expired" ? "已过期" : undefined;
  const active = !terminal.includes(r.state);
  const editable = !external && ["running", "paused", "waiting"].includes(r.state) && !pending && target(r.target);
  const actions = editable && Array.isArray(r.actions)
    ? [...new Set(r.actions.filter(operation))].filter(op => op === "end" ||
      (op === "pause" && r.state === "running") || (op === "resume" && r.state === "paused") ||
      (op === "hold" && !held) || (op === "allow" && held)) : [];
  const result = r.result === "checkpoint_changed" ? "检查点已变化，未恢复。请先在原机核实文件。"
    : r.result === "checkpoint_missing" ? "无法核实检查点，实验未暂停。"
    : r.result === "expired" ? "上次请求已过期。请核对状态后重新选择。" : "";
  let detail = [group ? "第 " + group + " 组" : "", total ? current + " / " + total + " 步" : "",
    active && held && r.state !== "waiting" ? "后续已暂停" : ""].filter(Boolean).join("  ·  ") || "安全点同步";
  let advice = pending ? pending === "已过期" ? "请求已过期，等待原进程核对。"
    : "已请求「" + pending + "」，等待原实验在安全点确认。"
    : result || (r.state === "paused" ? (r.checkpoint === "file" ? "恢复前会复核检查点文件及原进程。" : "保留原进程内的安全点，仅可继续这次运行。")
    : r.state === "waiting" ? "当前组已完成，后续实验组暂停等待。"
    : !active ? "已收口，不能从这里重新启动。"
    : !editable ? "没有当前安全点的有效回执，请回到原机核对。"
    : "可在下一个安全点暂停当前实验，或只暂停后续实验组。");
  if (external) {
    const present = count(r.present);
    detail = "挂起 " + current + "  ·  在场 " + present + "  ·  原登记 " + total;
    advice = "仅核对原登记进程，随行台不会接管、恢复或结束它们。"
      + (r.state === "unverified" ? "部分进程身份或状态不明。" : present !== total ? "部分原进程已不在场。" : "");
  }
  return { source, id: r.id, kind: r.kind, project: clean(r.project, 42) || "未命名项目", title: clean(r.label, 70) || "实验",
    state: r.state, badge: pending ? "待回执" : states[r.state], active, detail, advice, current, total, held,
    pending, actions, target: actions.length && target(r.target) ? r.target : undefined, at: count(r.at) || undefined,
    resources: resources(r, external), checkpointAt: external ? undefined : count(r.checkpointAt) || undefined,
    ...(!external && valid(r.receipt) ? { receipt: r.receipt, applied: r.result === "applied" } : {}) };
}

// Read the scheduler's own report. A campaign stop is terminal, so never
// translate an experiment pause or resume into an AI-Research command.
const phases: Record<string, string> = { closed: "已收口", cancelled: "已停止", finished: "已完成",
  paused: "调度暂停", budget: "预算止步", blocked: "已阻塞", pending: "待核实", review: "复核中",
  running: "调度中", handoff: "交接中", successor: "后继准备", active: "运行中", resource_wait: "资源等待" };
function fleetItem(v: unknown): ExperimentItem | undefined {
  const data = asRecord(v);
  if (!data || typeof data.project !== "string" || typeof data.job !== "string" || typeof data.registry !== "string") return;
  const phase = clean(data.phase, 32);
  const state = Object.hasOwn(phases, phase) ? phase : "pending";
  const current = count(data.collected), total = count(data.required);
  const at = Date.parse(clean(data.event_at, 45));
  const id = createHash("sha256").update(JSON.stringify([data.registry, data.job])).digest("hex").slice(0, 32);
  return { id, kind: "fleet", source: "fleet", project: clean(data.project, 28).toUpperCase(),
    title: (data.registry === "main" ? "主登记" : "分支 " + clean(data.registry, 20)) + "  ·  " + id.slice(0, 6),
    state, badge: phases[state], current, total, held: state === "paused", actions: [],
    active: !["closed", "cancelled", "finished", "budget", "blocked"].includes(state),
    at: Number.isFinite(at) ? Math.floor(at / 1000) : undefined,
    detail: [count(data.round) ? "第 " + count(data.round) + " 轮" : "", total ? "已收 " + current + " / " + total : ""].filter(Boolean).join("  ·  ") || "调度登记",
    advice: "科研系统的原登记只读。调度状态与实际进程分开核对，结束对话不会自动结束实验。" };
}

const unconfirmed = "尚未确认请求结果，请刷新原实验核对。不会自动重试。";
export class Experiments {
  private loading = new Map<ExperimentSource, Promise<ExperimentInventory>>();
  private submitting = new Set<string>();
  constructor(private readonly platform = experimentSources) {}

  async handle(value: unknown): Promise<ExperimentInventory | ExperimentReceipt> {
    const request = parseExperimentRequest(value);
    if (!request) return { ok: false, message: "请核实实验、操作和确认信息。" };
    const { source, op } = request;
    if (op === "list") {
      const existing = this.loading.get(source);
      if (existing) return existing;
      const result = this.list(source).finally(() => {
        if (this.loading.get(source) === result) this.loading.delete(source);
      });
      this.loading.set(source, result);
      return result;
    }
    const token = source + request.id;
    if (this.submitting.has(token)) return { ok: false, message: "本次操作正在提交，请勿重复操作。" };
    if (!this.platform.configured) return { ok: false, message: "需要在已配置的 Windows 主机上操作。" };
    this.submitting.add(token);
    try {
      const config = await this.platform.readConfig();
      if ((source === "remote" && !config.remote) || config.observed.some(group => group.id === request.id))
        return { ok: false, message: "该实验仅供观察，无法控制。" };
      const response = asRecord(await this.platform.request(source, request, config));
      if (response?.ok !== true || !valid(response.receipt))
        return { ok: false, message: response?.code === "changed" || response?.code === "busy"
          ? "状态已变化或已有待处理操作，请刷新后核实。" : unconfirmed };
      return { ok: true, receipt: response.receipt,
        message: "已请求「" + verbs[op] + "」。等待安全点回执，" + (op === "resume" || op === "allow" ? "45 秒" : "10 分钟") + "内有效。" };
    } catch { return { ok: false, message: unconfirmed }; }
    finally { this.loading.delete(source); this.submitting.delete(token); }
  }

  private async list(source: ExperimentSource): Promise<ExperimentInventory> {
    const unavailable = (message: string): ExperimentInventory =>
      ({ ok: true, source, available: false, incomplete: true, rows: [], checkedAt: Date.now(), message });
    if (!this.platform.configured) return unavailable("需要在 Windows 配套服务上读取。");
    try {
      const config = await this.platform.readConfig();
      if (source === "remote" && !config.remote) return unavailable("尚未在电脑上指定远端实验主机。");
      if (source === "fleet" && !config.fleet) return unavailable("尚未在电脑上连接科研调度。");
      const data = asRecord(await this.platform.request(source, { source, op: "list" }, config));
      const raw = source === "fleet" ? data?.slots : data?.rows;
      if (!data || !Array.isArray(raw) || (source !== "fleet" && data.ok !== true)) return unavailable("未收到有效状态，请稍后重试。");
      const catalog = source === "fleet" ? undefined : await this.platform.readCatalog();
      const rows: ExperimentItem[] = [];
      const seen = new Set<string>();
      let incomplete = data.incomplete === true || raw.length > 150 || !!(Array.isArray(data.issues) && data.issues.length);
      for (const value of raw.slice(0, 150)) {
        const item = source === "fleet" ? fleetItem(value) : mapItem(value, source);
        if (!item || seen.has(item.id)) { incomplete = true; continue; }
        describeRun(item, catalog);
        rows.push(item);
        seen.add(item.id);
      }
      // Keep independent runs distinguishable even when the launcher reuses a label.
      const titles = new Map<string, ExperimentItem[]>();
      for (const row of rows) if (row.kind === "detected") {
        const key = JSON.stringify([row.project, row.title]);
        const group = titles.get(key) ?? [];
        group.push(row);
        titles.set(key, group);
      }
      for (const group of titles.values()) if (group.length > 1)
        for (const item of group) {
          const suffix = " · " + item.id.slice(0, 6);
          item.title += suffix;
          if (item.displayTitle) item.displayTitle += suffix;
        }
      if (incomplete) for (const item of rows) { item.actions = []; delete item.target; }
      const discovery = source !== "fleet" &&
        (data.discovery === "ok" || data.discovery === "partial" || data.discovery === "unavailable")
        ? data.discovery : undefined;
      return { ok: true, source, rows, checkedAt: Date.now(), available: true, incomplete, discovery,
        message: incomplete ? "部分记录无法核实，暂不提供操作。"
          : discovery === "unavailable" ? "暂时无法自动识别实验，仅显示已有登记。"
          : discovery === "partial" ? "部分实验无法识别，列表可能不完整。"
          : count(data.omitted) ? "已省略 " + count(data.omitted) + " 条较早的结束记录。" : "" };
    } catch {
      return unavailable(source === "fleet" ? "科研登记暂不可用，请检查本机入口及版本。"
        : source === "remote" ? "远端暂未连接，实验状态未知。" : "本机实验状态未核实，请检查本机配置。");
    }
  }
}
