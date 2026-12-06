import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { json, readJsonBody } from "./http-api.js";

const limit = 8_000_000;

function validate(data: unknown): data is string {
  if (typeof data !== "string" || data.length > limit || !data.startsWith("{")) return false;
  try {
    const envelope = JSON.parse(data);
    const base64 = (value: unknown, min: number, max: number) => typeof value === "string" &&
      value.length >= min && value.length <= max && /^[A-Za-z0-9+/]+={0,2}$/.test(value);
    return envelope?.format === "rovedock-training" && envelope.version === 1 && Object.keys(envelope).length === 5 &&
      base64(envelope.salt, 24, 24) && base64(envelope.iv, 16, 16) && base64(envelope.data, 24, limit);
  } catch { return false; }
}

export async function handleTrainingBackup(request: IncomingMessage, response: ServerResponse, file: string) {
  if (request.method === "GET") {
    const stored = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    json(response, 200, validate(stored) ? { data: stored } : {});
    return;
  }
  const { data } = await readJsonBody(request, limit + 1024);
  if (!validate(data)) { json(response, 400, { error: "请上传随行台生成的加密健身备份。" }); return; }
  const staged = file + "." + randomUUID() + ".tmp";
  try {
    await writeFile(staged, data, { flag: "wx", mode: 0o600, flush: true });
    await rename(staged, file);
  } finally { await rm(staged, { force: true }).catch(() => undefined); }
  json(response, 200, { saved: true });
}
