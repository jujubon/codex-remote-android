import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { CopilotOverview } from '../components/CopilotScreen';
import type { RemoteConfig } from '../lib/configStore';
import { deviceRequest } from '../lib/deviceTools';

type Account = CopilotOverview['account'];
type Threads = NonNullable<CopilotOverview['threads']>;
type Quotas = NonNullable<CopilotOverview['quotas']>;
type Read = 'status' | 'threads' | 'overview';
type Snapshot = {
  overview?: CopilotOverview;
  statusError?: string;
  listError?: string;
  quotaStatus?: string;
  checkedAt?: number;
};

const empty: Snapshot = {};
const emptySnapshot = () => empty;
const noSubscription = () => () => {};
const unavailable = '额度暂不可用，可点击刷新重试。';
const reason = (error: unknown) => error instanceof Error ? error.message : '无法核对 Copilot 账号，请稍后重试。';

// The session belongs to one connected route, not to a screen or a saved
// server URL. No identity, authorization code or chat title goes to storage.
export class CopilotSession {
  private value = empty;
  private listeners = new Set<() => void>();
  private generation = 0;
  private lastVerified = 0;
  private lastOverview = 0;
  private edits = 0;
  private pending?: { level: Read; result: Promise<void> };

  constructor(readonly device: RemoteConfig) {}

  snapshot = () => this.value;
  needsCheck = () => !!this.value.overview && Date.now() - this.lastVerified > 5 * 60_000;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(value: Snapshot) {
    this.value = value;
    this.listeners.forEach(listener => listener());
  }

  // Signing in/out invalidates even an in-flight verification on this route.
  reset(account?: Account) {
    this.generation++;
    this.lastVerified = this.lastOverview = 0;
    this.pending = undefined;
    this.publish(account ? { overview: { account } } : empty);
  }

  update(login: string | undefined, change: (current: CopilotOverview) => CopilotOverview) {
    const { overview } = this.value;
    if (!login || overview?.account.state !== 'connected' || overview.account.login !== login) return;
    const next = change(overview);
    if (next.threads !== overview.threads) this.edits++;
    this.publish({ ...this.value, overview: next });
  }

  // A transition from home to the assistant can happen halfway through a
  // refresh. Join it, or extend a narrower request only after it finishes.
  read(level: Read, reuseRecent = false): Promise<void> {
    // Opening a conversation can change the list. Always refresh on return.
    if (level === 'status') this.lastOverview = 0;
    const generation = this.generation;
    const pending = this.pending;
    if (pending) {
      if (level === 'status' || level === pending.level || pending.level === 'overview') return pending.result;
      return pending.result.then(() => {
        if (generation === this.generation && !this.value.statusError) return this.read(level, reuseRecent);
      });
    }
    const result = this.fetch(level, generation, reuseRecent).catch(error => {
      if (this.generation === generation) this.publish({ statusError: reason(error), quotaStatus: unavailable });
    }).finally(() => {
      if (this.pending?.result === result) this.pending = undefined;
    });
    this.pending = { level, result };
    return result;
  }

