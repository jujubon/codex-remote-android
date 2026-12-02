import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { CopilotClient as Client, CopilotSession } from "@microsoft/copilot-sdk";
import { CopilotAuth, replaceCopilotFile } from "./copilot-auth.js";
import { json, readJsonBody } from "./http-api.js";
import { MailQuotaError, MailResultError, parseModelJson } from "./mail-analysis.js";

type State = "running" | "completed" | "stopped" | "failed";
interface Turn {
  id: string;
  text: string;
  response: string;
  state: State;
  createdAt: number;
  error?: string;
}
interface Conversation {
  id: string;
  login: string;
  title: string;
  project?: string;
  updatedAt: number;
  opened: boolean;
  turns: Turn[];
}

const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const clientIdPattern = /^[a-zA-Z0-9_-]{8,80}$/;
const keepTurns = 120;
const githubTokenVars = /^(?:GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN|GITHUB_COPILOT_API_TOKEN|COPILOT_.*|CMR_.*)$/i;

export class CopilotCompanion {
  private readonly history = new Map<string, Conversation>();
  private readonly auth: CopilotAuth;
  private readonly workspace: string;
  private writes = Promise.resolve();
  private active?: { thread: Conversation; turn: Turn; session?: CopilotSession; cancelled: boolean; accepting: Promise<void>; task?: Promise<void> };
  private client?: { value: Client; token: string };
  private clientOpening?: Promise<Client>;
  private changingAccount = false;
  private readonly stopAnalysis = new AbortController();
  private analysisTail = Promise.resolve();
  private analysisJobs = 0;
  private quota?: { token: string; until: number; values: object[] };
  private readingQuota?: Promise<object[]>;

  private constructor(private readonly root: string, id?: string) {
    this.workspace = join(root, "workspace");
    this.auth = new CopilotAuth(root, id);
  }

  static async open(root: string) {
    const id = process.env.CMR_COPILOT_CLIENT_ID?.trim() ||
      (await readFile(join(root, "client-id.txt"), "utf8").catch(() => "")).trim();
    const companion = new CopilotCompanion(root, clientIdPattern.test(id) ? id : undefined);
    await companion.loadHistory();
    return companion;
  }

  get busy() { return this.active !== undefined || this.changingAccount || this.analysisJobs > 0; }

