import { execFile } from "node:child_process";
import { cpus, freemem, totalmem } from "node:os";
import { win32 } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { asRecord } from "./gateway-values.js";

type Memory = { usedBytes: number; totalBytes: number };
type ProcessKind = "python" | "julia" | "matlab" | "r" | "torch" | "other";
type RuntimeInfo = {
  kind: ProcessKind;
  elapsedSeconds: number | null;
  memoryBytes: number | null;
  state: "running" | "unresponsive" | "unknown";
};

export interface ResourceSnapshot {
  sampledAt: number;
  cpuPercent: number | null;
  memory: Memory | null;
  gpus: { index: number; usagePercent: number | null; memory: Memory | null }[] | null;
  disks: { drive: string; freeBytes: number; totalBytes: number }[] | null;
  network: { rxBytesPerSec: number | null; txBytesPerSec: number | null } | null;
  processes: RuntimeInfo[] | null;
  processCount: number | null;
}

// Only numeric measurements and fixed labels leave the helper. It never reads
// command lines, process owners, paths, IP addresses, research files or logs.
const WINDOWS_SAMPLER = String.raw`
$ErrorActionPreference = 'Stop'
$sample = @{disks=$null; network=$null; processes=$null; processCount=$null}
try {
  $network = @(
    foreach ($nic in [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
      if ($nic.OperationalStatus -ne 'Up' -or $nic.NetworkInterfaceType -in @('Loopback','Tunnel')) { continue }
      try {
        $counters = $nic.GetIPStatistics()
        @{adapter=$nic; rx=$counters.BytesReceived; tx=$counters.BytesSent}
      } catch {}
    }
  )
  $clock = [System.Diagnostics.Stopwatch]::StartNew()
} catch { $network = @() }
try {
  $sample.disks = @(
    foreach ($disk in [System.IO.DriveInfo]::GetDrives()) {
      try {
        if ($disk.DriveType -eq 'Fixed' -and $disk.IsReady) {
          @{drive=$disk.Name.Substring(0,2); freeBytes=$disk.TotalFreeSpace; totalBytes=$disk.TotalSize}
        }
      } catch {}
    }
  )
} catch {}
try {
  $rows = @(
    foreach ($task in [System.Diagnostics.Process]::GetProcesses()) {
      try {
        $category = switch -Regex ($task.ProcessName) {
          '^pythonw?([23](\.\d+)?)?$' { 'python'; break }
          '^julia$' { 'julia'; break }
          '^matlab$' { 'matlab'; break }
          '^(r|rscript|rterm|rgui)$' { 'r'; break }
          '^(torchrun|torchserve)$' { 'torch'; break }
          '^octave(-cli|-gui)?$' { 'other'; break }
        }
        if (!$category -or $task.HasExited) { continue }
        $age = $null
        $memory = $null
        $state = 'running'
        try { $age = [math]::Floor(([datetime]::UtcNow - $task.StartTime.ToUniversalTime()).TotalSeconds) } catch {}
        try { $memory = $task.WorkingSet64 } catch {}
        try {
          if ($task.MainWindowHandle -ne [IntPtr]::Zero -and !$task.Responding) { $state = 'unresponsive' }
        } catch {}
        @{kind=$category; elapsedSeconds=$age; memoryBytes=$memory; state=$state}
      } catch {} finally { $task.Dispose() }
    }
  )
  $sample.processCount = $rows.Count
  $sample.processes = @($rows | Sort-Object -Property { $_.elapsedSeconds } -Descending | Select-Object -First 8)
} catch {}
if ($network.Count -gt 0) {
  $remaining = 300 - $clock.ElapsedMilliseconds
  if ($remaining -gt 0) { Start-Sleep -Milliseconds $remaining }
  $rx = 0L; $tx = 0L; $seen = 0
  foreach ($entry in $network) {
    try {
      $end = $entry.adapter.GetIPStatistics()
      if ($end.BytesReceived -lt $entry.rx -or $end.BytesSent -lt $entry.tx) { continue }
      $rx += $end.BytesReceived - $entry.rx
      $tx += $end.BytesSent - $entry.tx
      $seen++
    } catch {}
  }
  $seconds = $clock.Elapsed.TotalSeconds
  if ($seen -and $seconds -gt 0) {
    $sample.network = @{rxBytesPerSec=[math]::Round($rx / $seconds); txBytesPerSec=[math]::Round($tx / $seconds)}
  }
}
ConvertTo-Json -InputObject $sample -Depth 4 -Compress
`;

const windows = process.env.SystemRoot || "C:\\Windows";
const system = win32.join(windows, "System32");
const programFiles = process.env.ProgramW6432 || process.env.ProgramFiles || "C:\\Program Files";
const ps = win32.join(system, "WindowsPowerShell", "v1.0", "powershell.exe");

type Probe = (program: string, args: string[]) => Promise<string | null>;
const runHidden: Probe = (program, args) => new Promise(resolve => {
  execFile(program, args, {
    windowsHide: true, shell: false, timeout: 4_000, maxBuffer: 32 * 1024, encoding: "utf8",
    env: { SystemRoot: windows, WINDIR: windows, PATH: system, ProgramFiles: programFiles },
  }, (error, stdout) => resolve(error ? null : stdout));
});

