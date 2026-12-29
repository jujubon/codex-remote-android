import { createHash, createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { gzipSync } from "node:zlib";
import { WebSocket } from "ws";
import { WIRE_PROTOCOL } from "@codex-mobile/protocol";
import type { ServerConfig } from "./config.js";
import type { PairedDevices } from "./paired-devices.js";

export const inbound = "rovedock/v1/mobile/relay/";
export const outbound = "rovedock/v1/pc/relay/";
const chunkSize = 96 * 1024;
const notificationTypes = new Set(["welcome","pong","completion.events","threads","threads.snapshot","threads.delta",
  "thread","approval","approvals.snapshot","approval.resolved","prompt.queue","prompt.queue.updated","turn.completed"]);
const notificationEvents = new Set(["mail/changed","thread/status/changed","turn/completed","error","thread/started","desktop/threadSnapshot"]);
export function notificationMessages(data: unknown) {
  return (Array.isArray(data) ? data : [data]).filter(m =>
    m && (notificationTypes.has(m.type) || (m.type === "event" && notificationEvents.has(m.method))));
}
const limit = 8 * 1024 * 1024;
const fail = () => { throw new Error("Invalid relay frame"); };

export function proof(key: Buffer, value: string) {
  return createHmac("sha256", key).update(value).digest("hex");
}

// Separate directional keys per random client id + host challenge. Sequence zero is reserved.
export class RelayFrames {
  private sendSeq = 0;
  private readSeq = 0;
  private readonly sendKey: Buffer;
  private readonly readKey: Buffer;
  constructor(secret: Buffer, sid: string, challenge: string, role: "pc" | "mobile") {
    const derive = (direction: string) => Buffer.from(hkdfSync("sha256", secret,
      "rd1:" + sid + ":" + challenge, direction, 32));
    this.sendKey = derive(role);
    this.readKey = derive(role === "pc" ? "mobile" : "pc");
  }

  seal(data: Buffer, flags = 0) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(++this.sendSeq);
    header.writeBigUInt64BE(BigInt(Date.now()), 4);
    header[12] = flags;
    const iv = Buffer.alloc(12);
    header.copy(iv, 8, 0, 4);
    const cipher = createCipheriv("aes-256-gcm", this.sendKey, iv);
    cipher.setAAD(header);
    return Buffer.concat([header, cipher.update(data), cipher.final(), cipher.getAuthTag()]);
  }

  open(frame: Buffer) {
    if (frame.length < 29 || frame.length > chunkSize + 29) return fail();
    const seq = frame.readUInt32BE();
    if (seq <= this.readSeq) return;
    const iv = Buffer.alloc(12);
    frame.copy(iv, 8, 0, 4);
    const cipher = createDecipheriv("aes-256-gcm", this.readKey, iv);
    cipher.setAAD(frame.subarray(0, 13));
    cipher.setAuthTag(frame.subarray(-16));
    const data = Buffer.concat([cipher.update(frame.subarray(13, -16)), cipher.final()]);
    if (seq !== this.readSeq + 1 || Math.abs(Number(frame.readBigUInt64BE(4)) - Date.now()) > 60_000) return fail();
    this.readSeq = seq;
    return { flags: frame[12]!, data };
  }
}

type Session = {
  frames: RelayFrames; key: Buffer; touched: number; socket?: WebSocket;
  token?: string; lastRequest: number; inflight: number;
  pending: Buffer[]; size: number;
  background?: boolean; events?: string[]; timer?: NodeJS.Timeout; eventSize?: number;
};

const allowedReads = new Set(["status","usage","antigravity/usage","antigravity/models","copilot/usage","audio/mute","display/power","clash/status"]);
const allowedWrites = new Set(["antigravity/models","audio/mute","display/power","power/lock","power/hold","power/release","clash/open","clash/measure","experiments"]);

// The broker carries ciphertext only. The existing local gateway still authenticates
// the original pairing credential, evaluates permissions and handles revocations.
export class EmqxChannel {
  private sessions = new Map<string, Session>();
  constructor(private config: Pick<ServerConfig, "tokenDigest" | "port">,
    private devices: Pick<PairedDevices, "lanKey"> | undefined,
    private publish: (topic: string, data: Buffer) => void) {}

  private end(sid: string, code?: number) {
    const session = this.sessions.get(sid);
    if (!session) return;
    this.sessions.delete(sid);
    clearTimeout(session.timer);
    session.socket?.terminate();
    if (code) this.publish(outbound + sid, session.frames.seal(Buffer.from(String(code)), 4));
  }

  expire(now = Date.now()) {
    for (const [id, session] of this.sessions) {
      if (now - session.touched > (session.socket ? 85_000 : 12_000)) this.end(id, 1001);
    }
  }
  clear() { for (const sid of this.sessions.keys()) this.end(sid); }

