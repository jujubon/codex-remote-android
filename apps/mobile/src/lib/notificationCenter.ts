import { Capacitor } from '@capacitor/core';
import { CodexBackground } from './background';
import type { RemoteConfig } from './configStore';

export const eventLabels = {
  approval: '等待审批', input: '等待回答', queue: '队列待处理', compaction: '上下文压缩失败',
  completed: '本轮已完成', interrupted: '本轮已中断', failed: '执行失败', quota: '额度达到上限',
};
export type EventKind = keyof typeof eventLabels;
export type AlertMode = 'default' | 'pending' | 'turn' | 'mute';
export type AlertPreference = { threadId: string; mode: AlertMode; until?: number; target?: number };
export type AlertEvent = { threadId: string; id: number; kind: EventKind; at: number; read: boolean; silent?: boolean };
export interface NotificationSnapshot { events: AlertEvent[]; preferences: AlertPreference[] }
export type RecordNotice = (threadId: string, id: number, kind: EventKind) => Promise<boolean>;
export type CenterCommand = { action: 'snapshot' } | { action: 'read'; threadId?: string; through: number; selected?: Pick<AlertEvent,'id' | 'threadId' | 'kind' | 'at'>[] }
  | ({ action: 'set' } & Pick<AlertPreference, 'threadId' | 'mode' | 'target'>)
  | ({ action: 'record' } & Pick<AlertEvent, 'threadId' | 'id' | 'kind'>);

const hour = 3_600_000;
const prefix = 'rovedock.notification-center.';
export const noticeKey = (e: Pick<AlertEvent,'id' | 'threadId' | 'kind' | 'at'>) =>
  JSON.stringify([e.threadId, e.id, e.kind, e.at]);
export const emptyCenter: NotificationSnapshot = { events: [], preferences: [] };

export function notificationId(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) hash = ((hash << 5) - hash + value.charCodeAt(index)) | 0;
  if (hash === -2147483648) return 1;
  return Math.abs(hash || 1);
}

// Same binding as CodexBackgroundSocket. A route failover does not change this key.
export async function notificationScope({ serverUrl, pairingToken }: RemoteConfig): Promise<string> {
  const material = new TextEncoder().encode(serverUrl.trim() + '\0' + pairingToken);
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', material))));
}

// Browser counterpart of ThreadNotificationCenter. Android uses a single native
// store so the foreground and background cannot overwrite one another's state.
export function applyCenterCommand(previous: NotificationSnapshot, command: CenterCommand, now: number) {
  let events = previous.events.filter(e => e.at > now - 14 * 24 * hour);
  let preferences = previous.preferences.filter(p => !p.until || p.until > now);
  let notify = true;
  if (command.action === 'read') {
    const selected = command.selected && new Set(command.selected.map(noticeKey));
    events = events.map(event => (!selected || selected.has(noticeKey(event))) && event.at <= command.through && (!command.threadId || event.threadId === command.threadId)
      ? { ...event, read: true } : event);
  } else if (command.action === 'set') {
    const { threadId, mode, target } = command;
    preferences = preferences.filter(p => p.threadId !== threadId);
    if (mode === 'turn' && !target) throw new Error('本轮编号尚未同步。');
    if (mode !== 'default') preferences.push({ threadId, mode,
      ...(mode === 'mute' ? { until: now + hour } : mode === 'turn' ? { until: now + 24 * hour, target } : {}) });
  } else if (command.action === 'record') {
    const { threadId, id, kind } = command;
    const pending = kind === 'approval' || kind === 'input' || kind === 'queue';
    const terminal = !pending && kind !== 'compaction';
    const preference = preferences.find(p => p.threadId === threadId);
    const matched = terminal && preference?.mode === 'turn' && preference.target === id;
    notify = !preference || (preference.mode === 'pending' && pending) || matched;
    if (matched) preferences = preferences.filter(p => p !== preference);
    const duplicate = events.find(e => e.threadId === threadId && e.id === id && e.kind === kind
      && (terminal || now - e.at < 6 * 60_000));
    if (terminal && duplicate?.silent) notify = false;
    if (!duplicate) events = [{ threadId, id, kind, at: now, read: false, silent: !notify }, ...events].slice(0, 150);
  }
  return { events, preferences, notify };
}

export function clearWebNotificationCenter() {
  if (Capacitor.isNativePlatform() || typeof window === 'undefined') return;
  for (const key of Object.keys(window.localStorage)) if (key.startsWith(prefix)) window.localStorage.removeItem(key);
}

export class NotificationCenterStore {
  private readonly scope: Promise<string>;
  private current = emptyCenter;
  private revision = 0;
  private disposed = false;
  private listeners = new Set<() => void>();

  constructor(config: RemoteConfig | null) {
    this.scope = config ? notificationScope(config).catch(() => '') : Promise.resolve('');
  }
  snapshot = () => this.current;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  dispose() {
    this.disposed = true;
    this.current = emptyCenter;
    this.listeners.forEach(listener => listener());
  }

  async send(command: CenterCommand) {
    const scope = await this.scope;
    if (this.disposed) return false;
    if (!scope) {
      if (command.action === 'set') throw new Error('请先连接电脑。');
      return true;
    }
    const revision = ++this.revision;
    let next: NotificationSnapshot & { notify: boolean };
    if (Capacitor.isNativePlatform()) {
      next = await CodexBackground.threadNotifications({ scope, ...command });
    } else {
      const key = prefix + scope;
      const saved = window.localStorage.getItem(key);
      next = applyCenterCommand(saved ? JSON.parse(saved) : emptyCenter, command, Date.now());
      const encoded = JSON.stringify({ preferences: next.preferences, events: next.events });
      if (saved && !next.events.length && !next.preferences.length) window.localStorage.removeItem(key);
      else if ((saved || command.action !== 'snapshot') && saved !== encoded) window.localStorage.setItem(key, encoded);
    }
    if (this.disposed) return false;
    if (revision === this.revision) {
      this.current = { preferences: next.preferences, events: next.events };
      this.listeners.forEach(listener => listener());
    }
    return next.notify;
  }

  refresh = () => { void this.send({ action: 'snapshot' }).catch(() => undefined); };
  record: RecordNotice = (threadId, id, kind) => {
    if (!threadId) return Promise.resolve(true);
    return this.send({ action: 'record', threadId, id, kind }).catch(() => {
      // If the journal is temporarily unavailable, honor the last known choice.
      if (this.disposed) return false;
      return applyCenterCommand(this.current, { action: 'record', threadId, id, kind }, Date.now()).notify;
    });
  };
}
