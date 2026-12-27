import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { CopilotClient as Client, CopilotSession } from "@microsoft/copilot-sdk";
import { copilotAttachments, copilotSendLimit } from "./copilot-attachments.js";
import { CopilotAuth, replaceCopilotFile } from "./copilot-auth.js";
import { json, readJsonBody } from "./http-api.js";
import { MailQuotaError, MailResultError, parseModelJson } from "./mail-analysis.js";

type State = "running" | "completed" | "stopped" | "failed";
interface Turn {
  id: string;
  text: string;
  files?: string[];
  attachmentHash?: string;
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
  model?: string;
  turns: Turn[];
}
type ChatModel = { id: string; name: string; model: string; autoTier?: string };
const defaultChatModel: ChatModel = { id: "auto", name: "自动", model: "auto" };
const validModelId = /^[a-z0-9][a-z0-9._/:-]{0,159}$/i;

const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const clientIdPattern = /^[a-zA-Z0-9_-]{8,80}$/;
// A response window is not a retention policy. Older clients expect 120 turns.
const legacyPageSize = 120;
const pageSize = 20;
const githubTokenVars = /^(?:GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN|GITHUB_COPILOT_API_TOKEN|COPILOT_.*|CMR_.*)$/i;

export class CopilotCompanion {
  private readonly history = new Map<string, Conversation>();
  private readonly unsaved = new Set<Turn>();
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
  private modelCatalog?: { token: string; until: number; models: ChatModel[] };
  private readonly readingModels = new Map<string, Promise<ChatModel[]>>();
  private readonly editing = new Set<string>();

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

