import type { RemoteThread } from '../types/protocol';

export const projectPeriods = { all: '不限时间', today: '今天', week: '近 7 天', month: '近 30 天' };
export type ProjectPeriod = keyof typeof projectPeriods;
export const clearFilters = { project: '', period: 'all' as ProjectPeriod, failed: false };
export type ProjectPreferences = typeof clearFilters & { pinned: string[] };
type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

const key = (scope: string) => 'codex-mobile.project-preferences.v1.' + scope;

export function readProjectPreferences(scope?: string, storage?: StorageLike): ProjectPreferences {
  const empty = { ...clearFilters, pinned: [] };
  if (!scope) return empty;
  try {
    const value = JSON.parse((storage ?? window.localStorage).getItem(key(scope)) ?? '{}');
    return {
      pinned: Array.isArray(value.pinned) ? value.pinned.filter((id: unknown) => typeof id === 'string' && id.length > 0) : [],
      project: typeof value.project === 'string' ? value.project : '',
      period: typeof value.period === 'string' && Object.hasOwn(projectPeriods, value.period) ? value.period : 'all',
      failed: value.failed === true,
    };
  } catch { return empty; }
}

export function saveProjectPreferences(scope: string | undefined, preferences: ProjectPreferences, storage?: StorageLike) {
  if (!scope) return;
  try { (storage ?? window.localStorage).setItem(key(scope), JSON.stringify(preferences)); }
  catch { /* Keep filters and pins usable in memory. */ }
}

export function togglePin(pinned: string[], id: string) {
  return pinned.includes(id) ? pinned.filter(item => item !== id) : [id, ...pinned];
}

export function periodStart(period: ProjectPeriod, now = new Date()) {
  if (period === 'all') return -Infinity;
  const days = period === 'today' ? 1 : period === 'week' ? 7 : 30;
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1).getTime();
}

export function matchesProjectFilters(thread: Pick<RemoteThread, 'state' | 'updatedAt'>, id: string,
  filters: typeof clearFilters, start: number) {
  return (!filters.project || filters.project === id)
    && (!filters.failed || thread.state === 'error')
    && thread.updatedAt >= start;
}
