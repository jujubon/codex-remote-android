import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const helper = fileURLToPath(new URL("../windows/copilot_credentials.ps1", import.meta.url));
const deviceUrl = "https://github.com/login/device";

interface Credential {
  token: string;
  refreshToken?: string;
  expiresAt?: number;
  login: string;
}

interface GitHubResponse {
  error?: string;
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  device_code?: string;
  user_code?: string;
  verification_uri?: string;
  interval?: number;
}

interface DeviceAttempt {
  userCode: string;
  expiresAt: number;
  controller: AbortController;
}

export async function replaceCopilotFile(filename: string, text: string) {
  await mkdir(dirname(filename), { recursive: true, mode: 0o700 });
  const temporary = filename + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temporary, text, { flag: "wx", mode: 0o600 });
    await rename(temporary, filename);
  } finally {
    await rm(temporary, { force: true });
  }
}

function windowsCredential(operation: "protect" | "unprotect", input: string): Promise<string> {
  const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return new Promise((resolve, reject) => {
    const child = spawn(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "RemoteSigned",
      "-File", helper, operation], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"], timeout: 12_000 });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      output += chunk;
      if (output.length > 64_000) child.kill();
    });
    child.stdin.on("error", () => {});
    child.on("error", () => reject(new Error("无法打开 Windows 凭据保护。")));
    child.on("close", code => code === 0 && output && output.length <= 64_000
      ? resolve(output) : reject(new Error("无法读取或保存受保护的 Copilot 凭据。")));
    child.stdin.end(input);
  });
}