  get busy() { return this.active !== undefined || this.changingAccount || this.analysisJobs > 0 || this.editing.size > 0; }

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
    const write = this.writes.then(async () => {
      await replaceCopilotFile(join(this.root, "threads.json"), JSON.stringify([...this.history.values()]));
      this.unsaved.clear();
    });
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
    await Promise.allSettled(this.readingModels.values());
    await this.closeRuntime();
    await active?.task;
    await this.writes;
  }

  generateText(prompt: string, schema: object, signal: AbortSignal): Promise<unknown> {
    return this.generateAnalysis(prompt, schema, signal);
  }

  async canAnalyzeImages() {
    return !this.changingAccount && (await this.auth.status()).state === "connected";
  }

  generateImageReview(prompt: string, schema: object, photos: readonly string[], signal: AbortSignal) {
    return this.generateAnalysis(prompt, schema, signal, photos);
  }

  private generateAnalysis(prompt: string, schema: object, signal: AbortSignal, photos?: readonly string[]): Promise<unknown> {
    const attempt = AbortSignal.any([signal, this.stopAnalysis.signal]);
    this.analysisJobs++;
    const job = this.analysisTail.then(() => this.analyze(prompt, schema, attempt, photos))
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

  private async listModels(token: string, refresh = false) {
    if (!refresh && this.modelCatalog?.token === token && this.modelCatalog.until > Date.now()) return this.modelCatalog.models;
    const existing = this.readingModels.get(token);
    if (existing) return existing;
    const reading = this.loadModels(token).then(models => {
      this.modelCatalog = { token, until: Date.now() + 5 * 60_000, models };
      return models;
    }).finally(() => { this.readingModels.delete(token); });
    this.readingModels.set(token, reading);
    return reading;
  }

  private async loadModels(token: string) {
    const client = await this.runtime(token);
    const catalog = await client.rpc.models.list({ gitHubToken: token });
    const models = new Map<string, ChatModel>([["auto", defaultChatModel]]);
    for (const { id, name, policy } of catalog.models) {
      if (validModelId.test(id) && id !== "auto" && policy?.state !== "disabled") models.set(id, { id, name, model: id });
    }
    for (const tier of catalog.auto?.tiers ?? []) {
      if (tier.type !== "auto" || !tier.status.enabled || tier.status.pickerVisible === false || !validModelId.test(tier.id)) continue;
      const id = "auto:" + tier.id;
      models.set(id, { id, name: "自动 · " + (tier.id === "balance" ? "均衡" : tier.displayName), model: "auto", autoTier: tier.id });
    }
    return [...models.values()];
  }

  private async selectModel(token: string, value: unknown): Promise<ChatModel> {
    if (value === undefined || value === "auto") return defaultChatModel;
    const option = typeof value === "string" && validModelId.test(value)
      ? (await this.listModels(token)).find(model => model.id === value) : undefined;
    if (!option) throw new Error("这个模型当前不可用，请刷新模型列表后重选。");
    return option;
  }

  private async analyze(prompt: string, schema: object, signal: AbortSignal, photos?: readonly string[]) {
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
        session.sendAndWait({ prompt, responseSchema: { ...schema, additionalProperties: false },
          attachments: photos?.map((data, index) => ({ type: "blob" as const, mimeType: "image/jpeg", data, displayName: `Photo ${index + 1}.jpg` })),
        }, photos ? 95_000 : 55_000),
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
      .map(({ id, title, project, updatedAt, turns }) => {
        const last = turns.at(-1);
        const state = last && this.active?.turn === last ? "running" : last?.state;
        return { id, title, project, updatedAt, state, startedAt: last?.createdAt, saveFailed: last && this.unsaved.has(last) || undefined };
      });
  }

  private thread(id: unknown, login: string) {
    const thread = typeof id === "string" ? this.history.get(id) : undefined;
    if (!thread || thread.login !== login) throw new Error("找不到这段 Copilot 对话。");
    return thread;
  }

  private publicTurn(source: Turn) {
    const { attachmentHash: _hash, ...turn } = source;
    // A polling client stops at the first terminal response. Wait until the
    // final write has settled so any persistence warning reaches the phone.
    if (this.active?.turn === source) turn.state = "running";
    return this.unsaved.has(source) ? { ...turn, saveFailed: true } : turn;
  }

  private snapshot(thread: Conversation, paged = false, beforeTurnId?: unknown) {
    const { id, title, project, updatedAt, turns, model } = thread;
    const end = beforeTurnId === undefined ? turns.length : turns.findIndex(t => t.id === beforeTurnId);
    if (end < 0) throw new Error("历史位置已变化，请重新打开对话。");
    const start = Math.max(0, end - (paged ? pageSize : legacyPageSize));
    return { id, title, project, updatedAt, model: model ?? "auto",
      beforeTurnId: start > 0 ? turns[start]!.id : null,
      turns: turns.slice(start, end).map(turn => this.publicTurn(turn)) };
  }

  private async receipt(body: Record<string, unknown>, login: string) {
    if (body.login !== login || this.changingAccount) throw new Error("Copilot 账号已变化，请重新核对。");
    const { threadId, receiptId } = body;
    if (typeof receiptId !== "string" || !idPattern.test(receiptId)) throw new Error("消息编号无效。");
    const thread = threadId === undefined ? this.history.get(receiptId) : this.thread(threadId, login);
    if (!thread || thread.login !== login || !thread.turns.some(turn => turn.id === receiptId)) return { receipt: null };
    if (this.active?.thread === thread && this.active.turn.id === receiptId) await this.active.accepting;
    return { receipt: this.snapshot(thread, true) };
  }

  private async changeThread(action: string, body: Record<string, unknown>, login: string, token: string) {
    const thread = this.thread(body.threadId, login);
    if (this.changingAccount || this.active?.thread === thread || this.editing.has(thread.id)) {
      throw new Error("请等当前对话操作结束后再试。");
    }
    this.editing.add(thread.id);
    const previous = { model: thread.model, title: thread.title };
    try {
      if (action === "delete") {
        if (body.confirm !== true) throw new Error("请确认删除这段对话。");
        if (thread.opened) {
          const client = await this.runtime(token);
          await client.deleteSession(thread.id);
          thread.opened = false;
        }
        this.history.delete(thread.id);
        try { await this.save(); }
        catch (error) { this.history.set(thread.id, thread); throw error; }
        return { id: thread.id, deleted: true };
      }
      if (action === "model") {
        thread.model = (await this.selectModel(token, body.model)).id;
      } else {
        const title = typeof body.title === "string" ? body.title.trim().replace(/\s+/g, " ") : "";
        if (!title || [...title].length > 120) throw new Error("请输入 1 至 120 个字符的对话标题。");
        thread.title = title;
      }
      await this.save();
      return this.snapshot(thread, body.paged === true);
    } catch (error) {
      Object.assign(thread, previous);
      throw error;
    } finally {
      this.editing.delete(thread.id);
    }
  }

  private async send(body: Record<string, unknown>) {
    if (this.changingAccount) throw new Error("Copilot 正在切换登录状态。");
    const account = await this.requireAccount();
    if (this.changingAccount) throw new Error("Copilot 正在切换登录状态。");
    const text = typeof body.text === "string" ? body.text.trim() : "";
    const attachments = copilotAttachments(body.attachments);
    // Legacy phones omitted login for plain text. New requests bind every send.
    if ((attachments || body.paged === true || body.login !== undefined) && body.login !== account.login)
      throw new Error("Copilot 账号已变化，请核对后再发送。");
    if ((!text && !attachments) || text.length > 20_000 || typeof body.id !== "string" || !idPattern.test(body.id)) {
      throw new Error("请添加附件或输入消息，正文最多 20,000 个字符。");
    }
    let thread = body.threadId ? this.thread(body.threadId, account.login) : undefined;
    const duplicate = this.retryTurn(thread ?? this.history.get(body.id), body.id, text, account.login, body.paged === true, attachments?.digest);
    if (duplicate) return duplicate;
    if (this.active) throw new Error("Copilot 正在回复，请等待当前回复完成。");
    if (thread && this.editing.has(thread.id)) throw new Error("对话设置正在更新，请稍后发送。");
    const storedModel = thread?.model;
    const model = await this.selectModel(account.token, thread ? storedModel : body.model);
    if ((await this.requireAccount()).login !== account.login) throw new Error("Copilot 账号已变化，请核对后再发送。");
    const retry = this.retryTurn(thread ?? this.history.get(body.id), body.id, text, account.login, body.paged === true, attachments?.digest);
    if (retry) return retry;
    if (this.changingAccount || this.active ||
        (thread && (this.editing.has(thread.id) || this.history.get(thread.id) !== thread || thread.model !== storedModel))) {
      throw new Error("Copilot 正在处理另一项操作，请稍后发送。");
    }
    if (!thread && this.history.has(body.id)) throw new Error("这条消息编号已被使用，请重试。");

    const created = !thread;
    const now = Date.now();
    const project = typeof body.project === "string" ? body.project.trim().slice(0, 160) : undefined;
    const files = attachments?.blobs.map(blob => blob.displayName);
    thread ??= { id: body.id, login: account.login, title: (text || files?.join("、") || "附件").replace(/\s+/g, " ").slice(0, 72),
      project, updatedAt: now, opened: false, model: model.id, turns: [] };
    const turn: Turn = { id: body.id, text, files, attachmentHash: attachments?.digest, response: "", state: "running", createdAt: now };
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
    active.task = this.reply(active, account.token, model, attachments);
    return this.snapshot(thread, body.paged === true);
  }

  private retryTurn(thread: Conversation | undefined, id: string, text: string, login: string, paged: boolean, attachmentHash?: string) {
    const turn = thread?.turns.find(item => item.id === id);
    if (!thread || !turn) return;
    if (thread.login !== login || turn.text !== text || turn.attachmentHash !== attachmentHash) throw new Error("这条消息编号已被使用。");
    const accepting = this.active?.turn === turn ? this.active.accepting : undefined;
    return Promise.resolve(accepting).then(() => this.snapshot(thread, paged));
  }

  private async reply(active: NonNullable<CopilotCompanion["active"]>, token: string, model: ChatModel,
    attachments: ReturnType<typeof copilotAttachments>) {
    const { thread, turn } = active;
    try {
      if (active.cancelled) return;
      const client = await this.runtime(token);
      if (active.cancelled) return;
      const base = this.sessionOptions(token, true);
      const options = { ...base, model: model.model, github: { ...base.github, capi: { ...base.github.capi, autoTier: model.autoTier } } };
      const session = thread.opened ? await client.resumeSession(thread.id, options)
        : await client.createSession({ ...options, sessionId: thread.id });
      active.session = session;
      if (thread.opened && !active.cancelled) await session.setModel(model.model, model.model === "auto" ? { autoTier: model.autoTier ?? null } : undefined);
      if (!thread.opened) {
        thread.opened = true;
        try { await this.save(); } catch { /* Retry the history write at completion. */ }
      }
      if (active.cancelled) return;
      session.on("assistant.message_delta", ({ data }) => {
        if (!active.cancelled) turn.response = (turn.response + data.deltaContent).slice(0, 200_000);
      });
      const reply = await session.sendAndWait({
        prompt: turn.text || "请查看并概述所附文件的内容。", attachments: attachments?.blobs,
      }, 180_000);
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
      if (this.quota) this.quota.until = 0;
      try { await this.save(); }
      catch { this.unsaved.add(turn); }
      this.active = undefined;
    }
  }

  async handle(request: IncomingMessage, response: ServerResponse) {
    const action = request.url?.slice("/api/device/copilot/".length);
    try {
      if (request.method === "GET" && action === "status") {
        json(response, 200, { ...await this.auth.status(), supportsReceipts: true });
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
          await Promise.allSettled(this.readingModels.values());
          await this.auth.disconnect();
          await this.closeRuntime();
          this.quota = undefined;
          this.modelCatalog = undefined;
        } finally {
          this.changingAccount = false;
        }
        json(response, 200, { ok: true });
        return;
      }

      const account = await this.requireAccount();
      if (request.method === "POST" && action === "models") {
        if (this.changingAccount) throw new Error("Copilot 正在切换登录状态。");
        const { refresh } = await readJsonBody(request, 1024);
        const models = await this.listModels(account.token, refresh === true);
        json(response, 200, { models: models.map(({ id, name }) => ({ id, name })) });
        return;
      }
      if (request.method === "GET" && action === "threads") {
        json(response, 200, { threads: this.threads(account.login) });
        return;
      }
      if (request.method === "POST" && ["model", "rename", "delete"].includes(action ?? "")) {
        json(response, 200, await this.changeThread(action!, await readJsonBody(request, 4096), account.login, account.token));
        return;
      }
      if (request.method === "POST" && ["thread", "progress", "send", "stop"].includes(action ?? "")) {
        const body = await readJsonBody(request, action === "send" ? copilotSendLimit : 100_000);
        if (action === "send") {
          json(response, 200, await this.send(body));
        } else if (action === "thread" && body.receiptId !== undefined) {
          json(response, 200, await this.receipt(body, account.login));
        } else {
          const thread = this.thread(body.threadId, account.login);
          if (action === "progress") {
            const turn = thread.turns.at(-1);
            json(response, 200, { updatedAt: thread.updatedAt, turn: turn && this.publicTurn(turn) });
            return;
          }
          if (action === "stop" && this.active?.thread === thread && this.active.turn.id === body.turnId) {
            this.active.cancelled = true;
            await this.active.session?.abort().catch(() => {});
          }
          json(response, 200, this.snapshot(thread, body.paged === true, action === "thread" ? body.beforeTurnId : undefined));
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
