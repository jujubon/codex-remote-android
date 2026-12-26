import { cockpitWindows, type CockpitQuotaWindow } from '../../../../packages/protocol/src/codex-quota';

export type CockpitQuota = {
  status: 'available' | 'stale' | 'failed' | 'unavailable';
  checkedAt: number | null;
  plan?: string;
  windows: CockpitQuotaWindow[];
};

export type CockpitAccount = {
  key: string;
  label: string;
  plan?: string;
  subscriptionUntil?: number;
  current: boolean;
  quota?: CockpitQuota;
};

export const quotaSortOptions = {
  original: '默认顺序', hourly: '短期剩余从高到低', weekly: '周剩余从高到低', reset: '最早重置在前',
} as const;
export type QuotaSort = keyof typeof quotaSortOptions;

export function accountWindows(account: CockpitAccount) {
  return cockpitWindows(account.quota?.windows ?? [], account.plan ?? account.quota?.plan);
}

export function sortCockpitAccounts(accounts: CockpitAccount[], sort: QuotaSort, now = Date.now()) {
  if (sort === 'original') return accounts;
  const scored = accounts.map(account => {
    const windows = accountWindows(account);
    // Unavailable values sort last. A measured zero is valid, and Pro has
    // no comparable short window, even when legacy snapshots still carry it.
    if (sort === 'reset') {
      const future = windows.flatMap(w => w.resetsAt && w.resetsAt > now ? [w.resetsAt] : []);
      return { account, score: Math.min(...future) };
    }
    const percent = windows.find(w => w.kind === sort)?.remainingPercent;
    return { account, score: percent == null ? Infinity : -percent };
  });
  return scored.sort((a, b) => a.score === b.score ? 0 : a.score - b.score).map(row => row.account);
}