async function postGitHub(path: string, parameters: Record<string, string>, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(14_000);
  const response = await fetch("https://github.com" + path, {
    method: "POST", redirect: "error", headers: { Accept: "application/json" },
    body: new URLSearchParams(parameters), signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) throw new Error("GitHub 授权服务暂时无法访问。");
  return await response.json() as GitHubResponse;
}

function updatedCredential(response: GitHubResponse, login: string): Credential {
  if (typeof response.access_token !== "string" || !/^gh[ou]_[A-Za-z0-9_]+$/.test(response.access_token)) {
    throw new Error("GitHub 未返回可用的 Copilot 授权。");
  }
  return {
    login, token: response.access_token, refreshToken: response.refresh_token,
    expiresAt: Number.isFinite(response.expires_in) && response.expires_in! > 0 ? Date.now() + response.expires_in! * 1000 : undefined,
  };
}

export class CopilotAuth {
  private credential?: Credential;
  private pending?: DeviceAttempt;
  private message?: string;
  private init: Promise<void>;
  private operation?: Promise<Credential | undefined>;
  private starting?: Promise<DeviceAttempt>;
  private authorizing?: Promise<void>;
  private readonly filename: string;

  constructor(state: string, private readonly clientId?: string) {
    this.filename = join(state, "github-auth.dpapi");
    this.init = this.load();
  }

  private async load() {
    if (!this.clientId) return;
    try {
      const encrypted = await readFile(this.filename, "utf8");
      const saved = JSON.parse(await windowsCredential("unprotect", encrypted)) as Credential;
      if (typeof saved.login !== "string" || typeof saved.token !== "string") throw new Error("invalid credential");
      this.credential = saved;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.message = "无法读取电脑上的 Copilot 登录，请重新授权。";
    }
  }

  async status() {
    await this.init;
    const credential = await this.get().catch(() => undefined);
    return {
      state: !this.clientId ? "unconfigured" as const : credential ? "connected" as const : this.pending ? "pending" as const : "signedOut" as const,
      login: credential?.login,
      message: this.message,
      authorization: this.pending ? { code: this.pending.userCode, expiresAt: this.pending.expiresAt } : undefined,
    };
  }

  async get(): Promise<Credential | undefined> {
    await this.init;
    const current = this.credential;
    if (!current) return;
    if (!current.expiresAt || current.expiresAt - Date.now() > 90_000) return current;
    if (!current.refreshToken || !this.clientId) {
      this.message = "GitHub 授权已过期，请重新登录。";
      return;
    }
    return this.operation ??= this.refresh(current, this.clientId).finally(() => { this.operation = undefined; });
  }

  private async refresh(previous: Credential, clientId: string) {
    let result: GitHubResponse;
    try {
      result = await postGitHub("/login/oauth/access_token", {
        client_id: clientId, grant_type: "refresh_token", refresh_token: previous.refreshToken!,
      });
    } catch {
      this.message = "暂时无法刷新 GitHub 登录，恢复联网后会重试。";
      return previous.expiresAt! > Date.now() ? previous : undefined;
    }
    if (result.error) {
      this.message = "GitHub 授权已过期或撤销，请重新登录。";
      return;
    }
    const next = updatedCredential(result, previous.login);
    // Keep the rotated token usable in memory even if the Windows disk is momentarily unavailable.
    this.credential = next;
    this.message = undefined;
    try { await this.save(next); }
    catch { this.message = "这次已恢复登录，但 Windows 未能保存新的授权。"; }
    return next;
  }

  async begin() {
    await this.init;
    if (!this.clientId) throw new Error("电脑尚未配置 GitHub OAuth Client ID。");
    if (await this.get()) throw new Error("Copilot 已连接。切换账号前请先断开。");
    if (this.pending) return this.pending;
    return this.starting ??= this.requestDeviceCode(this.clientId).finally(() => { this.starting = undefined; });
  }

  private async requestDeviceCode(clientId: string) {
    const result = await postGitHub("/login/device/code", { client_id: clientId });
    if (result.verification_uri !== deviceUrl || typeof result.device_code !== "string" ||
        !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(result.user_code ?? "") ||
        !Number.isFinite(result.expires_in) || result.expires_in! <= 0) {
      throw new Error("GitHub 未返回设备码，请检查 OAuth 应用是否启用了 Device Flow。");
    }
    const attempt = { userCode: result.user_code!, expiresAt: Date.now() + result.expires_in! * 1000,
      controller: new AbortController() };
    this.pending = attempt;
    this.message = undefined;
    this.authorizing = this.authorize(attempt, clientId, result.device_code, Math.max(5, result.interval ?? 5))
      .catch(() => {
        if (!attempt.controller.signal.aborted) this.message = "GitHub 授权没有完成，请获取新的设备码。";
      }).finally(() => {
        if (this.pending === attempt) this.pending = undefined;
      });
    return attempt;
  }

  private async authorize(attempt: DeviceAttempt, clientId: string, code: string, interval: number) {
    const signal = attempt.controller.signal;
    while (Date.now() + interval * 1000 < attempt.expiresAt) {
      await delay(interval * 1000, undefined, { signal });
      const result = await postGitHub("/login/oauth/access_token", {
        client_id: clientId, device_code: code, grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      }, signal);
      if (result.error === "authorization_pending") continue;
      if (result.error === "slow_down") { interval = Math.max(interval + 5, result.interval ?? 0); continue; }
      if (result.error === "access_denied") { this.message = "已取消 GitHub 授权。"; return; }
      const next = updatedCredential(result, "");
      const response = await fetch("https://api.github.com/user", {
        headers: { Authorization: "Bearer " + next.token, "User-Agent": "RoveDock", Accept: "application/vnd.github+json" },
        redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(14_000)]),
      });
      if (!response.ok) throw new Error("GitHub did not return the authorized account");
      const user = await response.json() as { login?: string };
      if (typeof user.login !== "string" || !user.login) throw new Error("GitHub account is missing");
      next.login = user.login;
      signal.throwIfAborted();
      await this.save(next);
      this.credential = next;
      return;
    }
    this.message = "设备码已过期，请获取新的设备码。";
  }

  private async save(value: Credential) {
    await replaceCopilotFile(this.filename, await windowsCredential("protect", JSON.stringify(value)));
  }

  async cancel() {
    await this.starting?.catch(() => undefined);
    this.pending?.controller.abort();
    await this.authorizing;
  }

  async disconnect() {
    await this.init;
    await this.cancel();
    await this.operation?.catch(() => undefined);
    await rm(this.filename, { force: true });
    this.credential = undefined;
    this.message = undefined;
  }
}
