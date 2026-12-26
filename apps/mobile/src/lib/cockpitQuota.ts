import { cockpitWindows, isCodexPro, type CockpitQuotaWindow } from '../../../../packages/protocol/src/codex-quota';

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
  original: '默认顺序', current: '当前账号优先', expiry: '订阅较早到期优先', hourly: '短期剩余从高到低', weekly: '周剩余从高到低', reset: '最早重置在前',
} as const;
export type QuotaSort = keyof typeof quotaSortOptions;

export function accountWindows(account: CockpitAccount) {
  return cockpitWindows(account.quota?.windows ?? [], account.plan ?? account.quota?.plan);
}

const minute = 60_000;
const day = 24 * 60 * minute;
const subscriptionDate = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
export const lowQuota = 20;

export function subscriptionInfo(account: CockpitAccount, now: number) {
  const until = account.subscriptionUntil;
  const plan = account.plan ?? account.quota?.plan;
  if (!until || !Number.isFinite(new Date(until).getTime())) {
    return { label: plan?.toLowerCase() === 'free' ? '免费版' : '有效期未知' };
  }
  const date = subscriptionDate.format(until);
  const remaining = until - now;
  const days = Math.floor(remaining / day);
  return { label: remaining <= 0 ? '已到期' : days ? `剩余 ${days} 天` : '不足 1 天',
    date, warning: remaining <= 3 * day };
}

export function quotaCountdown(reset: number, now: number) {
  const mins = Math.ceil((reset - now) / minute);
  if (mins <= 0) return '已到重置时间，请刷新';
  const hours = Math.floor(mins / 60);
  if (hours >= 24) return `${Math.floor(hours / 24)} 天${hours % 24 ? ` ${hours % 24} 小时` : ''}后`;
  if (hours) return `${hours} 小时${mins % 60 ? ` ${mins % 60} 分` : ''}后`;
  return `${mins} 分钟后`;
}

// Compare the most constrained window of each account. Percentages describe
// relative headroom, not an absolute number of requests across different plans.
export function recommendCockpitAccount(accounts: CockpitAccount[], now: number) {
  const candidates = accounts.flatMap(account => {
    const { quota, subscriptionUntil } = account;
    if (quota?.status !== 'available' || !quota.checkedAt || !Number.isFinite(quota.checkedAt)
      || quota.checkedAt < now - 60 * minute || quota.checkedAt > now + 5 * minute
      || subscriptionUntil != null && subscriptionUntil <= now) return [];
    const windows = accountWindows(account);
    const plan = account.plan ?? quota.plan;
    const pro = isCodexPro(plan);
    const weekly = windows.find(w => w.minutes === 10080 || !w.minutes && w.kind === 'weekly');
    const hourly = windows.find(w => w.minutes === 300 || !w.minutes && w.kind === 'hourly');
    if (!weekly || !pro && !hourly && plan?.toLowerCase() !== 'free') return [];
    if (windows.some(w => w.remainingPercent <= lowQuota || (w.resetsAt != null && w.resetsAt <= now))) return [];
    const minimum = Math.min(...windows.map(w => w.remainingPercent));
    return [{ account, minimum, weekly: weekly.remainingPercent }];
  });
  // Keep the current account on a tie, regardless of the user's list sorting.
  const best = candidates.sort((a, b) => b.minimum - a.minimum ||
    Number(b.account.current) - Number(a.account.current) || b.weekly - a.weekly)[0];
  if (!best) return undefined;
  return { key: best.account.key, reason: candidates.length === 1
    ? `近 1 小时的完整记录中，只有此账号各项剩余额度均高于 ${lowQuota}%`
    : `按近 1 小时记录比较，此账号最低一项仍剩 ${best.minimum}%，排名第一` };
}

export function sortCockpitAccounts(accounts: CockpitAccount[], sort: QuotaSort, now = Date.now()) {
  if (sort === 'original') return accounts;
  const scored = accounts.map(account => {
    if (sort === 'current') return { account, score: account.current ? 0 : 1 };
    if (sort === 'expiry') return { account, score: account.subscriptionUntil || Infinity };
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
