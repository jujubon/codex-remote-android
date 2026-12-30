import { execFile } from "node:child_process";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { FileTransferError } from "./file-transfer.js";
import { asRecord } from "./gateway-values.js";
import { SharedRpc } from "./shared-turns.js";
import { sharedDescriptor } from "./shared-windows.js";
import { inspectReleasedService } from "./shared-release.js";
import { otherWorkers } from "./shared-registry.js";

type Snapshot = { kind: "absent" | "starting" | "multiple" | "unknown" | "normal" | "cockpit" | "shared" | "closed" | "pending" | "changed";
  identity: string; server: number };
export type DesktopReceipt = "normal" | "shared" | "unconfirmed";
// Remains on this computer. A new window or owner invalidates a queued switch.
export type IdleDesktop = { identity: string; server: number; stamp?: string };
type IdleGuard = IdleDesktop & { email: string; checkLogin: () => Promise<void> };
export interface SwitchDesktop {
  supportsIdle?(): Promise<boolean>;
  idleDesktop?(email: string): Promise<IdleDesktop>;
  prepare(allowTrayExit?: boolean, switchDuringTasks?: boolean, guard?: IdleGuard): Promise<string>;
  canLaunch(): Promise<boolean>;
  confirm(previous: string, email: string): Promise<DesktopReceipt>;
}

