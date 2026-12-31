import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import type { ExperimentRequest, ExperimentSource } from "@codex-mobile/protocol";
import { asRecord } from "./gateway-values.js";
import { readCatalog } from "./experiment-catalog.js";
import { desktopProjects } from "./desktop-projects.js";

type Observed = { id: string; source: "local" | "remote"; project: string; label: string; members: { pid: number; birth: string }[] };
export type Sources = {
  remote?: { alias: string; config: string };
  fleet?: { folder: string; digest: string };
  observed: Observed[];
};
const localFile = (s: unknown): s is string => typeof s === "string" && isAbsolute(s) && /^[A-Za-z]:[\\/]/.test(s) && !/[\r\n\0]/.test(s);
const reject = () => { throw new Error("Invalid experiment configuration"); };
const helper = fileURLToPath(new URL("../windows/rovedock_experiment.py", import.meta.url));
const python = fileURLToPath(new URL("../../../python/python.exe", import.meta.url));

export function sourcesFrom(value: unknown): Sources {
  const input = asRecord(value);
  if (input?.version !== 1) return reject();
  const parsed: Sources = { observed: [] };
  if (input.remote) {
    const r = asRecord(input.remote);
    if (!localFile(r?.config) || typeof r?.alias !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/.test(r.alias)) return reject();
    parsed.remote = { alias: r.alias, config: r.config };
  }
  if (input.fleet) {
    const f = asRecord(input.fleet);
    if (!localFile(f?.folder) || typeof f?.digest !== "string" || !/^[a-f0-9]{64}$/.test(f.digest)) return reject();
    parsed.fleet = { folder: f.folder, digest: f.digest };
  }
  if (input.observed) {
    if (!Array.isArray(input.observed) || input.observed.length > 50) return reject();
    let count = 0;
    const seen = new Set<string>();
    for (const value of input.observed) {
      const g = asRecord(value);
      if (!g || typeof g.id !== "string" || !/^[a-f0-9]{32}$/.test(g.id) || seen.has(g.id) ||
          (g.source !== "local" && g.source !== "remote") || typeof g.label !== "string" || typeof g.project !== "string" ||
          !Array.isArray(g.members) || !g.members.length || (count += g.members.length) > 1500) return reject();
      seen.add(g.id);
      const members = g.members.map(value => {
        const m = asRecord(value);
        if (!m || typeof m.pid !== "number" || !Number.isSafeInteger(m.pid) || m.pid <= 0 || m.pid > 2147483647 ||
          typeof m.birth !== "string" || !/^(?:[0-9a-f-]{36}\.|sample:\d{10}:)?\d{1,24}$/.test(m.birth)) return reject();
        return { pid: m.pid, birth: m.birth };
      });
      parsed.observed.push({ id: g.id, source: g.source, label: g.label, project: g.project, members });
    }
  }
  return parsed;
}

async function readConfig(): Promise<Sources> {
  const file = join(process.env.LOCALAPPDATA!, "CodexMobileRemote", "experiment-sources.json");
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 256 * 1024) return reject();
    return sourcesFrom(JSON.parse((await readFile(file, "utf8")).replace(/^\uFEFF/, "")));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { observed: [] };
    throw new Error("Experiment source registration unavailable");
  }
}

// No path, alias, process id, Python expression or free-form command comes from
// a phone request. Only this desktop's private configuration selects a source.
function invoke(bin: string, args: string[], input: string, cwd?: string) {
  return new Promise<unknown>((resolve, reject) => {
    const env = { ...process.env };
    for (const name of Object.keys(env)) if (/^(CMR_|NODE_OPTIONS|PYTHONPATH|PYTHONHOME|OPENAI_|CODEX_.*KEY)/i.test(name)) delete env[name];
    const child = execFile(bin, args, { env, windowsHide: true, timeout: 28_000, cwd, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => {
        if (error) { reject(new Error("No verified experiment response")); return; }
        try { resolve(JSON.parse(stdout.trim())); }
        catch { reject(new Error("Invalid experiment response")); }
      });
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

// Local projects are already visible to the owner. Resolve relative Windows
// module invocations against these exact roots only. Never send them over SSH.
export function experimentRoots(value: unknown) {
  const roots = new Map<string, { path: string; name: string }>();
  for (const project of desktopProjects(asRecord(value) ?? {}).catalog ?? []) {
    for (const path of project.rootPaths) {
      if (localFile(path) && path.length <= 512 && !roots.has(path) && roots.size < 64)
        roots.set(path, { path, name: project.name.slice(0, 42) });
    }
  }
  return [...roots.values()];
}

async function localProjects() {
  try {
    const file = join(process.env.CODEX_HOME?.trim() || join(homedir(), ".codex"), ".codex-global-state.json");
    const info = await lstat(file);
    if (info.isFile() && !info.isSymbolicLink() && info.size <= 8 * 1024 * 1024)
      return experimentRoots(JSON.parse((await readFile(file, "utf8")).replace(/^\uFEFF/, "")));
  } catch { /* Process discovery still works without desktop project metadata. */ }
  return [];
}

export const experimentSources = {
  readCatalog,
  configured: process.platform === "win32" && !!process.env.LOCALAPPDATA,
  readConfig,
  async request(source: ExperimentSource, request: ExperimentRequest, config: Sources) {
    if (source === "fleet") {
      if (request.op !== "list" || !config.fleet) return reject();
      const entry = join(config.fleet.folder, "research.py");
      const info = await lstat(entry);
      if (!info.isFile() || info.size > 2 * 1024 * 1024 ||
          createHash("sha256").update(await readFile(entry)).digest("hex") !== config.fleet.digest) return reject();
      const exe = join(homedir(), ".cache", "codex-runtimes", "codex-primary-runtime", "dependencies", "python", "python.exe");
      return invoke(exe, ["-I", "-B", "-X", "utf8", entry, "fleet", "--json"], "", config.fleet.folder);
    }
    const payload = JSON.stringify(request.op === "list" ? {
      op: "list", discover: true, roots: source === "local" ? await localProjects() : undefined,
      observed: config.observed.filter(g => g.source === source).map(({ id, label, project, members }) => ({ id, label, project, members })),
    } : { op: request.op, id: request.id, target: request.target, confirmed: true });
    if (source === "local") return invoke(python, ["-I", "-B", "-X", "utf8", helper, "--bridge"], payload);
    if (!config.remote) return reject();
    // Send the fixed, packaged helper over stdin. Nothing is installed on the
    // remote host. The data is base64 with a fixed alphabet, never shell text.
    const data = Buffer.from(payload).toString("base64");
    const code = (await readFile(helper, "utf8")) + "\nimport base64\nbridge(base64.b64decode('" + data + "').decode('utf8'))\n";
    const ssh = join(process.env.SystemRoot!, "System32", "OpenSSH", "ssh.exe");
    return invoke(ssh, ["-T", "-F", config.remote.config, "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
      "-o", "ForwardAgent=no", "-o", "PermitLocalCommand=no", "-o", "ClearAllForwardings=yes", "-o", "ConnectTimeout=8",
      "-o", "ConnectionAttempts=1", config.remote.alias, "python3 -I -B -"], code);
  },
};
