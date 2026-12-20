import { spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Endpoint } from "./shared-turns.js";

function localSecret(mode: "read" | "write", file: string, payload = ""): Promise<string> {
  return new Promise((resolve, reject) => {
    const ps = join(process.env.SystemRoot!, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const child = spawn(ps, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
      fileURLToPath(new URL("../windows/Shared-Endpoint.ps1", import.meta.url)), mode, file],
      { env: { ...process.env, PSModulePath: undefined }, windowsHide: true, timeout: 8000, stdio: ["pipe", "pipe", "ignore"] });
    let output = "";
    child.stdout.on("data", data => { output += data; });
    child.on("error", reject);
    child.once("close", code => code === 0 ? resolve(output.trim()) : reject(new Error("Local endpoint unavailable")));
    child.stdin.on("error", () => {});
    child.stdin.end(payload);
  });
}

export async function sharedDescriptor(file: string): Promise<Endpoint & { pid: number }> {
  const row = JSON.parse(await localSecret("read", file));
  if (!Number.isInteger(row.pid) || row.pid < 1 || !Number.isInteger(row.port) || row.port < 1 || row.port > 65535 || typeof row.token !== "string" ||
      !/^[0-9a-f]{64}$/.test(row.token)) throw new Error("Invalid local endpoint");
  return { port: row.port, token: row.token, pid: row.pid };
}

export function publishEndpoint(file: string, endpoint?: Endpoint, pid?: number) {
  if (!pid) return Promise.reject(new Error("Missing execution service identity"));
  return localSecret("write", file, JSON.stringify({ ...endpoint, pid }));
}
