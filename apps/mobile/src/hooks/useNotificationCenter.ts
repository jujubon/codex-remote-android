import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { Capacitor } from '@capacitor/core';
import type { RemoteConfig } from '../lib/configStore';
import { CodexBackground } from '../lib/background';
import { notificationId, NotificationCenterStore, type AlertMode } from '../lib/notificationCenter';

export function useNotificationCenter(config: RemoteConfig | null, turnIds: Record<string, string>) {
  const store = useMemo(() => new NotificationCenterStore(config), [config]);
  const snapshot = useSyncExternalStore(store.subscribe, store.snapshot);
  useEffect(() => {
    let live = true;
    let remove: (() => Promise<void>) | undefined;
    const refresh = () => { if (!document.hidden) store.refresh(); };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    if (Capacitor.isNativePlatform()) {
      void CodexBackground.addListener('threadNotificationsChanged', refresh).then(handle => {
        if (!live) void handle.remove();
        else remove = () => handle.remove();
      }).catch(() => undefined);
    }
    store.refresh();
    return () => {
      live = false;
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
      void remove?.();
    };
  }, [store]);
  useEffect(() => {
    const expiries = snapshot.preferences.flatMap(p => p.until ? [p.until] : []);
    const oldest = snapshot.events.at(-1);
    if (oldest) expiries.push(oldest.at + 14 * 86_400_000);
    if (!expiries.length) return;
    const timer = window.setTimeout(store.refresh, Math.max(1000, Math.min(...expiries) - Date.now() + 50));
    return () => window.clearTimeout(timer);
  }, [snapshot, store]);

  return {
    ...snapshot,
    store,
    turnIds,
    unread: snapshot.events.filter(e => !e.read).length,
    read: (threadId?: string) => store.send({ action: 'read', threadId, through: snapshot.events[0]?.at ?? 0 }),
    set: (threadId: string, mode: AlertMode) => store.send({
      action: 'set', threadId, mode,
      target: mode === 'turn' && turnIds[threadId] ? notificationId(`turn:${threadId}:${turnIds[threadId]}`) : undefined,
    }),
  };
}

export type NotificationCenter = ReturnType<typeof useNotificationCenter>;
