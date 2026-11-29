import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import qrcode from "qrcode-generator";
import { FileTransferError } from "./file-transfer.js";
import { json, readJsonBody } from "./http-api.js";
import { PairingError, type PairedDevices } from "./paired-devices.js";

export const DEVICE_ADMIN_PORT = 18789;

function pairingFailure(response: ServerResponse, error: unknown): void {
  if (response.destroyed || response.headersSent) return;
  if (error instanceof PairingError) json(response, error.status, { error: error.message });
  else if (error instanceof FileTransferError) json(response, error.httpStatus, { error: error.message });
  else json(response, 500, { error: "暂时无法处理配对请求，请稍后重试。" });
}

function pairingEndpoint(value: unknown): string {
  let url: URL;
  try { url = new URL(typeof value === "string" && value.length <= 240 ? value : ""); }
  catch { throw new PairingError(400, "请输入手机可以访问的 HTTPS 地址或局域网 IPv4 地址。"); }
  const isPrivate = /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.)\d+(\.\d+){0,2}$/.test(url.hostname)
    && url.hostname.split(".").length === 4;
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && isPrivate))
      || url.username || url.password || url.pathname !== "/" || url.search || url.hash
      || url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]") {
    throw new PairingError(400, "请输入手机可以访问的 HTTPS 地址或局域网 IPv4 地址。");
  }
  return url.origin;
}

export async function handlePairingRequest(request: IncomingMessage, response: ServerResponse,
  devices: PairedDevices | undefined, allowedOrigins: Set<string>): Promise<void> {
  const origin = request.headers.origin;
  if (origin && !allowedOrigins.has(origin)) { json(response, 403, { error: "origin_not_allowed" }); return; }
  if (origin) { response.setHeader("access-control-allow-origin", origin); response.setHeader("vary", "Origin"); }
  if (request.method === "OPTIONS") {
    response.writeHead(204, { "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": "Authorization, Content-Type", "cache-control": "no-store" });
    response.end();
    return;
  }
  if (!devices || request.method !== "POST") { json(response, 404, { error: "电脑未启用设备配对。" }); return; }
  try {
    if (request.url === "/api/pairing/claim") {
      const body = await readJsonBody(request, 2048);
      json(response, 200, devices.claim(body.code, body.label, body.tokenDigest));
    } else if (request.url === "/api/pairing/status") {
      const bearer = request.headers.authorization;
      json(response, 200, devices.poll(bearer?.startsWith("Bearer ") ? bearer.slice(7) : ""));
    } else json(response, 404, { error: "not_found" });
  } catch (error) { pairingFailure(response, error); }
}

export function startDeviceAdmin(devices: PairedDevices, adminKey: string, deviceChanged: (id: string, revoked: boolean) => void,
  port = DEVICE_ADMIN_PORT) {
  const expected = createHash("sha256").update("Bearer " + adminKey).digest();
  const server = createServer({ requestTimeout: 8000, headersTimeout: 4000 }, (request, response) => {
    void (async () => {
      const digest = createHash("sha256").update(request.headers.authorization ?? "").digest();
      if (request.headers.origin || !timingSafeEqual(expected, digest)) {
        json(response, 401, { error: "请从电脑端打开设备管理。" });
        return;
      }
      try {
        if (request.method === "GET" && request.url === "/devices") {
          json(response, 200, devices.list());
          return;
        }
        const match = /^\/invites\/([0-9a-f]{32})$/.exec(request.url ?? "");
        if (request.method === "GET" && match) {
          json(response, 200, devices.inspectInvitation(match[1]!));
          return;
        }
        if (request.method === "POST" && request.url === "/invites") {
          const body = await readJsonBody(request, 1024);
          const serverUrl = pairingEndpoint(body.serverUrl);
          const { id, code, expiresAt } = devices.createInvitation();
          const qr = qrcode(0, "M");
          qr.addData(JSON.stringify({ v: 1, serverUrl, code }));
          qr.make();
          json(response, 201, { id, expiresAt, qr: qr.createDataURL(5, 20) });
          return;
        }
        if (request.method === "POST" && match) {
          const body = await readJsonBody(request, 1024);
          if (typeof body.approve !== "boolean") throw new PairingError(400, "请选择同意或取消。");
          await devices.decide(match[1]!, body.approve, body.permissions);
          json(response, 200, { ok: true });
          return;
        }
        const deviceRoute = /^\/devices\/([0-9a-f]{32})\/(revoke|permissions)$/.exec(request.url ?? "");
        if (request.method === "POST" && deviceRoute) {
          const [, deviceId, operation] = deviceRoute;
          if (operation === "revoke") await devices.revoke(deviceId!);
          else await devices.updatePermissions(deviceId!, (await readJsonBody(request, 1024)).permissions);
          deviceChanged(deviceId!, operation === "revoke");
          json(response, 200, { ok: true });
          return;
        }
        json(response, 404, { error: "not_found" });
      } catch (error) { pairingFailure(response, error); }
    })();
  });
  server.on("error", error => console.warn("[devices] Local device management unavailable:", error.message));
  server.listen(port, "127.0.0.1");
  return server;
}