const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
function memory(used: unknown, total: unknown): Memory | null {
  const usedBytes = count(used);
  const totalBytes = count(total);
  return totalBytes && usedBytes !== null && usedBytes <= totalBytes ? { usedBytes, totalBytes } : null;
}

export function parseWindowsSample(text: string | null): Pick<ResourceSnapshot, "disks" | "network" | "processes" | "processCount"> {
  let data: Record<string, unknown> | null = null;
  try { data = asRecord(JSON.parse(text ?? "")); } catch { /* A failed helper leaves other metrics usable. */ }
  const disks = Array.isArray(data?.disks) ? data.disks.flatMap(item => {
    const row = asRecord(item);
    const freeBytes = count(row?.freeBytes);
    const totalBytes = count(row?.totalBytes);
    if (typeof row?.drive !== "string" || !/^[A-Z]:$/i.test(row.drive) || freeBytes === null || !totalBytes || freeBytes > totalBytes) return [];
    return [{ drive: row.drive.toUpperCase(), freeBytes, totalBytes }];
  }).slice(0, 26) : null;
  const link = asRecord(data?.network);
  const network = link ? { rxBytesPerSec: count(link.rxBytesPerSec), txBytesPerSec: count(link.txBytesPerSec) } : null;
  const processes = Array.isArray(data?.processes) ? data.processes.flatMap((item): RuntimeInfo[] => {
    const row = asRecord(item);
    if (typeof row?.kind !== "string" || !["python", "julia", "r", "matlab", "torch", "other"].includes(row.kind)) return [];
    const state = row.state === "unresponsive" || row.state === "running" ? row.state : "unknown";
    return [{ kind: row.kind as ProcessKind, state, elapsedSeconds: count(row.elapsedSeconds), memoryBytes: count(row.memoryBytes) }];
  }).sort((a, b) => (b.elapsedSeconds ?? -1) - (a.elapsedSeconds ?? -1)).slice(0, 8) : null;
  const processCount = processes ? Math.max(count(data?.processCount) ?? 0, processes.length) : null;
  return { disks, network, processes, processCount };
}

export function parseGpuSample(csv: string | null): ResourceSnapshot["gpus"] {
  const numeric = (s: string) => /^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
  const rows = (csv ?? "").split(/\r?\n/).flatMap(line => {
    const values = line.split(",").map(s => numeric(s.trim()));
    if (values.length !== 4) return [];
    const [index, load, used, total] = values;
    if (count(index) === null || index > 255) return [];
    return [{ index, usagePercent: load >= 0 && load <= 100 ? load : null, memory: memory(used * 1048576, total * 1048576) }];
  });
  return rows.length ? rows.slice(0, 32) : null;
}

async function gpuSample(probe: Probe) {
  const args = ["--query-gpu=index,utilization.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"];
  const nvidia = win32.join(system, "nvidia-smi.exe");
  const legacy = win32.join(programFiles, "NVIDIA Corporation", "NVSMI", "nvidia-smi.exe");
  const { access } = await import("node:fs/promises");
  const binary = await access(nvidia).then(() => nvidia, () => legacy);
  return parseGpuSample(await probe(binary, args));
}

type CpuTicks = { idle: number; total: number };
function ticks(): CpuTicks {
  return cpus().reduce((acc, { times }) => ({
    idle: acc.idle + times.idle,
    total: acc.total + times.idle + times.user + times.nice + times.sys + times.irq,
  }), { idle: 0, total: 0 });
}

export function cpuLoad(start: CpuTicks, end: CpuTicks) {
  const total = end.total - start.total;
  const idle = end.idle - start.idle;
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(idle) || idle < 0 || idle > total) return null;
  return Math.round(1000 * (total - idle) / total) / 10;
}

async function measureCpu() {
  const before = ticks();
  await delay(300);
  return cpuLoad(before, ticks());
}

export async function collectResources(probe: Probe = runHidden, windowsHost = process.platform === "win32"): Promise<ResourceSnapshot> {
  const [cpuPercent, raw, gpus] = await Promise.all([
    measureCpu().catch(() => null),
    windowsHost ? probe(ps, ["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden",
      "-EncodedCommand", Buffer.from(WINDOWS_SAMPLER, "utf16le").toString("base64")]).catch(() => null) : null,
    windowsHost ? gpuSample(probe).catch(() => null) : null,
  ]);
  const total = totalmem();
  return { sampledAt: Date.now(), cpuPercent, memory: memory(total - freemem(), total), gpus, ...parseWindowsSample(raw) };
}

// On-demand only. Concurrent requests share both the in-flight work and its
// result, including partial data when counters or the NVIDIA driver are absent.
export class DeviceMonitor {
  private pending?: Promise<ResourceSnapshot>;
  private cached?: ResourceSnapshot;
  constructor(private readonly sample = collectResources, private readonly now = Date.now) {}

  read(): Promise<ResourceSnapshot> {
    if (this.pending) return this.pending;
    const age = this.cached ? this.now() - this.cached.sampledAt : Infinity;
    if (this.cached && age >= 0 && age < 8_000) return Promise.resolve(this.cached);
    this.pending = this.sample().catch(() => ({
      sampledAt: this.now(), cpuPercent: null, memory: null, gpus: null, disks: null, network: null, processes: null, processCount: null,
    })).then(result => this.cached = result).finally(() => { this.pending = undefined; });
    return this.pending;
  }
}
