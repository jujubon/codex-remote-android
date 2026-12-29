import { it, expect, vi } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { gunzipSync } from "node:zlib";
import { WebSocketServer } from "ws";
import { brokerHost } from "../src/emqx.js";
import { EmqxChannel, inbound, outbound, proof, RelayFrames } from "../src/emqx-channel.js";

it("requires a deployment hostname, never a URL or a suffix lookalike", () => {
  expect(brokerHost("sample.ala.cn-hangzhou.emqxsl.cn")).toMatch(/\.cn$/);
  for (const host of ["demo.emqxsl.cn.example.org", "https://demo.emqxsl.cn", "127.0.0.1", "a/b.emqxsl.com"])
    expect(() => brokerHost(host)).toThrow();
});

it("authenticates a paired device through the local WS, fragments, prevents replay and preserves the HTTP permission check", async () => {
  const token = "cmrd1." + "1".repeat(32) + "." + "2".repeat(64);
  const key = createHash("sha256").update(token).digest();
  const data = randomBytes(180000).toString("base64");
  const http = vi.fn();
  const server = createServer((req,res) => {
    http(req.method, req.url, req.headers.authorization === "Bearer " + token);
    res.writeHead(403).end('{"error":"denied"}');
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as {port:number}).port;
  const ws = new WebSocketServer({server, path:"/ws"});
  const calls = vi.fn();
  ws.on("connection", (socket, req) => {
    calls("auth", req.headers["sec-websocket-protocol"]?.includes(Buffer.from(token).toString("base64url")));
    socket.send('{"type":"welcome"}');
    socket.on("message", bytes => { calls("body",bytes.toString()); socket.send(data); });
  });
  const results: Buffer[] = [];
  const sid = "3".repeat(32);
  const relay = new EmqxChannel({port, tokenDigest: randomBytes(32)}, {
    lanKey: id => id === "1".repeat(32) ? key.toString("hex") : undefined,
  }, (topic,bytes) => { expect(topic).toBe(outbound+sid); results.push(bytes); });
  const send = (b: Buffer) => relay.receive(inbound + sid, b);
  const hello = Buffer.from("H:"+"1".repeat(32)+":"+proof(key, "rd1:hello:"+sid+":"+"1".repeat(32)));
  try {
    send(Buffer.from("H:owner:"+ "0".repeat(64)));
    expect(results.length).toBe(0);
    send(hello);
    send(hello);
    expect(results.length).toBe(1);
    const [,challenge,mac] = results.shift()!.toString().split(":");
    expect(mac).toBe(proof(key,"rd1:challenge:"+sid+":"+challenge));
    const client = new RelayFrames(key,sid,challenge!,"mobile");
    const auth = client.seal(Buffer.from(token),8);
    send(auth);
    await vi.waitFor(() => expect(results.length).toBe(1));
    expect(calls).toHaveBeenCalledWith("auth",true);
    expect(client.open(results.shift()!)!.data.toString()).toContain("welcome");
    send(client.seal(Buffer.from("测试"),1));
    const end = client.seal(Buffer.from("消息"));
    send(end); send(end);
    await vi.waitFor(() => expect(results.length).toBe(2));
    expect(calls).toHaveBeenCalledTimes(2);
    expect(calls).toHaveBeenCalledWith("body","测试消息");
    const frames = results.splice(0).map(r => client.open(r)!);
    expect(frames.map(frame=>frame.flags)).toEqual([3,2]);
    expect(gunzipSync(Buffer.concat(frames.map(f=>f.data))).toString() === data).toBe(true);
    const request = client.seal(Buffer.from('{"type":"emqx.request","method":"POST","action":"audio/mute","id":1}'));
    send(request); send(request);
    await vi.waitFor(() => expect(results.length).toBe(1));
    expect(http).toHaveBeenCalledExactlyOnceWith("POST","/api/device/audio/mute",true);
    expect(JSON.parse(client.open(results.shift()!)!.data.toString()).status).toBe(403);
    send(client.seal(Buffer.from('{"type":"emqx.request","method":"POST","action":"antigravity/models","id":2,"body":{}}')));
    await vi.waitFor(() => expect(results.length).toBe(1));
    expect(http).toHaveBeenLastCalledWith("POST","/api/device/antigravity/models",true);
    expect(JSON.parse(client.open(results.shift()!)!.data.toString()).status).toBe(403);
    const inventory = client.seal(Buffer.from('{"type":"emqx.request","method":"POST","action":"experiments","id":3,"body":{"op":"list","source":"local"}}'));
    send(inventory); send(inventory);
    await vi.waitFor(() => expect(results.length).toBe(1));
    expect(http).toHaveBeenLastCalledWith("POST","/api/device/experiments",true);
    expect(JSON.parse(client.open(results.shift()!)!.data.toString()).status).toBe(403);
    send(client.seal(Buffer.from('{"type":"emqx.request","method":"POST","action":"../../admin","id":4}')));
    await vi.waitFor(() => expect(results.length).toBe(1));
    expect(http).toHaveBeenCalledTimes(3);
    expect(client.open(results.shift()!)!.flags).toBe(4);
    send(hello);
    expect(results.shift()!.toString()).not.toContain(challenge);
    send(auth);
    expect(calls).toHaveBeenCalledTimes(2);
    relay.expire(Date.now()+90000);
  } finally {
    relay.clear();
    ws.close();
    server.closeAllConnections();
    server.close();
  }
});

it("fails closed on forged, missing, out-of-order and expired frames", () => {
  const key = randomBytes(32);
  const make = (role:"mobile"|"pc") => new RelayFrames(key,"test","random",role);
  const sender = make("mobile");
  const first = sender.seal(Buffer.from("a"));
  const altered = Buffer.from(first);
  altered[12] = 1;
  expect(() => make("pc").open(altered)).toThrow();
  expect(() => make("pc").open(sender.seal(Buffer.from("b")))).toThrow();
  expect(() => make("mobile").open(first)).toThrow();
  const clock = vi.spyOn(Date,"now").mockReturnValue(Date.now()+61000);
  try { expect(() => make("pc").open(first)).toThrow(); } finally { clock.mockRestore(); }
});
