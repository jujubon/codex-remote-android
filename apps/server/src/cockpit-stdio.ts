import { createInterface } from "node:readline";
import { WebSocket } from "ws";
import { startExecution } from "./shared-launcher.js";
import { launchProfile, windowService } from "./shared-registry.js";

// Leave non-desktop invocations (including CLI, MCP, and alternate transports)
// to the installed executable. Keep all desktop-supplied settings in order.
export function desktopFlags(args: string[]) {
  let index = 0;
  while (["-c", "--config", "--enable", "--disable"].includes(args[index])) index += 2;
  if (args[index] !== "app-server" || (args[index + 1] && !args[index + 1].startsWith("-"))) return;
  const prefix = args.slice(0, index);
  const flags: string[] = [];
  for (let i = index + 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--stdio" || arg === "--listen=stdio://") continue;
    if (arg === "--listen" && args[i + 1] === "stdio://") { i++; continue; }
    if (/^--(listen|ws-.*|help|version|startup-oauth|print-startup-config)(=|$)/.test(arg) || arg === "-h") return;
    flags.push(arg);
  }
  return { prefix, flags };
}

// Return false only BEFORE reading a byte of desktop input. The Windows
// launcher can then give the untouched pipes to the native stdio server.
export async function serveCockpit(bin: string, file: string, args: string[]) {
  const launch = desktopFlags(args);
  if (!launch) return false;
  const env = { ...process.env };
  delete env.CODEX_CLI_PATH;
  delete env.COCKPIT_CODEX_DESKTOP_CLI_PATH;
  delete env.CMR_TOKEN;
  delete env.CMR_DEVICE_ADMIN_KEY;
  const service = await windowService(file, () => launchProfile(bin, env, launch.flags, launch.prefix),
    () => startExecution(bin, env, launch.flags, launch.prefix)).catch(() => undefined);
  if (!service) return false;
  const { monitor, endpoint } = service;
  let ws: WebSocket | undefined;
  let committed = false;
  try {
    const socket = ws = new WebSocket("ws://127.0.0.1:" + endpoint.port, {
      headers: { Authorization: "Bearer " + endpoint.token }, handshakeTimeout: 3000, perMessageDeflate: false,
    });
    socket.on("error", () => socket.terminate());
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("close", () => reject(new Error("Desktop transport unavailable")));
    });
    await service.publish(true);
    if (socket.readyState !== WebSocket.OPEN || !monitor.ready) return false;
    committed = true;
    await new Promise<void>(done => {
      const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
      const finish = () => {
        lines.close();
        process.stdin.destroy();
        done();
      };
      process.stdin.on("error", finish);
      process.stdout.on("error", finish);
      socket.once("close", finish);
      lines.once("close", done);
      lines.on("line", line => {
        if (line && socket.readyState === WebSocket.OPEN) socket.send(line);
      });
      socket.on("message", data => {
        if (!process.stdout.write(data.toString() + "\n")) socket.pause();
      });
      process.stdout.on("drain", () => socket.resume());
      process.stdout.write(Buffer.from([1]));
    });
  } catch {
    // Never replay a desktop request after ownership transferred.
  } finally {
    ws?.terminate();
    await service.publish(false).catch(() => undefined);
    // An uncommitted adapter may be borrowing a busy worker. Only the owner
    // can retire it, after two independent idle checks.
    if (committed) await service.finish();
    else { process.exitCode = 78; void service.finish(); }
  }
  return committed;
}
