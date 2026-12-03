import { execFile } from "node:child_process";
import { mkdtemp, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { AntigravityAcp, acpObject, antigravityCliEnvironment } from "./antigravity-acp.js";
import { MailQuotaError, parseModelJson, type createAntigravityMailRouter } from "./mail-analysis.js";

const run = promisify(execFile);
const sessionUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function antigravityImageReview(executable: string, dataDir: string, prompt: string, schema: object,
  photos: readonly string[], signal: AbortSignal, route: ReturnType<typeof createAntigravityMailRouter>) {
  return route(async model => {
    const cwd = await mkdtemp(join(dataDir, "photo-analysis-"));
    let output = "";
    let sessionId: string | undefined;
    const agent = new AntigravityAcp(executable, cwd, params => {
      const update = acpObject(params.update);
      const content = acpObject(update?.content);
      if (params.sessionId === sessionId && update?.sessionUpdate === "agent_message_chunk" && typeof content?.text === "string")
        output += content.text.slice(0, Math.max(0, 12_000 - output.length));
    }, (_params, respond) => respond(), ["--sandbox", "--include-default-customizations=false", "--disable-telemetry"]);
    const cancel = () => agent.close(true);
    signal.addEventListener("abort", cancel, { once: true });
    try {
      signal.throwIfAborted();
      const initialized = await agent.request("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "codex-remote" } }, 12_000);
      const capabilities = acpObject(initialized.agentCapabilities);
      if (initialized.protocolVersion !== 1 || acpObject(capabilities?.promptCapabilities)?.image !== true)
        throw new Error("当前 Antigravity CLI 无法接收图片，请更新电脑上的 CLI。");
      const session = await agent.request("session/new", { cwd, mcpServers: [] }, 12_000);
      if (typeof session.sessionId !== "string" || !sessionUuid.test(session.sessionId))
        throw new Error("Antigravity 未返回可用的照片分析会话。");
      sessionId = session.sessionId;
      const catalog = acpObject(session.models);
      if (catalog?.currentModelId !== model) {
        if (!Array.isArray(catalog?.availableModels) || !catalog.availableModels.some(row => acpObject(row)?.modelId === model))
          throw new MailQuotaError();
        await agent.request("session/set_model", { sessionId, modelId: model }, 8_000);
      }
      const result = await agent.request("session/prompt", { sessionId, prompt: [
        { type: "text", text: prompt + "\n只返回符合下列结构的 JSON 对象。\n" + JSON.stringify(schema) },
        ...photos.map(data => ({ type: "image", mimeType: "image/jpeg", data })),
      ] }, 90_000);
      if (result.stopReason !== "end_turn") throw new Error("Antigravity 未完成照片分析。");
      return parseModelJson(output);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof Error && error.message.includes("额度或请求频率")) throw new MailQuotaError();
      throw error;
    } finally {
      signal.removeEventListener("abort", cancel);
      if (sessionId && !signal.aborted) await agent.request("session/close", { sessionId }, 1_500).catch(() => undefined);
      agent.close(true);
      if (sessionId) {
        await run(executable, ["conversations", "clean", "--yes", sessionId], {
          cwd, env: antigravityCliEnvironment(), windowsHide: true, timeout: 5000,
        }).catch(() => console.warn("[photo-analysis] Antigravity temporary session cleanup could not be confirmed."));
      }
      await rmdir(cwd).catch(() => undefined);
    }
  }, signal);
}
