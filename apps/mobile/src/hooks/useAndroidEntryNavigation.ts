import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { useEffect, useLayoutEffect, useState } from 'react';
import { parseAttentionAction, type AttentionTarget } from '../lib/attention';
import { CodexBackground, type BackgroundAction } from '../lib/background';
import { AndroidEntryBarrier } from './androidEntryBarrier';
import { todayWidget } from '../lib/todayWidget';

export type AndroidEntry = { kind: 'training' }
  | { kind: 'todos'; id?: number }
  | { kind: 'mail'; id: string }
  | { kind: 'thread'; id: string; target?: AttentionTarget };

function validTodoId(id: unknown): id is number {
  return typeof id === 'number' && Number.isInteger(id) && id <= -1_000_000_000 && id > -2_000_000_000;
}

export function parseAndroidEntryUrl(url: string | undefined): LocalEntry | undefined {
  if (url === 'rovedock-widget://training') return { kind: 'training' };
  if (url === 'rovedock-widget://todos') return { kind: 'todos' };
  const match = /^rovedock-todo:\/\/open\/(-\d{10})$/.exec(url ?? '');
  const id = Number(match?.[1]);
  if (validTodoId(id)) return { kind: 'todos', id };
}

type EntryExtra = { threadId?: unknown; action?: unknown; trainingRest?: unknown; personalTodoId?: unknown; nonce?: unknown };
type LocalEntry = Extract<AndroidEntry, { kind: 'training' | 'todos' }>;

// '' means the initial config is loading. null means explicitly unpaired.
// The optional scope keeps the former two-argument hook usable.
export class AndroidEntryGate {
  private scope: string | null = '';
  private ready = false;
  private open: (entry: AndroidEntry) => void = () => {};
  private pending?: AndroidEntry;
  constructor(private readonly barrier?: Pick<AndroidEntryBarrier, 'allow' | 'dispose'>) {}
  private revision = 0;
  private nonces = new Set<string>();
  private last?: { key: string; at: number; nonce?: string };

  update(ready: boolean, open: (entry: AndroidEntry) => void, scope: string | null = 'legacy') {
    const initialBinding = this.scope === '' && scope !== null;
    if (this.scope !== scope && !initialBinding) {
      this.revision++;
      if (this.pending?.kind === 'thread' || this.pending?.kind === 'mail') {
        this.pending = undefined;
        this.barrier?.dispose();
      }
      this.last = undefined;
    }
    this.scope = scope;
    this.open = open;
    this.ready = ready && Boolean(scope);
    this.resume();
  }

  resume() {
    const entry = this.pending;
    if (!entry || (!this.ready && (entry.kind === 'mail' || entry.kind === 'thread'))) return;
    if (this.barrier && !this.barrier.allow(() => this.resume())) return;
    this.pending = undefined;
    this.open(entry);
  }

  local(entry: LocalEntry) {
    this.revision++;
    this.pending = entry;
    this.last = undefined;
    this.resume();
  }

  // A retained plugin action may resolve after a newer tap or a pairing change.
  pendingReceiver() {
    const revision = this.revision;
    return (action: BackgroundAction) => {
      if (revision === this.revision) this.notification(action);
    };
  }

  notification(extra?: EntryExtra) {
    if (validTodoId(extra?.personalTodoId)) return this.local({ kind: 'todos', id: extra.personalTodoId });
    if (extra?.trainingRest === true) return this.local({ kind: 'training' });
    if (!extra || this.scope === null) return;
    const nonce = typeof extra.nonce === 'string' && extra.nonce ? extra.nonce : undefined;
    if (nonce && this.nonces.has(nonce)) return;
    const action = typeof extra.action === 'string' ? extra.action : '';
    const mailId = /^openMail:([a-f0-9]{64})$/.exec(action)?.[1];
    let entry: AndroidEntry;
    if (mailId) entry = { kind: 'mail', id: mailId };
    else if (typeof extra.threadId === 'string' && extra.threadId && extra.threadId !== 'global') {
      entry = { kind: 'thread', id: extra.threadId, target: parseAttentionAction(action) };
    } else return;
    if (nonce) {
      this.nonces.add(nonce);
      if (this.nonces.size > 64) this.nonces.delete(this.nonces.values().next().value!);
    }
    // Older LocalNotifications payloads have no nonce. Coalesce only a short
    // duplicate of the same destination, including the specific approval target.
    const key = JSON.stringify(entry);
    const at = Date.now();
    if (this.last?.key === key && (!nonce || !this.last.nonce) && at - this.last.at < 1000) return;
    this.last = { key, at, nonce };
    this.revision++;
    // A second deliberate tap replaces the destination. Never auto-open an
    // intervening conversation just because its notification was also tapped.
    this.pending = entry;
    this.resume();
  }
}

export function useAndroidEntryNavigation(canReadRemote: boolean, open: (entry: AndroidEntry) => void, scope?: string | null) {
  const [barrier] = useState(() => new AndroidEntryBarrier());
  const [gate] = useState(() => new AndroidEntryGate(barrier));
  useLayoutEffect(() => { gate.update(canReadRemote, open, scope); }, [canReadRemote, open, scope, gate]);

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
        let latest: LocalEntry | undefined;
        do {
          changed = false;
          const { url } = await todayWidget.consumeEntry();
          latest = parseAndroidEntryUrl(url) ?? latest;
        } while (!disposed && changed);
        if (!disposed && latest) gate.local(latest);
      } catch { /* The next native entry signal can retry. */ }
      finally { reading = false; }
    };
    const entries = todayWidget.addListener('entryAvailable', () => { void launch(); });
    void entries.then(() => launch()).catch(() => undefined);
    const local = LocalNotifications.addListener('localNotificationActionPerformed', ({ notification }) => {
      if (!disposed) gate.notification(notification.extra as EntryExtra | undefined);
    });

    // Native Android both persists the tap and emits it. Drain the retained copy
    // even when the listener wins, so restarting the app cannot reopen it.
    const consume = async (receive: (action: BackgroundAction) => void) => {
      if (disposed) return;
      try {
        const { action } = await CodexBackground.consumePendingAction();
        if (!disposed && action) receive(action);
      } catch { /* Live actions can still arrive through the listener. */ }
    };
    const initial = gate.pendingReceiver();
    const listener = CodexBackground.addListener('notificationAction', action => {
      if (disposed) return;
      gate.notification(action);
      void consume(gate.pendingReceiver());
    });
    void listener.then(() => consume(initial), () => consume(initial));
    return () => {
      disposed = true;
      barrier.dispose();
      void Promise.allSettled([entries, local, listener].map(handle => handle.then(subscription => subscription.remove())));
    };
  }, [gate, barrier]);
}
