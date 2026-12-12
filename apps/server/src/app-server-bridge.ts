import { EventEmitter } from "node:events";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { posix, win32 } from "node:path";

interface JsonRpcResponse {
  id: number | string;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

interface JsonRpcMessage {
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: unknown;
}

export class AppServerRequestError extends Error {
  constructor(message: string, code: number, readonly data: unknown) { super(`${message} (${code})`); }
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
}

export interface AppServerBridgeOptions {
  codexBin: string;
  resolveBinary?: () => Promise<string>;
  codexArgs?: string[];
  requestTimeoutMs?: number;
  restartDelayMs?: number;
  env?: NodeJS.ProcessEnv;
  expectedCodexHome?: string;
}

export class AppServerBridge extends EventEmitter {
  private child: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private pending = new Map<number | string, PendingRequest>();
  private stopping = false;
  private initialized = false;
  private startPromise: Promise<void> | null = null;
  private restartPromise?: Promise<void>;
  private retryTimer?: NodeJS.Timeout;
  private failures = 0;
  private generation = 0;
  private readonly requestTimeoutMs: number;
  private readonly restartDelayMs: number;

  constructor(private readonly options: AppServerBridgeOptions) {
    super();
    this.requestTimeoutMs = options.requestTimeoutMs ?? 60_000;
    this.restartDelayMs = options.restartDelayMs ?? 1_000;
  }

  get ready(): boolean {
    return this.initialized && this.child !== null;
  }

