import type { IncomingMessage, ServerResponse } from "node:http";
import { FileTransferError } from "./file-transfer.js";

export function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(value));
}

export async function readJsonBody(request: IncomingMessage, maxBytes: number): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) throw new FileTransferError("FILE_TOO_LARGE", "request body is too large", 413);
    chunks.push(buffer);
  }
  let value: unknown;
  try { value = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new FileTransferError("INVALID_ARGUMENT", "Valid JSON is required", 400); }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new FileTransferError("INVALID_ARGUMENT", "JSON object required", 400);
  }
  return value as Record<string, unknown>;
}
