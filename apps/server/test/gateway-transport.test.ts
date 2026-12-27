import { once } from "node:events";
import { createServer } from "node:http";
import { WIRE_PROTOCOL } from "@codex-mobile/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { loadConfig } from "../src/config.js";
import { GatewayTransport } from "../src/gateway-transport.js";

const config = loadConfig({ CMR_TOKEN: "test-only-transport-key".repeat(2) });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("delivers a large compressed history followed immediately by diff and live events in order", async () => {
  const transport = new GatewayTransport(config);
  const server = createServer();
  server.on("upgrade", (request, socket, head) => transport.handleUpgrade(request, socket, head, () => {}));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing loopback port");
  const client = new WebSocket(`ws://127.0.0.1:${address.port}/ws`,
    [WIRE_PROTOCOL, "token." + Buffer.from(config.token).toString("base64url")]);
  try {
    const received: string[] = [];
    client.on("message", bytes => received.push(bytes.toString()));
    await once(client, "open");
    const [peer] = transport.clients;
    expect(peer.extensions).toContain("permessage-deflate");
    const history = JSON.stringify({ type: "thread", content: "x".repeat(15 * 1024 * 1024) });
    const followups = ['{"type":"thread.diff"}', '{"type":"event"}', '{"type":"pong"}'];
    transport.sendPayload(peer, history);
    expect(peer.bufferedAmount).toBeGreaterThan(8 * 1024 * 1024);
    for (const payload of followups) transport.sendPayload(peer, payload);
    await vi.waitFor(() => expect(received.length).toBe(4), { timeout: 5000 });
    expect(received[0] === history).toBe(true);
    expect(received.slice(1)).toEqual(followups);
    expect(client.readyState).toBe(WebSocket.OPEN);
  } finally {
    client.terminate();
    transport.close();
    server.close();
  }
}, 10_000);

function stalledClient() {
  vi.useFakeTimers();
  const transport = new GatewayTransport(config);
  const actor = vi.spyOn(transport, "actor").mockReturnValue({ kind: "owner" });
  const send = vi.fn<(_payload: string, callback: (err?: Error) => void) => void>();
  const close = vi.fn();
  const peer = { readyState: WebSocket.OPEN, send, close } as unknown as WebSocket;
  return { actor, send, close, enqueue: (payload: string) => transport.sendPayload(peer, payload) };
}

it("bounds the queue by UTF-8 bytes, including its in-flight write, and ignores late callbacks", () => {
  const { send, close, enqueue } = stalledClient();
  const payload = "水".repeat(1024 * 1024);
  for (let i = 0; i < 10; ++i) enqueue(payload);
  expect(close).not.toHaveBeenCalled();
  enqueue(payload);
  expect(close).toHaveBeenCalledWith(1013, "send queue full");
  send.mock.calls[0][1]();
  expect(send).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("limits the number of tiny frames even if the byte budget is not exhausted", () => {
  const { send, close, enqueue } = stalledClient();
  for (let i = 0; i < 4097; ++i) enqueue("{}");
  expect(send).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledWith(1013, "send queue full");
  expect(vi.getTimerCount()).toBe(0);
});

it("uses a single deadline from enqueue time even when earlier writes are progressing", () => {
  const { send, close, enqueue } = stalledClient();
  enqueue("one");
  enqueue("two");
  enqueue("three");
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(19_000);
  send.mock.calls[0][1]();
  expect(send.mock.calls.map(([data]) => data)).toEqual(["one", "two"]);
  expect(close).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1_000);
  expect(close).toHaveBeenCalledWith(1013, "send queue timeout");
  send.mock.calls[1][1]();
  expect(send).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it("rechecks authorization before starting the next buffered write", () => {
  const { actor, send, close, enqueue } = stalledClient();
  enqueue("before revocation");
  enqueue("private");
  actor.mockReturnValue(undefined);
  send.mock.calls[0][1]();
  expect(send).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledWith(4403, "device authorization revoked");
  expect(vi.getTimerCount()).toBe(0);
});

it("reports write failure and stops the queue instead of silently skipping a frame", () => {
  const { send, close, enqueue } = stalledClient();
  enqueue("one");
  enqueue("two");
  send.mock.calls[0][1](new Error("write failure"));
  expect(send).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledWith(1011, "send failed");
  expect(vi.getTimerCount()).toBe(0);
});
