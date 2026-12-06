import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { useEffect, useRef } from 'react';
import { parseAttentionAction, type AttentionTarget } from '../lib/attention';
import { CodexBackground } from '../lib/background';
import { todayWidget } from '../lib/todayWidget';

export type AndroidEntry = { kind: 'training' }
  | { kind: 'todos'; id?: number }
  | { kind: 'mail'; id: string }
  | { kind: 'thread'; id: string; target?: AttentionTarget };

function validTodoId(id: unknown): id is number {
  return typeof id === 'number' && Number.isInteger(id) && id <= -1_000_000_000 && id > -2_000_000_000;
}

export function parseAndroidEntryUrl(url: string | undefined): AndroidEntry | undefined {
  if (url === 'rovedock-widget://training') return { kind: 'training' };
  if (url === 'rovedock-widget://todos') return { kind: 'todos' };
  const match = /^rovedock-todo:\/\/open\/(-\d{10})$/.exec(url ?? '');
  const id = Number(match?.[1]);
  if (validTodoId(id)) return { kind: 'todos', id };
}

export function useAndroidEntryNavigation(canReadRemote: boolean, open: (entry: AndroidEntry) => void) {
  const current = useRef(open);
  const lastNonce = useRef<string | undefined>(undefined);
  useEffect(() => { current.current = open; }, [open]);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let disposed = false;
    let reading = false;
    let changed = false;
    const launch = async () => {
      if (disposed) return;
      changed = true;
      if (reading) return;
      reading = true;
      try {
        let latest: AndroidEntry | undefined;
        do {
          changed = false;
          const { url } = await todayWidget.consumeEntry();
          latest = parseAndroidEntryUrl(url) ?? latest;
        } while (!disposed && changed);
        if (!disposed && latest) current.current(latest);
      } catch { /* The next native entry signal can retry. */ }
      finally { reading = false; }
    };
    const entries = todayWidget.addListener('entryAvailable', () => { void launch(); });
    void entries.then(() => launch()).catch(() => undefined);
    const local = LocalNotifications.addListener('localNotificationActionPerformed', ({ notification }) => {
      if (disposed) return;
      const extra = notification.extra as { threadId?: unknown; action?: unknown; trainingRest?: unknown; personalTodoId?: unknown } | undefined;
      if (validTodoId(extra?.personalTodoId)) current.current({ kind: 'todos', id: extra.personalTodoId });
      else if (extra?.trainingRest === true) current.current({ kind: 'training' });
      else if (typeof extra?.threadId === 'string' && extra.threadId !== 'global') {
        current.current({ kind: 'thread', id: extra.threadId, target: parseAttentionAction(extra.action) });
      }
    });
    return () => {
      disposed = true;
      void Promise.allSettled([entries.then(handle => handle.remove()), local.then(handle => handle.remove())]);
    };
  }, []);

  useEffect(() => {
    if (!canReadRemote || !Capacitor.isNativePlatform()) return;
    let disposed = false;
    const openRemote = (action: { threadId?: string; nonce?: string; action?: string }) => {
      if (disposed || action.nonce && action.nonce === lastNonce.current) return;
      if (action.nonce) lastNonce.current = action.nonce;
      const mailId = /^openMail:([a-f0-9]{64})$/.exec(action.action ?? '')?.[1];
      if (mailId) current.current({ kind: 'mail', id: mailId });
      else if (action.threadId && action.threadId !== 'global') {
        current.current({ kind: 'thread', id: action.threadId, target: parseAttentionAction(action.action) });
      }
    };
    const listener = CodexBackground.addListener('notificationAction', openRemote);
    void CodexBackground.consumePendingAction().then(({ action }) => { if (action) openRemote(action); }).catch(() => undefined);
    return () => { disposed = true; void listener.then(handle => handle.remove()).catch(() => undefined); };
  }, [canReadRemote]);
}
