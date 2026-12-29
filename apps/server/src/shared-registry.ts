import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, stat, unlink } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { homedir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, join, resolve } from "node:path";
import { codexLoginIdentity } from "./codex-login-watch.js";
import { asRecord } from "./gateway-values.js";
import { ExpiredWorker, publishEndpoint, retireRecovered, sharedDescriptor, type WorkerDescriptor } from "./shared-windows.js";
import { SharedRpc, type Endpoint } from "./shared-turns.js";
import { releaseLog, releaseWhenIdle } from "./shared-release.js";
import type { ChildProcess } from "node:child_process";

const folder = (file: string) => join(dirname(file), "shared-workers");
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const workerName = /^([1-9]\d{0,9})-([a-f0-9-]{36})\.dpapi$/;

// Never publish a file path, login, credential or startup flag to the phone.
// auth.json is read through the same identity check used on account changes.
export async function launchProfile(bin: string, env: NodeJS.ProcessEnv, flags: string[], prefix: string[]) {
  const home = resolve(env.CODEX_HOME || join(env.USERPROFILE || homedir(), ".codex"));
  const identity = await codexLoginIdentity(home);
  if (!identity) return;
  let config: string | undefined;
  try { config = createHash("sha256").update(await readFile(join(home, "config.toml"))).digest("hex"); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  return digest([resolve(bin).toLowerCase(), home.toLowerCase(), identity, config, prefix, flags,
    env.CODEX_SQLITE_HOME, env.HTTP_PROXY, env.HTTPS_PROXY, env.ALL_PROXY, env.NO_PROXY,
    env.OPENAI_API_KEY, env.OPENAI_BASE_URL, env.CODEX_API_KEY]);
}

async function serverAccount(rpc: SharedRpc, pid: number) {
  const info = asRecord(await rpc.request("server/diagnostics", {}));
  if (asRecord(info?.process)?.id !== pid) throw new Error("Wrong execution service");
  const a = asRecord(asRecord(await rpc.request("account/read", { refreshToken: false }))?.account);
  if (a?.type === "apiKey") return digest(["apiKey"]);
  if (a?.type === "chatgpt" && typeof a.email === "string" && a.email)
    return digest([a.type, a.email.toLowerCase(), a.accountId, a.workspaceId]);
}

export async function workerFiles(file: string) {
  let names: string[];
  try { names = await readdir(folder(file)); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return []; throw e; }
  return names.flatMap(name => {
    const match = workerName.exec(name);
    if (!match) return [];
    const pid = Number(match[1]);
    try { process.kill(pid, 0); } // no signal, skip records left by a power loss
    catch (e) { if ((e as NodeJS.ErrnoException).code === "ESRCH") return []; }
    return [{ file: join(folder(file), name), pid, instance: match[2] }];
  });
}

type WorkerFile = Awaited<ReturnType<typeof workerFiles>>[number];

// A dead process can leave a file behind and its PID can be reused. Only
// exclude an entry after a positive identity check. Ambiguity blocks creation.
export async function readWorker(row: WorkerFile, read = sharedDescriptor) {
  for (let attempt = 0; ; attempt++) {
    try {
      const d = await read(row.file);
      if (d.pid !== row.pid || d.instance !== row.instance || !d.workerBirth)
        throw new Error("Mismatched worker record");
      return d;
    } catch (error) {
      if (error instanceof ExpiredWorker) return;
      try { await stat(row.file); }
      catch (err) { if ((err as NodeJS.ErrnoException).code === "ENOENT") return; throw err; }
      if (attempt) throw new Error("Worker identity not confirmed");
      await delay(180);
    }
  }
}

export async function otherWorkers(file: string, currentPid: number) {
  const others = (await workerFiles(file)).filter(w => w.pid !== currentPid);
  for (const worker of others) if (await readWorker(worker)) return true;
  return false;
}

// One owner runs the idle checks. A second launcher holds a pipe for the entire
// desktop lifetime. No RPC payload, command or credential is sent on this pipe.
export class WindowLease {
  private epoch = 0;
  private attached = true;
  private retiring = false;
  generation = () => this.attached || this.retiring ? undefined : this.epoch;
  detach() { this.attached = false; this.epoch++; }
  attach() {
    if (this.attached || this.retiring) return false;
    this.epoch++;
    this.attached = true;
    return true;
  }
  retire = (value: number) => {
    if (this.generation() !== value) return false;
    this.retiring = true;
    return true;
  };
  cancelRetirement = (value: number) => {
    if (this.retiring && value === this.epoch) { this.retiring = false; this.epoch++; }
  };
}

function pipeName(endpoint: WorkerDescriptor) {
  return "\\\\.\\pipe\\RoveDock-window-" + digest([endpoint.instance, endpoint.token]);
}
function claim(endpoint: WorkerDescriptor) {
  return new Promise<Socket | undefined>(resolve => {
    const socket = createConnection(pipeName(endpoint));
    const fail = () => { socket.destroy(); resolve(undefined); };
    socket.on("error", fail);
    socket.once("close", () => resolve(undefined));
    socket.setTimeout(1800, fail);
    socket.once("data", data => {
      socket.setTimeout(0);
      if (data.toString() === "ok") resolve(socket);
      else fail();
    });
  });
}

export type WindowService = {
  endpoint: WorkerDescriptor;
  monitor: SharedRpc;
  publish: (ready: boolean) => Promise<string>;
  finish: () => Promise<void>;
};

function publication(file: string, endpoint: WorkerDescriptor) {
  const lease = randomUUID();
  const record = { ...endpoint, launcher: process.pid };
  return (ready: boolean) => publishEndpoint(file, ready ? record : undefined, endpoint.pid, lease);
}

async function reconnect(file: string, profile: string, check: () => Promise<string | undefined>, expected?: string): Promise<WindowService | undefined> {
  const files = await workerFiles(file);
  if (!files.length) return;
  const candidates: WorkerDescriptor[] = [];
  for (let i = 0; i < files.length; i += 4) {
    const batch = await Promise.all(files.slice(i, i + 4).map(row => readWorker(row)));
    for (const d of batch) if (d) candidates.push(d);
    if (candidates.length > 8) throw new Error("Ambiguous worker set");
  }
  if (candidates.some(d => !d.profile || !d.account)) throw new Error("Unidentified worker");
  const matches = candidates.filter(d => d.profile === profile);
  if (!matches.length) return;
  if (matches.length !== 1) throw new Error("Ambiguous execution profile");
  const endpoint = matches[0];
  if (expected && endpoint.instance !== expected) throw new Error("Different execution service");
  if (endpoint.recoverable) {
    const monitor = await SharedRpc.open(endpoint);
    try {
      const row = files.find(w => w.instance === endpoint.instance)!;
      if (await serverAccount(monitor, endpoint.pid) !== endpoint.account || await check() !== profile)
        throw new Error("Original login changed");
      const verified = await readWorker(row);
      if (!verified?.recoverable || verified.workerBirth !== endpoint.workerBirth || verified.token !== endpoint.token)
        throw new Error("Owner changed during recovery");
      return await manage(file, { ...endpoint, manager: process.pid, recoverable: undefined }, monitor);
    } catch {
      monitor.close();
      throw new Error("Orphaned worker could not be safely recovered");
    }
  }
  let socket = await claim(endpoint);
  // A fast restart may see the previous transport finishing its last write.
  for (let retry = 0; !socket && retry < 4; retry++) {
    await delay(250);
    socket = await claim(endpoint);
  }
  if (!socket) {
    if ((await workerFiles(file)).some(row => row.instance === endpoint.instance))
      throw new Error("Matching worker still attached");
    return;
  }
  const connection = socket;
  let rpc: SharedRpc | undefined;
  try {
    rpc = await SharedRpc.open(endpoint);
    if (await serverAccount(rpc, endpoint.pid) !== endpoint.account || await check() !== profile || socket.destroyed)
      throw new Error("Execution profile changed");
    const monitor = rpc;
    return { endpoint, monitor, publish: publication(file, endpoint),
      async finish() { monitor.close(); connection.destroy(); } };
  } catch {
    rpc?.close();
    socket.destroy();
    throw new Error("Cannot confirm worker identity");
  }
}

type Execution = { cli: ChildProcess; monitor: SharedRpc; endpoint: Endpoint };
export async function windowService(file: string, profile: () => Promise<string | undefined>,
  start: () => Promise<Execution>, expected?: string): Promise<WindowService> {
  const check = () => profile().catch(() => undefined);
  const initial = await check();
  return exclusiveStartup(file, async () => {
    if (!initial && (await workerFiles(file)).length) throw new Error("Login unavailable");
    const reused = initial && await reconnect(file, initial, check, expected);
    if (reused) return reused;
    if (expected) throw new Error("Requested execution service is unavailable");
    return register(file, start, initial, check);
  });
}

export async function exclusiveStartup<T>(file: string, run: () => Promise<T>) {
  // Serialize discovery + creation. A second concurrent cold start must not
  // create another shared writer while the first is registering its endpoint.
  const pathKey = digest(resolve(file).toLowerCase());
  const guard = createServer(socket => socket.destroy());
  try {
    await new Promise<void>((resolve, reject) => {
      guard.once("error", reject);
      guard.listen("\\\\.\\pipe\\RoveDock-start-" + pathKey, resolve);
    });
    return await run();
  } finally { if (guard.listening) guard.close(); }
}

async function register(file: string, start: () => Promise<Execution>, initial: string | undefined,
  check: () => Promise<string | undefined>): Promise<WindowService> {
  const { cli, monitor, endpoint } = await start();
  if (!cli.pid) throw new Error("Missing worker identity");
  const pid = cli.pid;
  const instance = randomUUID();
  const record: WorkerDescriptor = { ...endpoint, pid, instance, manager: process.pid };
  const account = initial && await serverAccount(monitor, pid).catch(() => undefined);
  if (account && initial === await check()) Object.assign(record, { profile: initial, account });
  return manage(file, record, monitor, cli);
}

async function stopChild(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  if (!child.kill()) return false;
  return new Promise<boolean>(resolve => {
    const onExit = () => { clearTimeout(timer); resolve(true); };
    const timer = setTimeout(() => { child.off("exit", onExit); resolve(false); }, 5000);
    child.once("exit", onExit);
  });
}

async function manage(file: string, record: WorkerDescriptor, monitor: SharedRpc, cli?: ChildProcess): Promise<WindowService> {
  const { pid, instance } = record;
  const path = join(folder(file), pid + "-" + instance + ".dpapi");
  const lease = new WindowLease();
  let active: Socket | undefined;
  const broker = createServer(socket => {
    socket.on("error", () => socket.destroy());
    if (!lease.attach()) return socket.destroy();
    active = socket;
    socket.once("close", () => {
      if (active === socket) { active = undefined; lease.detach(); }
    });
    socket.write("ok");
  });
  broker.on("error", () => {});
  try {
    await mkdir(folder(file), { recursive: true });
    await new Promise<void>((resolve, reject) => {
      broker.once("error", reject);
      broker.listen(pipeName(record), () => { broker.off("error", reject); resolve(); });
    });
    await publishEndpoint(path, record, pid);
  } catch {
    broker.close();
    monitor.close();
    if (cli?.exitCode === null) cli.kill(); // only a brand new child, never an adopted worker
    throw new Error("Could not register the shared worker");
  }
  let cleaned = false;
  const clean = () => {
    if (cleaned) return;
    cleaned = true;
    broker.close();
    active?.destroy();
    void unlink(path).catch(() => {}); // this instance's private, disposable descriptor
  };
  cli?.once("exit", clean);
  if (cli && (cli.exitCode !== null || cli.signalCode !== null)) { clean(); throw new Error("Worker exited"); }
  const recovered = {
    pid, signalCode: null, kill: () => false,
    get exitCode() {
      if (cleaned) return 0;
      try { process.kill(pid, 0); }
      catch (e) { if ((e as NodeJS.ErrnoException).code === "ESRCH") { clean(); return 0; } }
      return null;
    },
  };
  return { endpoint: record, monitor, publish: publication(file, record),
    async finish() {
      lease.detach();
      await releaseWhenIdle(cli ?? recovered, monitor, record, {
        report: releaseLog(file, pid), generation: lease.generation, retire: lease.retire,
        cancelRetirement: lease.cancelRetirement,
        terminate: async () => {
          if (cli) return stopChild(cli);
          const done = await retireRecovered(path, record);
          if (done) clean();
          return done;
        },
        connect: async () => {
          if (!cli) {
            try {
              const live = await sharedDescriptor(path);
              if (live.workerBirth !== record.workerBirth || live.manager !== process.pid) throw new ExpiredWorker();
            } catch (error) {
              if (error instanceof ExpiredWorker) clean();
              throw error;
            }
          }
          return SharedRpc.open(record);
        },
      });
    },
  };
}
