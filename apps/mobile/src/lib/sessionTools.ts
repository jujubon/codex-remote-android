import type { ConnectionStats } from './reconnectPolicy';

export interface RoutePoint { at: number; name: string; rtt?: number | 'timeout'; note?: string }
export function routeSample(stats: ConnectionStats | undefined, connected: boolean, name: string): RoutePoint {
  const value = stats?.active && stats.rtt[stats.active];
  return { at: Date.now(), name: connected ? name : '未连接',
    note: connected ? (stats?.lightHistory ? '轻量恢复，优先加载最近两轮' : undefined) : stats?.disconnectReason,
    rtt: connected && !stats?.testing && (value === 'timeout' || (typeof value === 'number' && Number.isFinite(value))) ? value : undefined };
}
export function recordRoute(rows: RoutePoint[], next: RoutePoint) {
  const last = rows[0];
  if (last && last.name === next.name && last.rtt === next.rtt && last.note === next.note) return rows;
  return [next, ...rows].slice(0, 24);
}

export interface LocalClip { text: string; fixed: boolean }
export function keepClip(rows: LocalClip[], text: string) {
  if (!text.trim() || text.length > 4000 || rows.some(r => r.text === text && r.fixed)) return rows;
  return [...rows.filter(r => r.fixed), { text, fixed: false }, ...rows.filter(r => !r.fixed && r.text !== text)].slice(0, 12);
}
