import { spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Endpoint } from "./shared-turns.js";

export class ExpiredWorker extends Error {}
function localSecret(mode: "read" | "write" | "retire", file: string, payload = ""): Promise<string> {
  return new Promise((resolve, reject) => {
    const ps = join(process.env.SystemRoot!, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const child = spawn(ps, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
      fileURLToPath(new URL("../windows/Shared-Endpoint.ps1", import.meta.url)), mode, file],
      { env: { ...process.env, PSModulePath: undefined }, windowsHide: true, timeout: 8000, stdio: ["pipe", "pipe", "ignore"] });
    let output = "";
    child.stdout.on("data", data => { output += data; });
    child.on("error", reject);
    child.once("close", code => code === 0 ? resolve(output.trim()) :
      reject(code === 39 ? new ExpiredWorker("Worker exited") : new Error("Local endpoint unavailable")));
    child.stdin.on("error", () => {});
    child.stdin.end(payload);
  });
}

export type WorkerDescriptor = Endpoint & {
  pid: number; instance?: string; profile?: string; account?: string; launcher?: number; lease?: string;
  workerBirth?: string; manager?: number; recoverable?: boolean;
};
export async function sharedDescriptor(file: string): Promise<WorkerDescriptor> {
  const row = JSON.parse(await localSecret("read", file));
  if (!Number.isInteger(row.pid) || row.pid < 1 || !Number.isInteger(row.port) || row.port < 1 || row.port > 65535 || typeof row.token !== "string" ||
      !/^[0-9a-f]{64}$/.test(row.token)) throw new Error("Invalid local endpoint");
  if (row.instance !== undefined && (typeof row.instance !== "string" || !/^[0-9a-f-]{36}$/.test(row.instance)))
    throw new Error("Invalid worker identity");
  return { port: row.port, token: row.token, pid: row.pid, instance: row.instance,
    profile: row.profile, account: row.account, launcher: row.launcher, lease: row.lease,
    workerBirth: row.workerBirth, manager: row.manager, recoverable: row.recoverable === true };
}

export async function retireRecovered(file: string, { instance, pid, workerBirth }: WorkerDescriptor) {
  if (!instance || !workerBirth) return false;
  return await localSecret("retire", file, JSON.stringify({ instance, pid, workerBirth, manager: process.pid })) === "released";
}

export function publishEndpoint(file: string, endpoint?: Endpoint, pid?: number, lease?: string) {
  if (!pid) return Promise.reject(new Error("Missing execution service identity"));
  return localSecret("write", file, JSON.stringify({ ...endpoint, pid, lease }));
}
