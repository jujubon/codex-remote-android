type Capacity = { usedBytes: number; totalBytes: number };
export const processNames = {
  python: 'Python', julia: 'Julia', matlab: 'MATLAB', r: 'R', torch: 'PyTorch', other: '其他',
};

type ProcessKind = keyof typeof processNames;
export type MonitorSample = {
  sampledAt: number;
  cpuPercent: number | null;
  memory: Capacity | null;
  gpus: { index: number; usagePercent: number | null; memory: Capacity | null }[] | null;
  disks: { drive: string; freeBytes: number; totalBytes: number }[] | null;
  network: { rxBytesPerSec: number | null; txBytesPerSec: number | null } | null;
  processes: { kind: ProcessKind; elapsedSeconds: number | null; memoryBytes: number | null;
    state: 'running' | 'unresponsive' | 'unknown' }[] | null;
  processCount: number | null;
};

const record = (raw: unknown) => raw && typeof raw === 'object' && !Array.isArray(raw)
  ? raw as Record<string, unknown> : undefined;
const number = (value: unknown, max = Number.MAX_SAFE_INTEGER) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max ? value : null;

function capacity(value: unknown) {
  const data = record(value);
  const totalBytes = number(data?.totalBytes);
  const usedBytes = number(data?.usedBytes);
  return totalBytes && usedBytes != null && usedBytes <= totalBytes ? { totalBytes, usedBytes } : null;
}

// Keep only recognized, non-identifying values in this ephemeral view.
export function monitorSample(raw: unknown): MonitorSample | undefined {
  const data = record(raw);
  const sampledAt = number(data?.sampledAt, 8.64e15);
  if (!data || !sampledAt) return;
  const network = record(data.network);
  const gpus = Array.isArray(data.gpus) ? data.gpus.slice(0, 16).flatMap(raw => {
    const gpu = record(raw);
    const index = number(gpu?.index, 255);
    return index == null || !Number.isInteger(index) ? [] :
      [{ index, usagePercent: number(gpu?.usagePercent, 100), memory: capacity(gpu?.memory) }];
  }) : null;
  const disks = Array.isArray(data.disks) ? data.disks.slice(0, 26).flatMap(raw => {
    const disk = record(raw);
    const drive = disk?.drive;
    const totalBytes = number(disk?.totalBytes);
    const freeBytes = number(disk?.freeBytes);
    if (typeof drive !== 'string' || !/^[a-z]:$/i.test(drive) || !totalBytes || freeBytes == null || freeBytes > totalBytes) return [];
    return [{ drive: drive.toUpperCase(), totalBytes, freeBytes }];
  }) : null;
  const processes = Array.isArray(data.processes) ? data.processes.slice(0, 8).flatMap(raw => {
    const task = record(raw);
    if (!task || typeof task.kind !== 'string' || !Object.hasOwn(processNames, task.kind)) return [];
    const state: 'running' | 'unresponsive' | 'unknown' = task.state === 'running' || task.state === 'unresponsive' ? task.state : 'unknown';
    return [{ kind: task.kind as ProcessKind, state, elapsedSeconds: number(task.elapsedSeconds), memoryBytes: number(task.memoryBytes) }];
  }) : null;
  const count = number(data.processCount);
  return {
    sampledAt, cpuPercent: number(data.cpuPercent, 100), memory: capacity(data.memory), gpus, disks,
    network: network ? { rxBytesPerSec: number(network.rxBytesPerSec), txBytesPerSec: number(network.txBytesPerSec) } : null,
    processes, processCount: processes && count != null && Number.isInteger(count) && count >= processes.length ? count : null,
  };
}

export function addMonitorSample(history: MonitorSample[], sample: MonitorSample) {
  const last = history.at(-1);
  if (last && last.sampledAt >= sample.sampledAt) return history;
  // Do not imply continuity over a long offline or background interval.
  if (last && sample.sampledAt - last.sampledAt > 60_000) return [sample];
  return [...history.slice(-19), sample];
}

export function capacityPercent(value: Capacity | null) {
  return value && value.usedBytes / value.totalBytes * 100;
}

export function monitorBytes(bytes?: number | null) {
  if (bytes == null) return '—';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let index = 0;
  while (bytes >= 1024 && index < units.length - 1) { bytes /= 1024; index++; }
  return `${Number(bytes.toFixed(bytes < 100 && index ? 1 : 0))} ${units[index]}`;
}

export function processDuration(seconds: number | null) {
  if (seconds == null) return '时长未知';
  if (seconds < 60) return '不足 1 分钟';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} 小时 ${minutes % 60} 分` : `${Math.floor(hours / 24)} 天 ${hours % 24} 小时`;
}
