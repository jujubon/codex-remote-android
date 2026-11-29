import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import type { ServerMessage } from "@codex-mobile/protocol";
import { authenticateUpgrade, selectedProtocol } from "./auth.js";
import type { ServerConfig } from "./config.js";
import { canReceiveMessage } from "./device-permissions.js";
import type { Actor, PairedDevices } from "./paired-devices.js";

const maxBufferedBytes = 8 * 1024 * 1024;
const failureWindowMs = 60_000;
const maxFailuresPerAddress = 10;
const maxTrackedAddresses = 4096;

export class GatewayTransport {
  private readonly actors = new WeakMap<WebSocket, Actor>();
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
      onConnect(ws);
    });
  }

  disconnectDevice(id: string, revoked: boolean): void {
    for (const socket of this.clients) {
      const actor = this.actors.get(socket);
      if (actor?.kind === "device" && actor.id === id) {
        socket.close(revoked ? 4403 : 4410, revoked ? "device authorization revoked" : "device permissions changed");
      }
    }
  }

  close(): void {
    for (const socket of this.clients) socket.close(1001, "server shutdown");
    this.server.close();
  }

  canDeliver(socket: WebSocket, message: ServerMessage): boolean {
    const actor = this.actor(socket);
    return Boolean(actor && canReceiveMessage(actor, message));
  }

  sendPayload(socket: WebSocket, payload: string): void {
    if (socket.readyState !== WebSocket.OPEN || !this.actor(socket)) return;
    if (socket.bufferedAmount > maxBufferedBytes) {
      socket.terminate();
      return;
    }
    socket.send(payload);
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
