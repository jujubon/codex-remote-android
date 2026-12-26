import { createHash, randomBytes } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import { WebSocket, WebSocketServer } from "ws";
import { SharedRpc, type Endpoint } from "./shared-turns.js";
import { publishEndpoint } from "./shared-windows.js";
import { asRecord } from "./gateway-values.js";

async function localPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const bound = server.address();
  await new Promise<void>(resolve => server.close(() => resolve()));
  if (!bound || typeof bound === "string") throw new Error("Local port unavailable");
  return bound.port;
}

// The local desktop transport cannot supply an Authorization header. Only
// accept sockets owned by the exact installed image we launched or its children.
export async function fromDesktop(pid: number, image: string, source: number, dest: number) {
  const ps = join(process.env.SystemRoot!, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const check = [
    "$ErrorActionPreference='Stop'",
    "$c=Get-NetTCPConnection -LocalAddress 127.0.0.1 -RemoteAddress 127.0.0.1 -State Established -LocalPort " + source + " -RemotePort " + dest,
    "$id=$c.OwningProcess",
    "for($i=0;$i -lt 6 -and $id;$i++) { $p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$id); if($p.ExecutablePath -ne $env:ROVE_IMAGE){break}; if($id -eq " + pid + "){exit 0}; $id=$p.ParentProcessId }",
    "exit 1",
  ].join("; ");
  return promisify(execFile)(ps, ["-NoProfile", "-NonInteractive", "-Command", check],
    { timeout: 6500, windowsHide: true, env: { ...process.env, PSModulePath: undefined, ROVE_IMAGE: image } }).then(() => true, () => false);
}

export async function startExecution(bin: string, env: NodeJS.ProcessEnv, args: string[] = [], prefix: string[] = []) {
  const endpoint = { port: await localPort(), token: randomBytes(32).toString("hex") };
  const digest = createHash("sha256").update(endpoint.token).digest("hex");
  const cli = spawn(bin, [...prefix, "app-server", "--listen", "ws://127.0.0.1:" + endpoint.port,
    "--ws-auth", "capability-token", "--ws-token-sha256", digest, ...args],
    { env, windowsHide: true, stdio: "ignore" });
  let failed = false;
  cli.on("error", () => { failed = true; });
  const deadline = Date.now() + 8000;
  for (let i = 0; i < 50 && Date.now() < deadline && !failed && cli.exitCode === null; i++) {
    await wait(150);
    try {
      const monitor = await SharedRpc.open(endpoint);
      return { cli, endpoint, monitor };
    } catch { /* Only the initial read-only handshake may retry. */ }
  }
  if (cli.pid && cli.exitCode === null) cli.kill();
  throw new Error("Failed to start the shared execution service");
}

export async function desktopRelay(endpoint: Endpoint,
  verify: (local: number, remote: number) => Promise<boolean>, onReady: (ready: boolean) => void) {
  const clients = new Set<WebSocket>();
  const relay = new WebSocketServer({
    host: "127.0.0.1", port: 0, perMessageDeflate: false,
    verifyClient: ({ req }, done) => {
      const { localPort, remotePort } = req.socket;
      if (req.url !== "/" || req.headers.origin || !localPort || !remotePort) return done(false);
      void verify(localPort, remotePort).then(ok => done(ok), () => done(false));
    },
  });
  await new Promise<void>((resolve, reject) => {
    relay.once("error", reject);
    relay.once("listening", resolve);
  });
  relay.on("connection", desktop => {
    desktop.pause();
    const server = new WebSocket("ws://127.0.0.1:" + endpoint.port, {
      headers: { Authorization: "Bearer " + endpoint.token }, handshakeTimeout: 5000, perMessageDeflate: false,
    });
    const close = () => {
      if (clients.delete(desktop) && !clients.size) onReady(false);
      if (desktop.readyState !== WebSocket.CLOSED) desktop.terminate();
      if (server.readyState !== WebSocket.CLOSED) server.terminate();
    };
    for (const ws of [desktop, server]) { ws.once("close", close); ws.on("error", close); }
    server.on("open", () => desktop.resume());
    let init: string | number | undefined;
    desktop.on("message", data => {
      if (init === undefined) {
        try { const m = JSON.parse(data.toString()); if (m.method === "initialize") init = m.id; }
        catch { return close(); }
      }
      if (server.readyState === WebSocket.OPEN) server.send(data, { binary: false });
    });
    server.on("message", data => {
      if (init != null && !clients.has(desktop)) {
        try {
          const m = JSON.parse(data.toString());
          if (m.id === init && m.result) { clients.add(desktop); if (clients.size === 1) onReady(true); }
        } catch { return close(); }
      }
      if (desktop.readyState === WebSocket.OPEN) desktop.send(data, { binary: false });
    });
  });
  const address = relay.address();
  if (!address || typeof address === "string") throw new Error("Relay unavailable");
  return { url: "ws://127.0.0.1:" + address.port, close() {
    for (const socket of relay.clients) socket.terminate();
    relay.close();
  } };
}

// Report the first startup result only. A late disconnect must never relaunch
// the desktop or affect an active task.
export function startupReceipt(report: (ready: boolean) => void, timeout = 20000) {
  let settled = false;
  const timer = setTimeout(() => finish(false), timeout);
  function finish(ready: boolean) {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    report(ready);
  }
  return finish;
}

export async function launchDesktop(image: string, bin: string, file: string, alias: string,
  report: (ready: boolean) => void, args: string[] = []) {
  const env = { ...process.env };
  delete env.CMR_TOKEN;
  delete env.CMR_DEVICE_ADMIN_KEY;
  const { cli, endpoint, monitor } = await startExecution(bin, env);
  let writes = Promise.resolve();
  let desktopPid = 0;
  let connected = false;
  const finish = startupReceipt(report);
  const publish = (ready: boolean) => {
    connected = ready;
    writes = writes.then(() => publishEndpoint(file, ready ? endpoint : undefined, cli.pid))
      .then(() => { if (ready && connected) finish(true); }, () => finish(false));
  };
  const relay = await desktopRelay(endpoint, (local, remote) =>
    fromDesktop(desktopPid, image, remote, local), publish).catch(() => undefined);
  if (!relay || !monitor.ready) {
    relay?.close();
    monitor.close();
    cli.kill();
    finish(false);
    return;
  }
  try {
    // The registered alias keeps the Windows package identity. Only this
    // instance inherits the relay URL. Never change the user's environment.
    const desktop = spawn(alias, args, { env: { ...env, CODEX_APP_SERVER_WS_URL: relay.url }, stdio: "ignore" });
    desktopPid = desktop.pid ?? 0;
    await new Promise<void>(done => { desktop.once("error", () => done()); desktop.once("exit", () => done()); });
  } catch {
    // Creation failed synchronously. The shortcut owns the single fallback.
  } finally {
    finish(false);
    relay.close();
    publish(false);
    await writes;
  }
  await releaseWhenIdle(cli, monitor, endpoint);
}

type Monitor = Pick<SharedRpc, "ready" | "request" | "close">;

export async function confirmedIdle(monitor: Monitor): Promise<boolean> {
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const page = asRecord(await monitor.request("thread/loaded/list", { limit: 1000, ...(cursor ? { cursor } : {}) }));
    if (!Array.isArray(page?.data)) return false;
    for (const threadId of page.data) {
      if (typeof threadId !== "string" || !threadId) return false;
      const result = asRecord(await monitor.request("thread/read", { threadId, includeTurns: false }));
      const thread = asRecord(result?.thread);
      if (thread?.id !== threadId || asRecord(thread.status)?.type !== "idle") return false;
    }
    if (page.nextCursor == null) return true;
    if (typeof page.nextCursor !== "string" || !page.nextCursor || seen.has(page.nextCursor)) return false;
    cursor = page.nextCursor;
    seen.add(cursor);
  }
}

export async function releaseWhenIdle(cli: Pick<import("node:child_process").ChildProcess, "exitCode" | "signalCode" | "kill">,
  monitor: Monitor, endpoint: Endpoint, connect: (endpoint: Endpoint) => Promise<Monitor> = SharedRpc.open) {
  // Only called after desktop exit. Never read the global descriptor here:
  // a later account switch can already have published a different service.
  const alive = () => cli.exitCode === null && cli.signalCode === null;
  try {
    while (alive()) {
      try {
        if (!monitor.ready) {
          monitor.close();
          monitor = await connect(endpoint);
        }
        if (alive() && await confirmedIdle(monitor) && monitor.ready && alive() && cli.kill()) return;
      } catch {
        // Discard even a half-open connection. Only a complete fresh scan
        // can establish idleness after a timeout.
        monitor.close();
      }
      await wait(5000);
    }
  } finally { monitor.close(); }
}
