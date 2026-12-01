import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { json, readJsonBody } from "./http-api.js";

const maxBytes = 44 + 32_000 * 30;
const endpoint = "https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash";
class DoubaoError extends Error {}

export function parseDictationAudio(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > Math.ceil(maxBytes / 3) * 4
      || value.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return;
  const wav = Buffer.from(value, "base64");
  if (wav.length < 44 + 6400 || wav.length > maxBytes || wav.length % 2
      || wav.toString("ascii", 0, 4) !== "RIFF" || wav.readUInt32LE(4) !== wav.length - 8
      || wav.toString("ascii", 8, 16) !== "WAVEfmt " || wav.readUInt32LE(16) !== 16
      || wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 || wav.readUInt32LE(24) !== 16_000
      || wav.readUInt32LE(28) !== 32_000 || wav.readUInt16LE(32) !== 2 || wav.readUInt16LE(34) !== 16
      || wav.toString("ascii", 36, 40) !== "data" || wav.readUInt32LE(40) !== wav.length - 44) return;
  return value;
}

export async function transcribeDoubao(apiKey: string, audio: string, signal: AbortSignal, send = fetch) {
  const response = await send(endpoint, {
    method: "POST", redirect: "error", signal,
    headers: {
      "Content-Type": "application/json",
      "X-Api-Key": apiKey,
      "X-Api-Resource-Id": "volc.bigasr.auc_turbo",
      "X-Api-Request-Id": randomUUID(),
      "X-Api-Sequence": "-1",
    },
    body: JSON.stringify({
      user: { uid: "rovedock-dictation" },
      audio: { data: audio },
      request: { model_name: "bigmodel", enable_itn: true, enable_punc: true },
    }),
  });
  const code = response.headers.get("X-Api-Status-Code");
  if (code === "20000003") { await response.body?.cancel(); return ""; }
  if (!response.ok || code !== "20000000") {
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403) throw new DoubaoError("请检查豆包 API Key 和录音文件识别极速版权限。");
    if (response.status === 429) throw new DoubaoError("豆包语音请求较多，请稍后重试。");
    throw new DoubaoError("豆包语音暂时无法识别这段录音。");
  }
  const data: unknown = await response.json();
  const result = data && typeof data === "object" && "result" in data ? data.result : undefined;
  return result && typeof result === "object" && "text" in result && typeof result.text === "string"
    ? result.text.trim().slice(0, 4000) : "";
}

export function doubaoDictation(apiKey?: string) {
  let active = 0;
  return async (request: IncomingMessage, response: ServerResponse) => {
    if (request.method === "GET") { json(response, 200, { configured: Boolean(apiKey) }); return; }
    if (!apiKey) { request.resume(); json(response, 409, { error: "请先在电脑端配置豆包语音 API Key。" }); return; }
    if (active >= 2) { request.resume(); json(response, 429, { error: "已有语音正在转写，请稍后重试。" }); return; }
    const abort = new AbortController();
    const disconnect = () => abort.abort();
    response.once("close", disconnect);
    active++;
    try {
      const { audio } = await readJsonBody(request, Math.ceil(maxBytes / 3) * 4 + 64);
      const valid = parseDictationAudio(audio);
      if (!valid) { json(response, 400, { error: "录音太短或格式无效，请重新录制。" }); return; }
      if (response.destroyed) return;
      try {
        const text = await transcribeDoubao(apiKey, valid, AbortSignal.any([abort.signal, AbortSignal.timeout(18_000)]));
        if (!response.destroyed) json(response, 200, { text });
      } catch (error) {
        const message = error instanceof DoubaoError
          ? error.message : "连接豆包语音超时或失败，请稍后重试。";
        if (!response.destroyed) json(response, 422, { error: message });
      }
    } finally {
      active--;
      response.off("close", disconnect);
    }
  };
}