  async start(): Promise<void> {
    if (this.ready) return;
    if (this.startPromise) return this.startPromise;
    if (this.retryTimer) throw new Error("Codex 正在恢复连接，请稍后再试。");
    this.stopping = false;
    const generation = this.generation;
    this.startPromise = this.spawnAndInitialize(generation).catch(error => {
      if (generation === this.generation) this.scheduleRetry();
      throw error;
    }).finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  private async spawnAndInitialize(generation: number): Promise<void> {
    const binary = await this.options.resolveBinary?.() ?? this.options.codexBin;
    if (generation !== this.generation) throw new Error("app-server stopped");
    const child = spawn(binary, [
      ...(this.options.codexArgs ?? []),
      "app-server",
      "--listen",
      "stdio://",
    ], {
      env: this.options.env ?? process.env,
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
      windowsHide: true,
    });
    this.child = child;
    this.initialized = false;

    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", (line) => { if (this.child === child) this.handleLine(line); });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => this.emit("diagnostic", String(chunk)));
    child.once("error", (error) => { if (this.child === child) this.handleExit(error); });
    child.stdin.on("error", error => {
      if (this.child !== child) return;
      this.handleExit(error);
      if (!child.killed) child.kill("SIGTERM");
    });
    child.once("exit", (code, signal) => {
      if (this.child === child) this.handleExit(new Error(`codex app-server exited code=${code} signal=${signal}`));
    });

    await new Promise<void>((resolve, reject) => {
      const onSpawn = () => { cleanup(); resolve(); };
      const onError = (error: Error) => { cleanup(); reject(error); };
      const cleanup = () => { child.off("spawn", onSpawn); child.off("error", onError); };
      child.once("spawn", onSpawn);
      child.once("error", onError);
    });

    try {
      if (this.child !== child) throw new Error("app-server stopped");
      const initializeResult = await this.request("initialize", {
        clientInfo: { name: "codex-mobile-remote", title: "Codex Mobile Remote", version: "0.3.2" },
        capabilities: {
          experimentalApi: true,
          requestAttestation: false,
          // node_repl exposes Computer Use approvals through MCP elicitation.
          // Without this capability nodeRepl.createElicitation is absent and
          // every native Computer Use call fails before reaching the phone.
          mcpServerOpenaiFormElicitation: true,
        },
      });
      if (this.options.expectedCodexHome) {
        const actualCodexHome = record(initializeResult)?.codexHome;
        if (!codexHomeMatches(this.options.expectedCodexHome, actualCodexHome)) {
          throw new Error(
            `codex app-server used unexpected CODEX_HOME; expected ${JSON.stringify(this.options.expectedCodexHome)}, got ${JSON.stringify(actualCodexHome)}`,
          );
        }
      }
      if (this.child !== child) throw new Error("app-server stopped");
      this.notify("initialized");
      this.initialized = true;
      this.failures = 0;
      this.emit("ready");
    } catch (error) {
      if (this.child === child) this.child = null;
      if (!child.killed) child.kill("SIGTERM");
      throw error;
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    ++this.generation;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.failures = 0;
    this.initialized = false;
    const child = this.child;
    this.child = null;
    if (child && !child.killed) child.kill("SIGTERM");
    this.rejectPending(new Error("app-server stopped"));
  }

  restart(): Promise<void> {
    this.restartPromise ??= (async () => {
      await this.startPromise?.catch(() => undefined);
      const previous = this.child;
      await this.stop();
      this.emit("offline", new Error("正在重新载入 Codex 登录状态。"));
      if (previous && previous.exitCode === null && previous.signalCode === null) {
        const deadline = Date.now() + 5000;
        while (previous.exitCode === null && previous.signalCode === null && Date.now() < deadline) await delay(50);
        if (previous.exitCode === null && previous.signalCode === null) throw new Error("Codex app-server did not stop.");
      }
      await this.start();
    })().finally(() => { this.restartPromise = undefined; });
    return this.restartPromise;
  }

  async request(method: string, params: unknown = {}, timeoutMs = this.requestTimeoutMs): Promise<unknown> {
    if (method !== "initialize" && this.restartPromise) await this.restartPromise;
    if (this.stopping) throw new Error("app-server stopped");
    if (method !== "initialize" && !this.ready) await this.start();
    if (!this.child) throw new Error("codex app-server is not running");
    const id = this.nextId++;
    const message = { id, method, params };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`app-server request timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.write(message);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  notify(method: string, params?: unknown): void {
    this.write(params === undefined ? { method } : { method, params });
  }

  respond(id: number | string, result: unknown): void {
    this.write({ id, result });
  }

  respondError(id: number | string, code: number, message: string, data?: unknown): void {
    this.write({ id, error: { code, message, ...(data === undefined ? {} : { data }) } });
  }

  private write(message: unknown): void {
    if (!this.child || this.child.stdin.destroyed) throw new Error("codex app-server is not running");
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let message: JsonRpcMessage;
    try {
      message = JSON.parse(trimmed) as JsonRpcMessage;
    } catch {
      this.emit("diagnostic", `non-JSON app-server output: ${trimmed}`);
      return;
    }

    if (message.id !== undefined && ("result" in message || "error" in message) && !message.method) {
      const response = message as JsonRpcResponse;
      const pending = this.pending.get(response.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(response.id);
      if (response.error) {
        pending.reject(new AppServerRequestError(response.error.message, response.error.code, response.error.data));
      } else {
        pending.resolve(response.result);
      }
      return;
    }

    if (message.id !== undefined && message.method) {
      this.emit("serverRequest", message);
      return;
    }

    if (message.method) this.emit("notification", message);
  }

  private handleExit(error: Error): void {
    if (!this.child) return;
    this.child = null;
    this.initialized = false;
    this.rejectPending(error);
    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    if (this.stopping || this.retryTimer) return;
    const wait = Math.min(30_000, this.restartDelayMs * 2 ** Math.min(this.failures, 10));
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      void this.start().catch(() => { /* start schedules the next attempt */ });
    }, wait).unref();
    if (this.failures++ === 0) this.emit("offline", new Error("Codex 暂时不可用，电脑正在自动重连。"));
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}
function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function codexHomeMatches(expected: string, actual: unknown): boolean {
  if (typeof actual !== "string" || !actual.trim()) return false;
  const windowsPath = looksLikeWindowsAbsolutePath(expected) || looksLikeWindowsAbsolutePath(actual);
  if (windowsPath) {
    return trimTrailingSeparators(win32.normalize(expected), win32.parse(expected).root.length).toLowerCase()
      === trimTrailingSeparators(win32.normalize(actual), win32.parse(actual).root.length).toLowerCase();
  }
  return trimTrailingSeparators(posix.normalize(expected), posix.parse(expected).root.length)
    === trimTrailingSeparators(posix.normalize(actual), posix.parse(actual).root.length);
}

function looksLikeWindowsAbsolutePath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value) || /^\\\\/.test(value);
}

function trimTrailingSeparators(value: string, rootLength: number): string {
  let result = value;
  while (result.length > rootLength && /[\\/]$/.test(result)) result = result.slice(0, -1);
  return result;
}
