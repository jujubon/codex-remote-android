import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import type { ServerMessage } from "@codex-mobile/protocol";
import { authenticateUpgrade, selectedProtocol } from "./auth.js";
import type { ServerConfig } from "./config.js";
import { canReceiveMessage } from "./device-permissions.js";
import type { Actor, PairedDevices } from "./paired-devices.js";

// ws.bufferedAmount includes the entire uncompressed message during deflate.
// Keep one write in flight per client and count it against the same FIFO budget.
const maxQueuedBytes = 32 * 1024 * 1024;
const maxQueuedMessages = 4096;
const maxWriteAgeMs = 20_000;
type SendQueue = {
  frames: { payload: string; bytes: number; deadline: number }[];
  bytes: number;
  timer?: NodeJS.Timeout;
};
const failureWindowMs = 60_000;
const maxFailuresPerAddress = 10;
const maxTrackedAddresses = 4096;

export class GatewayTransport {
  private readonly actors = new WeakMap<WebSocket, Actor>();
  private readonly outgoing = new WeakMap<WebSocket, SendQueue>();
  private readonly failedAuth = new Map<string, { count: number; resetAt: number }>();
  private readonly server = new WebSocketServer({
    noServer: true,
    maxPayload: 1_000_000,
    handleProtocols: selectedProtocol,
    perMessageDeflate: {
      serverNoContextTakeover: true,
      clientNoContextTakeover: true,
      threshold: 1024,
      zlibDeflateOptions: { level: 3 },
    },
  });

  constructor(private readonly config: ServerConfig, private readonly devices?: PairedDevices) {}

  get clients() { return this.server.clients; }

  actor(socket: WebSocket): Actor | undefined {
    const actor = this.actors.get(socket);
    return actor?.kind === "device" && !this.devices?.isActive(actor.id) ? undefined : actor;
  }

  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer, onConnect: (ws: WebSocket) => void): void {
    if (request.url !== "/ws") {
      this.rejectUpgrade(socket, 404, "Not Found");
      return;
    }
    const auth = authenticateUpgrade(request, this.config, this.devices);
    if (!auth.ok) {
      // Valid credentials stay usable when a loopback tunnel shares its source address.
      const limited = this.recordFailure(request.socket.remoteAddress ?? "unknown");
      this.rejectUpgrade(socket, limited ? 429 : 401, limited ? "Too Many Requests" : "Unauthorized");
      return;
    }
    this.server.handleUpgrade(request, socket, head, ws => {
      this.actors.set(ws, auth.actor);
      ws.once("close", () => this.clearQueue(ws));
      onConnect(ws);
    });
  }

  disconnectDevice(id: string, revoked: boolean): void {
    for (const socket of this.clients) {
      const actor = this.actors.get(socket);
      if (actor?.kind === "device" && actor.id === id) {
        this.closeClient(socket, revoked ? 4403 : 4410, revoked ? "device authorization revoked" : "device permissions changed");
      }
    }
  }

  close(): void {
    for (const socket of this.clients) this.closeClient(socket, 1001, "server shutdown");
    this.server.close();
  }

  canDeliver(socket: WebSocket, message: ServerMessage): boolean {
    const actor = this.actor(socket);
    return Boolean(actor && canReceiveMessage(actor, message));
  }

  sendPayload(socket: WebSocket, payload: string): void {
    if (socket.readyState !== WebSocket.OPEN || !this.actor(socket)) return;
    const bytes = Buffer.byteLength(payload);
    let queue = this.outgoing.get(socket);
    if (!queue) {
      queue = { frames: [], bytes: 0 };
      this.outgoing.set(socket, queue);
    }
    if (queue.bytes + bytes > maxQueuedBytes || queue.frames.length >= maxQueuedMessages)
      return this.closeClient(socket, 1013, "send queue full");
    queue.bytes += bytes;
    queue.frames.push({ payload, bytes, deadline: performance.now() + maxWriteAgeMs });
    if (queue.frames.length === 1) this.sendNext(socket, queue);
  }

  private sendNext(socket: WebSocket, queue: SendQueue): void {
    if (socket.readyState !== WebSocket.OPEN || !queue.frames.length) return this.clearQueue(socket);
    if (!this.actor(socket)) return this.closeClient(socket, 4403, "device authorization revoked");
    const frame = queue.frames[0];
    const remaining = Math.ceil(frame.deadline - performance.now());
    if (remaining <= 0) return this.closeClient(socket, 1013, "send queue timeout");
    queue.timer = setTimeout(() => this.closeClient(socket, 1013, "send queue timeout"), remaining).unref();
    try {
      // Completion covers both asynchronous compression and the socket write.
      socket.send(frame.payload, error => {
        if (this.outgoing.get(socket) !== queue) return;
        clearTimeout(queue.timer);
        if (error) return this.closeClient(socket, 1011, "send failed");
        queue.frames.shift();
        queue.bytes -= frame.bytes;
        this.sendNext(socket, queue);
      });
    } catch {
      this.closeClient(socket, 1011, "send failed");
    }
  }

  private clearQueue(socket: WebSocket): void {
    const queue = this.outgoing.get(socket);
    if (!queue) return;
    clearTimeout(queue.timer);
    queue.frames.length = 0;
    this.outgoing.delete(socket);
  }

  private closeClient(socket: WebSocket, code: number, reason: string): void {
    this.clearQueue(socket);
    if (socket.readyState === WebSocket.OPEN) socket.close(code, reason);
  }

  private rejectUpgrade(socket: Duplex, status: number, reason: string): void {
    socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  }

  private recordFailure(address: string): boolean {
    const now = Date.now();
    const entry = this.failedAuth.get(address);
    if (entry && entry.resetAt > now) return ++entry.count > maxFailuresPerAddress;
    if (this.failedAuth.size >= maxTrackedAddresses) {
      for (const [key, value] of this.failedAuth) if (value.resetAt <= now) this.failedAuth.delete(key);
      if (this.failedAuth.size >= maxTrackedAddresses) this.failedAuth.delete(this.failedAuth.keys().next().value!);
    }
    this.failedAuth.set(address, { count: 1, resetAt: now + failureWindowMs });
    return false;
  }
}
