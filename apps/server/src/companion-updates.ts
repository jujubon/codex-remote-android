import { access, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { HOST_VERSION } from "./config.js";
import { FileTransferError } from "./file-transfer.js";

type UpdateState = {
  version: string;
  rollbackFrom?: string;
  stage: "pending" | "downloading" | "switching" | "completed" | "failed" | "cancelled";
  attemptId?: string;
  failure?: 'metadata' | 'download' | 'integrity' | 'extract' | 'activation';
  downloadedBytes?: number;
  totalBytes?: number;
};
const versionPattern = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
const attemptPattern = /^[0-9a-f]{32}$/;
const staleAttempt = () => new FileTransferError("INVALID_ARGUMENT", "这次更新已结束或正在安装，请刷新更新状态。", 409);
const isUpdating = (state?: UpdateState): state is UpdateState =>
  Boolean(state && ["pending", "downloading", "switching"].includes(state.stage));

const rollback = { from: "2.23.0", target: "2.22.5" };

async function supportsCancellation(path: string, reverting = false) {
  // Older lifecycle scripts switch without taking the per-attempt gate.
  try {
    const settings = JSON.parse((await readFile(join(dirname(path), "settings.json"), "utf8")).replace(/^\uFEFF/, ""));
    const script = await readFile(join(dirname(settings.companion), "Update-Companion.ps1"), "utf8");
    return settings.enabled === true && script.includes("# RoveDock update gate v1")
      && (!reverting || script.includes("# RoveDock rollback " + rollback.from + " to " + rollback.target));
  } catch { return false; }
}

async function writeMarker(path: string, state: UpdateState) {
  const temporary = path + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temporary, JSON.stringify(state), { flag: "wx" });
    await renameWhenWritable(temporary, path);
  } finally { await unlink(temporary).catch(() => undefined); }
}

// Win32 FileShare.Read excludes both renames while a progress write is
// committing. The updater moves the same source to .install before extraction.
async function renameWhenWritable(source: string, target: string) {
  for (let i = 0; ; i++) {
    try { await rename(source, target); return; }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (i >= 30 || !["EPERM", "EBUSY", "EACCES"].includes(code ?? "")) throw error;
      await sleep(25);
    }
  }
}

const lifecyclePath = () => process.platform === "win32" && process.env.CMR_LIFECYCLE_UPDATES === "1" && process.env.LOCALAPPDATA
  ? join(process.env.LOCALAPPDATA, "CodexMobileRemote", "DesktopLifecycle", "update.json") : undefined;

export class CompanionUpdates {
  private accepting = false;
  private timer?: NodeJS.Timeout;

  constructor(private readonly pause: () => boolean, private readonly resume: () => void,
    private readonly path = lifecyclePath(), private readonly rollbackIdle?: () => Promise<boolean>) {}

  get supported(): boolean { return this.path !== undefined; }

  get rollbackTarget() { return this.supported && HOST_VERSION === rollback.from ? rollback.target : undefined; }

  async restoreGuard(): Promise<void> {
    const state = await this.status();
    if (isUpdating(state) && this.pause()) this.monitor();
    // Repair a crash after the cancellation claim but before persisting the
    // terminal marker. Otherwise the legacy watcher wakes up every 3 seconds.
    if (this.path && state?.stage === "cancelled") {
      const prior = JSON.parse((await readFile(this.path, "utf8")).replace(/^\uFEFF/, ""));
      if (typeof prior.attemptId === "string" && attemptPattern.test(prior.attemptId)) {
        await writeMarker(this.path, state);
        await unlink(this.path + "." + prior.attemptId + ".cancelled").catch(() => undefined);
      }
    }
  }