  private async loadHistory() {
    const source = await readFile(join(this.root, "threads.json"), "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "[]";
      throw error;
    });
    for (const thread of JSON.parse(source) as Conversation[]) {
      if (!thread || !idPattern.test(thread.id) || typeof thread.login !== "string" || !Array.isArray(thread.turns)) continue;
      for (const turn of thread.turns) {
        if (turn.state === "running") {
          turn.state = "stopped";
          turn.error = "电脑服务已重启，这一轮已中断。";
        }
      }
      this.history.set(thread.id, thread);
    }
  }

  private save() {
    const write = this.writes.then(() => replaceCopilotFile(join(this.root, "threads.json"), JSON.stringify([...this.history.values()])));
    this.writes = write.catch(() => {});
    return write;
  }

  private async requireAccount() {
    const account = await this.auth.get();
    if (!account) throw new Error("请先连接 GitHub Copilot。");
    return account;
  }

  private async runtime(token: string): Promise<Client> {
    if (this.client?.token === token) return this.client.value;
    if (this.clientOpening) {
      await this.clientOpening;
      return this.runtime(token);
    }
    this.clientOpening = this.openRuntime(token);
    try { return await this.clientOpening; }
    finally { this.clientOpening = undefined; }
  }

  private async openRuntime(token: string) {
    await this.closeRuntime();
    await mkdir(this.workspace, { recursive: true, mode: 0o700 });
    try {
      const { CopilotClient, RuntimeConnection } = await import("@microsoft/copilot-sdk");
      const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !githubTokenVars.test(name)));
      env.COPILOT_TELEMETRY_DISABLED = "true";
      const value = new CopilotClient({
        mode: "empty",
        runtime: RuntimeConnection.forSpawnedStdio({
          baseDirectory: join(this.root, "runtime"), workingDirectory: this.workspace, env, sessionIdleTimeoutSeconds: 300,
        }),
        github: { token, useLoggedInUser: false },
      });
      try { await value.start(); }
      catch (error) { await value.forceStop(); throw error; }
      this.client = { value, token };
      return value;
    } catch {
      throw new Error("电脑上的 Copilot 运行时未能启动，请检查 Windows 安装包。");
    }
  }

  private async closeRuntime() {
    const previous = this.client;
    this.client = undefined;
    if (previous) await previous.value.stop();
  }

  async close() {
    this.stopAnalysis.abort();
    await this.auth.cancel();
    const active = this.active;
    if (active) active.cancelled = true;
    await this.clientOpening?.catch(() => undefined);
    await active?.session?.abort().catch(() => {});
    await this.analysisTail;
    await this.closeRuntime();
    await active?.task;
    await this.writes;
  }

  generateText(prompt: string, schema: object, signal: AbortSignal): Promise<unknown> {
    const attempt = AbortSignal.any([signal, this.stopAnalysis.signal]);
    this.analysisJobs++;
    const job = this.analysisTail.then(() => this.analyze(prompt, schema, attempt))
      .finally(() => { this.analysisJobs--; });
    this.analysisTail = job.then(() => undefined, () => undefined);
    return job;
  }

  private sessionOptions(token: string, streaming: boolean) {
    return {
      model: "auto", github: { token, capi: { enabled: true }, telemetryEnabled: false },
      events: { streaming }, tools: { availableTools: [] },
      permissions: { onRequest: () => ({ kind: "denied-interactively-by-user" as const }) },
      workingDirectory: this.workspace, enableConfigDiscovery: false,
    };
  }

  private async analyze(prompt: string, schema: object, signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.changingAccount) throw new Error("Copilot 正在切换登录状态。");
    const { token } = await this.requireAccount();
    signal.throwIfAborted();
    const client = await this.runtime(token);
    signal.throwIfAborted();
    const id = randomUUID();
    let session: CopilotSession | undefined;
    let rejectAborted: (() => void) | undefined;
    try {
      session = await client.createSession({ ...this.sessionOptions(token, false), sessionId: id });
      signal.throwIfAborted();
      const canceled = new Promise<never>((_, reject) => {
        rejectAborted = () => reject(signal.reason);
        signal.addEventListener("abort", rejectAborted, { once: true });
      });
      const reply = await Promise.race([
        session.sendAndWait({ prompt, responseSchema: { ...schema, additionalProperties: false } }, 55_000),
        canceled,
      ]);
      return parseModelJson(reply?.data.content ?? "");
    } catch (error) {
      await session?.abort().catch(() => {});
      signal.throwIfAborted();
      if (error instanceof MailResultError) throw error;
      if (error instanceof Error && /quota|resource.exhausted|rate.limit|\b429\b/i.test(error.message)) throw new MailQuotaError();
      throw new Error("Copilot 暂时无法生成分析。");
    } finally {
      if (rejectAborted) signal.removeEventListener("abort", rejectAborted);
      await session?.disconnect().catch(() => {});
      await client.deleteSession(id).catch(() => {});
      if (this.quota) this.quota.until = 0;
    }
  }

  private async usage() {
    const account = await this.requireAccount();
    if (this.quota?.token === account.token && this.quota.until > Date.now()) return this.quota.values;
    if (this.active) return this.quota?.token === account.token ? this.quota.values : [];
    return this.readingQuota ??= (async () => {
      const client = await this.runtime(account.token);
      const quota = await client.rpc.account.getQuota({ gitHubToken: account.token });
      const values = Object.entries(quota.quotaSnapshots).flatMap(([id, value]) => value ? [{
        id, remaining: value.remainingPercentage, unlimited: value.isUnlimitedEntitlement,
        reset: value.resetDate, entitlement: value.entitlementRequests, used: value.usedRequests,
      }] : []);
      this.quota = { token: account.token, until: Date.now() + 60_000, values };
      return values;
    })().finally(() => { this.readingQuota = undefined; });
  }

  private threads(login: string) {
    return [...this.history.values()].filter(thread => thread.login === login)
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .map(({ id, title, project, updatedAt, turns }) => ({ id, title, project, updatedAt, state: turns.at(-1)?.state }));
  }

  private thread(id: unknown, login: string) {
    const thread = typeof id === "string" ? this.history.get(id) : undefined;
    if (!thread || thread.login !== login) throw new Error("找不到这段 Copilot 对话。");
    return thread;
  }

  private snapshot(thread: Conversation) {
    const { id, title, project, updatedAt, turns } = thread;
    return { id, title, project, updatedAt, turns: turns.slice(-keepTurns) };
  }

  private async send(body: Record<string, unknown>) {
    if (this.changingAccount) throw new Error("Copilot 正在切换登录状态。");
    const account = await this.requireAccount();
    if (this.changingAccount) throw new Error("Copilot 正在切换登录状态。");
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text || text.length > 20_000 || typeof body.id !== "string" || !idPattern.test(body.id)) {
      throw new Error("请输入 1 至 20,000 个字符的消息。");
    }
    let thread = body.threadId ? this.thread(body.threadId, account.login) : undefined;
    const duplicate = thread ? thread.turns.find(turn => turn.id === body.id)
      : this.history.get(body.id)?.turns.find(turn => turn.id === body.id);
    if (duplicate) {
      const matched = thread ?? this.thread(body.id, account.login);
      if (duplicate.text !== text) throw new Error("这条消息编号已被使用。");
      if (this.active?.turn === duplicate) await this.active.accepting;
      return this.snapshot(matched);
    }
    if (this.active) throw new Error("Copilot 正在回复，请等待当前回复完成。");

    const created = !thread;
    const now = Date.now();
    const project = typeof body.project === "string" ? body.project.trim().slice(0, 160) : undefined;
    thread ??= { id: body.id, login: account.login, title: text.replace(/\s+/g, " ").slice(0, 72),
      project, updatedAt: now, opened: false, turns: [] };
    const turn: Turn = { id: body.id, text, response: "", state: "running", createdAt: now };
    const previousUpdatedAt = thread.updatedAt;
    thread.updatedAt = now;
    thread.turns.push(turn);
    this.history.set(thread.id, thread);
    const active: NonNullable<CopilotCompanion["active"]> = { thread, turn, cancelled: false, accepting: this.save() };
    this.active = active;
    try { await active.accepting; }
    catch {
      thread.turns.pop();
      thread.updatedAt = previousUpdatedAt;
      if (created) this.history.delete(thread.id);
      this.active = undefined;
      throw new Error("电脑未能保存消息，请重试。");
    }
    active.task = this.reply(active, account.token);
    return this.snapshot(thread);
  }

  private async reply(active: NonNullable<CopilotCompanion["active"]>, token: string) {
    const { thread, turn } = active;
    try {
      if (active.cancelled) return;
      const client = await this.runtime(token);
      if (active.cancelled) return;
      const options = this.sessionOptions(token, true);
      const session = thread.opened ? await client.resumeSession(thread.id, options)
        : await client.createSession({ ...options, sessionId: thread.id });
      active.session = session;
      if (!thread.opened) {
        thread.opened = true;
        try { await this.save(); } catch { /* Retry the history write at completion. */ }
      }
      if (active.cancelled) return;
      session.on("assistant.message_delta", ({ data }) => {
        if (!active.cancelled) turn.response = (turn.response + data.deltaContent).slice(0, 200_000);
      });
      const reply = await session.sendAndWait({ prompt: turn.text }, 180_000);
      if (active.cancelled) return;
      if (!reply?.data.content) throw new Error("empty response");
      turn.response = reply.data.content.slice(0, 200_000);
      turn.state = "completed";
    } catch {
      turn.state = "failed";
      turn.error = "Copilot 未完成回复。请检查 GitHub 登录、额度和电脑网络后重试。";
      await active.session?.abort().catch(() => {});
    } finally {
      if (active.cancelled) { turn.state = "stopped"; turn.error = undefined; }
      await active.session?.disconnect().catch(() => {});
      thread.updatedAt = Date.now();
      if (thread.turns.length > keepTurns) thread.turns.splice(0, thread.turns.length - keepTurns);
      if (this.quota) this.quota.until = 0;
      try { await this.save(); }
      catch { turn.error = "电脑未能保存本轮回复。"; }
      this.active = undefined;
    }
  }

  async handle(request: IncomingMessage, response: ServerResponse) {
    const action = request.url?.slice("/api/device/copilot/".length);
    try {
      if (request.method === "GET" && action === "status") {
        json(response, 200, await this.auth.status());
        return;
      }
      if (request.method === "GET" && action === "usage") {
        json(response, 200, { quotas: await this.usage() });
        return;
      }
      if (request.method === "POST" && action === "connect") {
        if (this.changingAccount) throw new Error("正在切换登录状态，请稍候。");
        const code = await this.auth.begin();
        json(response, 200, { code: code.userCode, expiresAt: code.expiresAt });
        return;
      }
      if (request.method === "POST" && action === "cancel") {
        await this.auth.cancel();
        json(response, 200, { ok: true });
        return;
      }
      if (request.method === "POST" && action === "disconnect") {
        if (this.busy) throw new Error("请先结束当前 Copilot 操作。");
        this.changingAccount = true;
        try {
          await this.readingQuota?.catch(() => {});
          await this.auth.disconnect();
          await this.closeRuntime();
          this.quota = undefined;
        } finally {
          this.changingAccount = false;
        }
        json(response, 200, { ok: true });
        return;
      }

      const account = await this.requireAccount();
      if (request.method === "GET" && action === "threads") {
        json(response, 200, { threads: this.threads(account.login) });
        return;
      }
      if (request.method === "POST" && ["thread", "progress", "send", "stop"].includes(action ?? "")) {
        const body = await readJsonBody(request, 100_000);
        if (action === "send") {
          json(response, 200, await this.send(body));
        } else {
          const thread = this.thread(body.threadId, account.login);
          if (action === "progress") {
            const turn = thread.turns.at(-1);
            json(response, 200, { updatedAt: thread.updatedAt, turn });
            return;
          }
          if (action === "stop" && this.active?.thread === thread && this.active.turn.id === body.turnId) {
            this.active.cancelled = true;
            await this.active.session?.abort().catch(() => {});
          }
          json(response, 200, this.snapshot(thread));
        }
        return;
      }
      json(response, 404, { error: "not_found" });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      json(response, 409, { error: /^[\u4e00-\u9fff]/.test(message) ? message : "电脑暂时无法完成 Copilot 操作，请稍后再试。" });
    }
  }
}
