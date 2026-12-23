import { execFile } from "node:child_process";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { FileTransferError } from "./file-transfer.js";
import { asRecord } from "./gateway-values.js";
import { SharedRpc } from "./shared-turns.js";
import { sharedDescriptor } from "./shared-windows.js";

type Snapshot = { kind: "absent" | "starting" | "multiple" | "unknown" | "normal" | "cockpit" | "shared" | "closed" | "pending" | "changed";
  identity: string; server: number };
export type DesktopReceipt = "normal" | "shared" | "unconfirmed";
export interface SwitchDesktop {
  prepare(allowTrayExit?: boolean, switchDuringTasks?: boolean): Promise<string>;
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
    private readonly connect = async (pid: number): Promise<Pick<SharedRpc, "request" | "close">> => {
      const endpoint = await sharedDescriptor(this.file);
      if (endpoint.pid !== pid) throw new Error("Shared desktop changed");
      return SharedRpc.open(endpoint);
    }) {}

  async prepare(allowTrayExit = false, switchDuringTasks = false) {
    const old = await this.inspect().catch(() => undefined);
    if (old?.kind === "absent") return "";
    if (old?.kind === "multiple") throw blocked("检测到多个 Codex 实例，请在电脑上确认并退出多余实例后再切号。");
    // Ordinary desktop shutdown belongs to Cockpit. Never close an unrelated profile.
    if ((old?.kind === "normal" || old?.kind === "cockpit") && old.identity) return old.identity;
    if (old?.kind !== "shared" || !old.identity || !old.server)
      throw blocked("无法确认旧窗口归属，未切号。请先在电脑上正常退出 Codex。");
    const ready = await this.canClose(old.server, switchDuringTasks).catch(() => false);
    if (!ready) throw blocked(switchDuringTasks ? "无法核实共享桌面连接，未切号。请在电脑上检查连接。" :
      "共享桌面仍有任务或未确认空闲，未切号。请稍后再试。");
    let closed = await this.inspect(old.identity).catch(() => undefined);
    if (closed?.kind === "pending" && allowTrayExit) {
      closed = await this.inspect(old.identity, () => this.canClose(old.server, switchDuringTasks)).catch(() => undefined);
    }
    // Electron helpers may outlive the main process briefly.
    if (closed?.kind === "closed") {
      for (let attempt = 0; attempt < 4; attempt++) {
        const state = await this.inspect().catch(() => undefined);
        if (state?.kind === "absent") return old.identity;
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
      if (!state.identity || state.identity === previous) return "unconfirmed";
      if (state.kind === "normal") return "normal";
      if ((state.kind !== "shared" && state.kind !== "cockpit") || !state.server) return "unconfirmed";
      // The desktop can show its window before publishing the shared endpoint.
      const rpc = await this.connect(state.server).catch(() => undefined);
      if (rpc) {
        try {
          const account = asRecord(asRecord(await rpc.request("account/read", { refreshToken: false }))?.account);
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
