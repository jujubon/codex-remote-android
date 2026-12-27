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
  if (last?.name === next.name && last.note === next.note && next.at - last.at < 60 * 60_000)
    return [next, ...rows.slice(1)];
  return [next, ...rows].slice(0, 24);
}

export interface LocalClip { text: string; fixed: boolean }
export function keepClip(rows: LocalClip[], text: string) {
  if (!text.trim() || text.length > 4000 || rows.some(r => r.text === text && r.fixed)) return rows;
  return [...rows.filter(r => r.fixed), { text, fixed: false }, ...rows.filter(r => !r.fixed && r.text !== text)].slice(0, 12);
}

const historyKey = 'rovedock.route.changes.v1.';
export function readRouteHistory(scope: string): RoutePoint[] {
  try {
    const rows = JSON.parse(localStorage.getItem(historyKey + scope) ?? '[]') as RoutePoint[];
    return rows.filter(r => r && typeof r.name === 'string' && Number.isFinite(r.at) && r.at <= Date.now() && Date.now() - r.at < 7 * 86400000 &&
      (!r.note || typeof r.note === 'string') && (r.rtt === undefined || r.rtt === 'timeout' || Number.isFinite(r.rtt))).slice(0, 24);
  } catch { return []; }
}

export function saveRouteHistory(scope: string, rows: RoutePoint[]) {
  // Only category names and normalized diagnostics. Never store addresses or peer error strings.
  const safe = rows.slice(0,24).filter(r => Date.now() - r.at < 7 * 86400000 && ['主线路', '备用线路', '局域网', 'EMQX', '未连接'].includes(r.name))
    .map(({ at, name, rtt, note }) => ({ at, name, rtt, note: note && /^[一-鿿0-9（），、 ]{1,48}$/.test(note) ? note : undefined }));
  try { if (scope) localStorage.setItem(historyKey + scope, JSON.stringify(safe)); } catch { /* Session view still available. */ }
}
export function forgetRouteHistory(scope?: string) {
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const key = localStorage.key(i);
    if (key?.startsWith(historyKey) && (!scope || key === historyKey + scope)) localStorage.removeItem(key);
  }
}