  private async fetch(level: Read, generation: number, reuseRecent: boolean) {
    const status = () => deviceRequest<Account>(this.device, 'copilot/status');
    let account = await status();
    const current = () => generation === this.generation;
    for (let attempt = 0; current() && attempt < 2; attempt++) {
      this.lastVerified = Date.now();
      const login = account.login;
      if (account.state !== 'connected' || !login) {
        this.publish({ overview: { account }, quotaStatus: account.state === 'unconfigured'
          ? '请先在电脑配置 Copilot。' : '请在助手页连接 GitHub Copilot。' });
        return;
      }

      const before = this.value.overview;
      const same = before?.account.state === 'connected' && before.account.login === login;
      const previous = same ? this.value : empty;
      const overview = { ...(same ? before : {}), account };
      this.publish({ ...previous, overview, statusError: undefined });
      if (level === 'status') return;
      // Even on rapid tab changes we checked the login above. Only the two
      // expensive reads may be skipped, never a manual refresh or retry.
      if (same && reuseRecent && level === 'overview' && this.lastVerified - this.lastOverview < 4000 &&
          overview.threads && overview.quotas && !previous.listError) return;

      const edits = this.edits;
      const [listed, usage] = await Promise.allSettled([
        deviceRequest<{ threads: Threads }>(this.device, 'copilot/threads'),
        level === 'overview' ? deviceRequest<{ quotas: Quotas }>(this.device, 'copilot/usage') : undefined,
      ]);
      if (!current()) return;
      // These two endpoints do not label their owner. Never publish either
      // result before checking the account again, including on a warm refresh.
      account = await status();
      if (!current()) return;
      if (account.state !== 'connected' || account.login !== login) {
        this.publish(empty);
        continue;
      }

      this.lastVerified = Date.now();
      const latest = this.value.overview;
      const threads = edits !== this.edits ? latest?.threads : listed.status === 'fulfilled'
        ? listed.value.threads : latest?.threads?.map(t => ({ ...t, state: undefined, startedAt: undefined, saveFailed: undefined }));
      const quotas = usage.status === 'fulfilled' ? usage.value?.quotas : undefined;
      if (level === 'overview') this.lastOverview = quotas && listed.status === 'fulfilled' ? this.lastVerified : 0;
      this.publish({
        overview: { ...latest, account, threads, quotas: quotas ?? latest?.quotas },
        checkedAt: quotas ? Date.now() : this.value.checkedAt,
        quotaStatus: level !== 'overview' ? this.value.quotaStatus : !quotas ? unavailable
          : quotas.length ? '' : 'GitHub 暂未提供额度数据。',
        listError: listed.status === 'rejected' ? reason(listed.reason) : undefined,
      });
      return;
    }
    if (current()) throw new Error('Copilot 账号已变化，请重新核对。');
  }
}

export function useCopilotSession(device: RemoteConfig | undefined, connectedAt?: number) {
  const [foreground, setForeground] = useState(() => typeof document === 'undefined' || !document.hidden);
  const session = useMemo(() => device && foreground ? new CopilotSession(device) : undefined,
    [device, connectedAt, foreground]);
  useEffect(() => {
    const visibility = () => {
      if (document.hidden) session?.reset();
      setForeground(!document.hidden);
    };
    document.addEventListener('visibilitychange', visibility);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      session?.reset();
    };
  }, [session]);
  return session;
}

export function useCopilotSnapshot(session: CopilotSession | undefined, view: Read | 'entry') {
  const level = view === 'entry' ? 'status' : view;
  // A direct jump can carry a private draft or an account-scoped bookmark.
  // Verify the destination before exposing either, even with a warm list.
  const entry = useMemo(() => view === 'entry' || session?.needsCheck() ? { session } : undefined, [session, view]);
  const [verified, setVerified] = useState<typeof entry>();
  const snapshot = useSyncExternalStore(session?.subscribe ?? noSubscription, session?.snapshot ?? emptySnapshot, session?.snapshot ?? emptySnapshot);
  useEffect(() => {
    let active = true;
    void session?.read(level, true).then(() => { if (active && entry) setVerified(entry); });
    return () => { active = false; };
  }, [session, level, entry]);
  useEffect(() => {
    if (!session) return;
    const retry = snapshot.statusError || (level !== 'status' && snapshot.listError);
    const running = level !== 'status' && snapshot.overview?.threads?.some(t => t.state === 'running');
    if (!retry && !running) return;
    const timer = window.setTimeout(() => void session.read(retry ? level : 'threads'), retry ? 20_000 : 6000);
    return () => window.clearTimeout(timer);
  }, [snapshot, level, session]);
  return entry && entry !== verified ? empty : snapshot;
}