  async status(owner = true): Promise<UpdateState | undefined> {
    if (!this.path) return;
    const content = await readFile(this.path, "utf8").catch(error => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (!content) return;
    const { version, stage, downloadedBytes, totalBytes, failure, attemptId } = JSON.parse(content.replace(/^\uFEFF/, "")) as UpdateState;
    const state: UpdateState = { version, stage };
    if ((stage === "pending" || stage === "downloading") && typeof attemptId === "string" && attemptPattern.test(attemptId)) {
      const gate = this.path + "." + attemptId;
      if (await access(gate).then(() => true, () => false)) {
        if (owner) state.attemptId = attemptId;
      } else if (await access(gate + ".cancelled").then(() => true, () => false)) {
        // A crash between taking the gate and replacing the marker cannot
        // change the result. The updater has already lost the right to switch.
        return { version, stage: "cancelled" };
      } else {
        // The previous attempt may have finished and removed its gate while
        // this poll was in flight. Never report the next attempt as switching.
        if (!await access(gate + ".install").then(() => true, () => false)
            && await readFile(this.path, "utf8") !== content) return this.status(owner);
        return { version, stage: "switching" };
      }
    }
    if (stage === 'failed' && failure && ['metadata', 'download', 'integrity', 'extract', 'activation'].includes(failure))
      return { version, stage, failure };
    if (stage !== "downloading" || typeof downloadedBytes !== "number" || typeof totalBytes !== "number" ||
        !Number.isSafeInteger(downloadedBytes) || !Number.isSafeInteger(totalBytes) ||
        downloadedBytes < 0 || totalBytes <= 0 || downloadedBytes > totalBytes) return state;
    return { ...state, downloadedBytes, totalBytes };
  }

  start(version: unknown, cancellable = false) { return this.begin(version, cancellable, false); }

  async rollback(from: unknown, version: unknown, confirmed: unknown) {
    if (confirmed !== true || from !== HOST_VERSION || !this.rollbackTarget || version !== this.rollbackTarget)
      throw new FileTransferError("INVALID_ARGUMENT", "请重新核对当前版本和回退目标，再确认回退。", 409);
    return this.begin(version, true, true);
  }

  private async begin(version: unknown, cancellable: boolean, reverting: boolean): Promise<UpdateState> {
    const path = this.path;
    if (!path) throw new FileTransferError("INVALID_ARGUMENT", "此电脑需要先安装支持手机更新的 Windows 配套服务。", 409);
    if (typeof version !== "string" || !versionPattern.test(version))
      throw new FileTransferError("INVALID_ARGUMENT", "无效的发布版本。", 400);
    const current = HOST_VERSION.split(".").map(Number);
    const target = version.split(".").map(Number);
    if (!reverting && (target[0]! - current[0]! || target[1]! - current[1]! || target[2]! - current[2]!) <= 0)
      throw new FileTransferError("INVALID_ARGUMENT", "电脑配套服务已达到该版本。", 409);
    if (this.accepting) throw new FileTransferError("INVALID_ARGUMENT", "电脑正在接受更新请求，请稍候。", 409);
    this.accepting = true;
    try {
      const previous = await this.status();
      if (isUpdating(previous)) {
        // A legacy local installer also calls /start, then writes switching
        // directly. It must never adopt a cancellable phone request.
        if (!reverting && previous.version === version && (!previous.attemptId || cancellable)) return previous;
        throw new FileTransferError("INVALID_ARGUMENT", "电脑正在安装另一版本。", 409);
      }
      const attemptId = cancellable && await supportsCancellation(path, reverting) ? randomUUID().replaceAll("-", "") : undefined;
      if (reverting && !attemptId) throw new FileTransferError("INVALID_ARGUMENT", "当前电脑更新程序不支持安全回退。", 409);
      if (reverting && this.rollbackIdle) {
        const deadline = new AbortController();
        try {
          const idle = await Promise.race([
            this.rollbackIdle().catch(() => false),
            sleep(12_000, false, { signal: deadline.signal, ref: false }),
          ]);
          if (!idle) throw new FileTransferError("INVALID_ARGUMENT", "共享桌面仍有任务或状态未核实，请先到任务中心查看。", 409);
        } finally { deadline.abort(); }
      }
      if (!this.pause()) throw new FileTransferError("INVALID_ARGUMENT", "电脑还有任务正在运行，请等本轮结束再更新。", 409);
      const state: UpdateState = { version, stage: "pending" };
      if (reverting) state.rollbackFrom = HOST_VERSION;
      try {
        if (attemptId) {
          await writeFile(path + "." + attemptId, "", { flag: "wx" });
          state.attemptId = attemptId;
        }
        await writeMarker(path, state);
      } catch (error) {
        this.resume();
        if (state.attemptId) await unlink(path + "." + state.attemptId).catch(() => undefined);
        throw error;
      }
      this.monitor();
      return state;
    } finally {
      this.accepting = false;
    }
  }

  async cancel(attemptId: unknown): Promise<UpdateState> {
    if (typeof attemptId !== "string" || !attemptPattern.test(attemptId))
      throw new FileTransferError("INVALID_ARGUMENT", "更新编号无效。", 400);
    if (!this.path || this.accepting) throw staleAttempt();
    this.accepting = true;
    try {
      const state = await this.status();
      if (state?.attemptId !== attemptId) throw staleAttempt();
      const gate = this.path + "." + attemptId;
      try { await renameWhenWritable(gate, gate + ".cancelled"); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") throw staleAttempt();
        throw new FileTransferError("INVALID_ARGUMENT", "无法确认取消更新，请刷新状态后重试。", 409);
      }
      const result: UpdateState = { version: state.version, stage: "cancelled" };
      await writeMarker(this.path, result);
      this.release();
      await unlink(gate + ".cancelled").catch(() => undefined);
      return result;
    } finally { this.accepting = false; }
  }

  private release() {
    if (!this.timer) return;
    this.close();
    this.resume();
  }

  close() {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private monitor(): void {
    const timer = setInterval(() => void this.status().then(next => {
      if (this.timer === timer && !this.accepting && !isUpdating(next)) this.release();
    }).catch(() => undefined), 3000);
    this.timer = timer;
    timer.unref();
  }
}