export async function inspectDesktop(expected?: string, checkExit?: () => Promise<boolean>): Promise<Snapshot> {
  const ps = join(process.env.SystemRoot!, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = fileURLToPath(new URL("../windows/Switch-Desktop.ps1", import.meta.url));
  return new Promise((resolve, reject) => {
    const child = execFile(ps, [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, ...(expected ? [expected] : []),
      ...(checkExit ? ["-Tray"] : []),
    ], { env: { ...process.env, PSModulePath: undefined }, windowsHide: true, timeout: expected ? 20000 : 5000 },
    (error, stdout) => {
      if (error) return reject(new Error("Desktop check failed"));
      try { resolve(JSON.parse(stdout.replace(/^check-exit\r?\n/, ""))); }
      catch { reject(new Error("Invalid desktop status")); }
    });
    child.stdin?.on("error", () => {});
    if (checkExit) {
      let output = "";
      let asked = false;
      child.stdout?.on("data", chunk => {
        output += chunk;
        if (asked || output.trim() !== "check-exit") return;
        asked = true;
        void checkExit().then(ok => child.stdin?.end(ok ? "approved\n" : "cancel\n"), () => child.stdin?.end());
      });
    } else child.stdin?.end();
  });
}

function blocked(message: string) { return new FileTransferError("INVALID_ARGUMENT", message, 409); }

export class WindowsSwitchDesktop implements SwitchDesktop {
  constructor(private readonly file: string, private readonly inspect = inspectDesktop,
    private readonly connect = async (pid: number): Promise<Pick<SharedRpc, "request" | "close" | "ready">> => {
      const endpoint = await sharedDescriptor(this.file);
      if (endpoint.pid !== pid) throw new Error("Shared desktop changed");
      return SharedRpc.open(endpoint);
    }, private readonly hasOtherWorkers = otherWorkers) {}

  async supportsIdle() {
    const [info, state] = await Promise.all([sharedDescriptor(this.file), this.inspect()]);
    return !!(state.kind === "shared" && state.server === info.pid && info.instance && info.workerBirth && info.launcher);
  }

  async idleDesktop(email: string): Promise<IdleDesktop> {
    const old = await this.inspect();
    if (old.kind === "normal" || old.kind === "cockpit")
      throw blocked("当前窗口由 Codex 或 Cockpit 管理，无法预约。请在电脑上确认空闲后手动切换。");
    if (old.kind !== "shared" || !old.identity || !old.server)
      throw blocked("未确认唯一的共享桌面，无法预约切换。");
    const { identity, server } = old;
    const rpc = await this.connect(server);
    try {
      const account = asRecord(asRecord(await rpc.request("account/read", { refreshToken: false }))?.account);
      if (!email || typeof account?.email !== "string" || account.email.toLowerCase() !== email)
        throw blocked("共享桌面的账号已变化或无法核实，未切换。");
      if (await this.hasOtherWorkers(this.file, server)) return { identity, server };
      if (!await this.hasOtherWorkers(this.file, 0))
        throw blocked("当前桌面未登记执行服务，无法预约。请在任务结束后重新打开共享桌面。");
      // Read-only. Include queued work, child threads, goals and background terminals.
      const result = await inspectReleasedService(rpc, server);
      return { identity, server, stamp: rpc.ready && "stamp" in result && !result.detached ? result.stamp : undefined };
    } finally { rpc.close(); }
  }

  async prepare(allowTrayExit = false, switchDuringTasks = false, guard?: IdleGuard) {
    if (guard) {
      const checked = await this.idleDesktop(guard.email);
      if (!checked.stamp || checked.stamp !== guard.stamp || checked.identity !== guard.identity || checked.server !== guard.server)
        throw blocked("桌面或任务状态已变化，预约已取消。");
      await guard.checkLogin();
      // An unattended request never force-exits a tray instance.
      await this.closeShared(checked.identity, checked.server, false, false);
      // Window exit and writer release are separate events. A fresh launch or
      // uncertain worker ownership must never trigger another close attempt.
      const deadline = Date.now() + 25_000;
      while (await this.hasOtherWorkers(this.file, 0)) {
        if (Date.now() >= deadline) throw blocked("旧执行服务尚未释放，未切换。请在电脑上核对。");
        await delay(750);
      }
      if (!await this.canLaunch()) throw blocked("检测到新的桌面窗口，未切换。");
      return checked.identity;
    }
    const old = await this.inspect().catch(() => undefined);
    if (old?.kind === "absent") return "";
    if (old?.kind === "multiple") throw blocked("检测到多个 Codex 实例，请在电脑上确认并退出多余实例后再切号。");
    // Ordinary desktop shutdown belongs to Cockpit. Never close an unrelated profile.
    if ((old?.kind === "normal" || old?.kind === "cockpit") && old.identity) return old.identity;
    if (old?.kind !== "shared" || !old.identity || !old.server)
      throw blocked("暂时无法识别当前 Codex 窗口，未切号。请稍后重试，或检查电脑是否打开了其他配置的窗口。");
    const ready = await this.canClose(old.server, switchDuringTasks).catch(() => false);
    if (!ready) throw blocked(switchDuringTasks ? "无法核实共享桌面连接，未切号。请在电脑上检查连接。" :
      "共享桌面仍有任务或未确认空闲，未切号。请稍后再试。");
    return this.closeShared(old.identity, old.server, allowTrayExit, switchDuringTasks);
  }

  private async closeShared(identity: string, server: number, allowTrayExit: boolean, switchDuringTasks: boolean) {
    let closed = await this.inspect(identity).catch(() => undefined);
    if (closed?.kind === "pending" && allowTrayExit) {
      closed = await this.inspect(identity, () => this.canClose(server, switchDuringTasks)).catch(() => undefined);
    }
    // Electron helpers may outlive the main process briefly.
    if (closed?.kind === "closed") {
      for (let attempt = 0; attempt < 4; attempt++) {
        const state = await this.inspect().catch(() => undefined);
        if (state?.kind === "absent") return identity;
        if (state?.kind !== "starting") break;
        await delay(350);
      }
    }
    throw blocked("旧窗口尚未退出或桌面已变化，未切号。请在电脑上确认退出后重试。");
  }

  private async canClose(pid: number, switchDuringTasks: boolean) {
    const rpc = await this.connect(pid);
    try {
      // Opening this RPC has already matched the protected endpoint to the
      // launcher's child PID and completed its authenticated handshake.
      if (switchDuringTasks) return true;
      const list = asRecord(await rpc.request("thread/loaded/list", { limit: 1000 }));
      if (!Array.isArray(list?.data) || list.nextCursor) return false;
      const deadline = Date.now() + 6000;
      for (const threadId of list.data) {
        if (Date.now() > deadline) return false;
        const thread = asRecord(asRecord(await rpc.request("thread/read", { threadId, includeTurns: false }))?.thread);
        if (typeof threadId !== "string" || thread?.id !== threadId || asRecord(thread?.status)?.type !== "idle") return false;
      }
      return true;
    } finally { rpc.close(); }
  }

  async canLaunch() {
    return this.inspect().then(state => state.kind === "absent", () => false);
  }

  async confirm(previous: string, email: string): Promise<DesktopReceipt> {
    const deadline = Date.now() + 10000;
    do {
      const state = await this.inspect();
      if (state.kind === "starting" || state.kind === "absent") {
        await delay(450);
        continue;
      }
      if (!state.identity || state.identity === previous) return "unconfirmed";
      if (state.kind === "normal") return "normal";
      if ((state.kind !== "shared" && state.kind !== "cockpit") || !state.server) return "unconfirmed";
      // The desktop can show its window before publishing the shared endpoint.
      const rpc = await this.connect(state.server).catch(() => undefined);
      if (rpc) {
        try {
          const account = asRecord(asRecord(await rpc.request("account/read", { refreshToken: false }).catch(() => undefined))?.account);
          if (typeof account?.email === "string" && account.email.toLowerCase() === email) {
            const current = await this.inspect();
            if (current.identity === state.identity && current.kind === state.kind && current.server === state.server) return "shared";
          }
        } finally { rpc.close(); }
      }
      await delay(500);
    } while (Date.now() < deadline);
    return "unconfirmed";
  }
}
