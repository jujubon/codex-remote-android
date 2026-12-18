import type { EmqxTraffic } from '../types/protocol';

export const modes = { smart: '智能选择', fast: '速度优先', save: '节省额度', normal: '仅原有线路', mqtt: '仅 EMQX（测试）' };
export type Mode = keyof typeof modes;
export type Kind = 'local' | 'primary' | 'backup' | 'emqx';
export type RouteStats = {
  rtt: Partial<Record<Kind, number | null | 'timeout' | 'skipped'>>;
  traffic?: EmqxTraffic;
  active?: Kind;
  cellular?: boolean;
  testing?: boolean;
};
export const reserve = ['正常使用','适度节流','优先原线路','仅断线备用','应急保留'] as const;
export function budget(traffic?: EmqxTraffic, now = new Date()) {
  const month = now.getFullYear() + '-' + String(now.getMonth()+1).padStart(2, '0');
  const used = traffic?.month === month ? traffic.bytes / 1e9 : 0;
  const days = new Date(now.getFullYear(),now.getMonth()+1,0).getDate();
  const elapsed = Math.max(1, now.getDate()-1 + now.getHours()/24);
  const projected = used * days / elapsed;
  const tier = used >= .95 ? 4 : used >= .90 ? 3 : used >= .75 ? 2
    : used >= .5 || (used > .08 && projected > 1) ? 1 : 0;
  return { tier, projected, used, today: traffic?.month === month && traffic.day === now.getDate() ? traffic.today : 0 };
}
export function preferRelay(normal: number, mqtt: number, mode: Mode, tier: number) {
  if (mode === 'normal') return false;
  if (mode === 'mqtt') return true;
  if (tier >= 3 || mode === 'save') return false;
  if (tier === 2) return normal >= 600 && mqtt < normal * .5;
  if (mode === 'fast') return mqtt < normal;
  return normal - mqtt >= (tier === 1 ? 180 : 100) && mqtt <= normal * (tier === 1 ? .55 : .7);
}
export function parseMode(mode: string | null | undefined): Mode {
  return mode && Object.hasOwn(modes, mode) ? mode as Mode : 'smart';
}
