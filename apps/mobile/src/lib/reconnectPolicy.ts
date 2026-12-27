import type { RouteStats } from './routePolicy';

export type ConnectionStats = RouteStats & { disconnectReason?: string; lightHistory?: boolean };

// Close text comes from the remote peer. Keep only known causes, never its raw strings.
export function closeReason(code: number, reason?: string): string {
  if (code === 1013 && reason === 'send queue full') return '电脑发送队列已满';
  if (code === 1013 && reason === 'send queue timeout') return '电脑发送超时';
  if (code === 1011 && reason === 'send failed') return '电脑发送失败';
  if (code === 1009) return '单条消息过大';
  if (code === 1000) return '对端关闭连接';
  if (code === 1001) return '对端离线';
  if (code === 4410) return '设备权限变更';
  if (code === 4403) return '设备授权已撤销';
  return '连接意外中断' + (Number.isInteger(code) && code >= 1000 && code < 5000 ? '（' + code + '）' : '');
}

// A welcome can be followed immediately by a failed history transfer. Only a
// matching heartbeat on a stable connection resets the automatic retry budget.
export class ReconnectPolicy {
  private welcomedAt = 0;
  private attempts = 0;
  private interruptions = 0;
  get lightHistory() { return this.interruptions >= 2; }
  welcome() { this.welcomedAt = Date.now(); }
  interrupted(oversize = false) {
    this.interruptions = oversize ? 2 : this.interruptions + 1;
  }
  confirmed() {
    if (Date.now() - this.welcomedAt < 20_000) return;
    this.interruptions = 0;
    this.attempts = 0;
  }
  retryDelay() {
    const delay = Math.min(20_000, 800 * 2 ** this.attempts);
    this.attempts = Math.min(this.attempts + 1, 5);
    return delay + Math.floor(Math.random() * 400);
  }
}