  receive(topic: string, payload: Buffer) {
    if (!topic.startsWith(inbound)) return;
    const sid = topic.slice(inbound.length);
    if (!/^[0-9a-f]{32}$/.test(sid)) return;
    try {
      const session = this.sessions.get(sid);
      if (payload[0] === 72 && payload[1] === 58) {
        if (session || this.sessions.size >= 16 || payload.length > 110) return;
        const match = /^H:(owner|[a-f0-9]{32}):([a-f0-9]{64})$/.exec(payload.toString());
        if (!match) return;
        const id = match[1]!;
        const digest = id === "owner" ? this.config.tokenDigest.toString("hex") : this.devices?.lanKey(id);
        if (!digest) return;
        const key = Buffer.from(digest, "hex");
        if (!timingSafeEqual(Buffer.from(proof(key, "rd1:hello:" + sid + ":" + id)), Buffer.from(match[2]!))) return;
        const nonce = randomBytes(16).toString("hex");
        const frames = new RelayFrames(key, sid, nonce, "pc");
        this.sessions.set(sid, { frames, key, touched: Date.now(), pending: [], size: 0, lastRequest: 0, inflight: 0 });
        this.publish(outbound + sid, Buffer.from("C:" + nonce + ":" + proof(key, "rd1:challenge:" + sid + ":" + nonce)));
        return;
      }
      if (!session) return;
      const frame = session.frames.open(payload);
      if (!frame) return;
      session.touched = Date.now();
      if (frame.flags === 4) return this.end(sid);
      if (!session.socket) {
        if ((frame.flags !== 8 && frame.flags !== 16) || frame.data.length > 4096) return fail();
        session.background = frame.flags === 16;
        this.openGateway(sid, session, frame.data);
        return;
      }
      if (frame.flags > 1 || session.socket.readyState !== WebSocket.OPEN) return fail();
      session.size += frame.data.length;
      if (session.size > 1_000_000 || session.pending.length >= 16) return fail();
      session.pending.push(frame.data);
      if (!frame.flags) {
        if (session.socket.bufferedAmount > limit) return fail();
        const text = Buffer.concat(session.pending).toString("utf8");
        if (text.startsWith('{"type":"emqx.request",')) {
          if (text.length > 4096 || session.inflight >= 16) return fail();
          void this.deviceRequest(sid, session, JSON.parse(text)).catch(() => this.end(sid, 1011));
        } else session.socket.send(text);
        session.pending = [];
        session.size = 0;
      }
    } catch { this.end(sid, 1008); }
  }

  private async deviceRequest(sid: string, session: Session, request: { id: number; method: string; action: string; body?: object }) {
    const { id, method, action, body } = request;
    if (!Number.isSafeInteger(id) || id <= session.lastRequest || !session.token ||
        !(method === "GET" ? allowedReads.has(action) : method === "POST" && allowedWrites.has(action))) return fail();
    session.lastRequest = id;
    session.inflight++;
    let status = 504;
    let data: unknown = { error: "电脑未确认，请先核对状态再重试。" };
    try {
      const response = await fetch("http://127.0.0.1:" + this.config.port + "/api/device/" + action, {
        method, redirect: "error", signal: AbortSignal.timeout(action === "experiments" ? 32000 : 24000),
        headers: { Authorization: "Bearer " + session.token, "Content-Type": "application/json" },
        body: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
      });
      data = await response.json();
      status = response.status;
    } catch { /* No retries of side-effecting requests. */ }
    finally { session.inflight--; }
    if (this.sessions.get(sid) === session)
      this.deliver(sid, session, Buffer.from(JSON.stringify({ type: "emqx.reply", id, status, data })));
  }

  private deliver(sid: string, session: Session, raw: Buffer) {
    if (raw.length > limit) return fail();
    const bytes = raw.length > 2048 ? gzipSync(raw, { level: 2 }) : raw;
    for (let offset = 0; offset < bytes.length && this.sessions.get(sid) === session; offset += chunkSize) {
      const flags = (offset + chunkSize < bytes.length ? 1 : 0) | (bytes === raw ? 0 : 2);
      this.publish(outbound + sid, session.frames.seal(bytes.subarray(offset, offset + chunkSize), flags));
    }
  }

  private flushEvents(sid: string, session: Session) {
    clearTimeout(session.timer);
    session.timer = undefined;
    const events = session.events;
    if (!events?.length) return;
    session.events = [];
    session.eventSize = 0;
    this.deliver(sid, session, Buffer.from("[" + events.join(",") + "]"));
  }

  private forward(sid: string, session: Session, raw: Buffer) {
    if (session.background) {
      // The notification listener doesn't render tool output or assistant tokens.
      const messages = notificationMessages(JSON.parse(raw.toString()));
      if (messages.length) this.deliver(sid, session, Buffer.from(JSON.stringify(messages)));
      return;
    }
    if (raw.length < 16384 && raw.toString("utf8",0,160).match(/^\{"type":"event","method":"[^"]*delta"/i)) {
      (session.events ??= []).push(raw.toString());
      session.eventSize = (session.eventSize ?? 0) + raw.length;
      if (session.eventSize >= 32768) this.flushEvents(sid,session);
      else session.timer ??= setTimeout(() => {
        try { this.flushEvents(sid,session); } catch { this.end(sid); }
      }, 90);
      return;
    }
    this.flushEvents(sid,session);
    this.deliver(sid,session,raw);
  }

  private openGateway(sid: string, session: Session, token: Buffer) {
    if (!timingSafeEqual(createHash("sha256").update(token).digest(), session.key)) return fail();
    session.token = token.toString("utf8");
    const ws = session.socket = new WebSocket("ws://127.0.0.1:" + this.config.port + "/ws",
      [WIRE_PROTOCOL, "token." + token.toString("base64url")], { handshakeTimeout: 3500, maxPayload: limit, perMessageDeflate: false });
    const active = () => this.sessions.get(sid) === session;
    ws.on("error", () => { if (active()) this.end(sid, 1011); });
    ws.on("close", code => { if (active()) this.end(sid, code); });
    ws.on("message", data => {
      if (!active()) return;
      try {
        const raw = Buffer.isBuffer(data) ? data : Buffer.from(data.toString());
        this.forward(sid, session, raw);
      } catch { this.end(sid); }
    });
  }
}
