import { expect, it } from 'vitest';
import { clearFilters, matchesProjectFilters, periodStart, readProjectPreferences, saveProjectPreferences, togglePin } from '../src/lib/projectPreferences';

it('remembers filters and most recently pinned project only for its pairing', () => {
  const data = new Map<string, string>();
  const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) };
  const pinned = togglePin(['desktop:b'], 'desktop:a');
  expect(pinned).toEqual(['desktop:a', 'desktop:b']);
  const preferences = { pinned, period: 'week' as const, project: 'desktop:a', failed: true };
  saveProjectPreferences('codex:host1', preferences, storage);
  expect(readProjectPreferences('codex:host1', storage)).toEqual(preferences);
  expect(readProjectPreferences('codex:host2', storage)).toEqual({ ...clearFilters, pinned: [] });
  expect(togglePin(pinned, 'desktop:a')).toEqual(['desktop:b']);
  saveProjectPreferences(undefined, preferences, storage);
  expect(data.size).toBe(1);
});

it('recovers safely from malformed or unavailable storage', () => {
  for (const value of ['null', '{', '{"period":"constructor","pinned":[false,null],"project":{},"failed":1}']) {
    const storage = { getItem: () => value, setItem: () => { throw new Error('quota'); } };
    expect(readProjectPreferences('host', storage)).toEqual({ ...clearFilters, pinned: [] });
    expect(() => saveProjectPreferences('host', { ...clearFilters, pinned: [] }, storage)).not.toThrow();
  }
});

it('combines project, failure and local calendar cutoff including the first midnight', () => {
  const now = new Date(2026, 11, 3, 10, 22);
  expect(periodStart('today', now)).toBe(new Date(2026, 11, 3).getTime());
  expect(periodStart('month', now)).toBe(new Date(2026, 10, 4).getTime());
  const start = periodStart('week', now);
  expect(start).toBe(new Date(2026, 10, 27).getTime());
  const filters = { period: 'week' as const, project: 'desktop:a', failed: true };
  const thread = { updatedAt: start, state: 'error' as const };
  expect(matchesProjectFilters(thread, 'desktop:a', filters, start)).toBe(true);
  expect(matchesProjectFilters(thread, 'desktop:b', filters, start)).toBe(false);
  expect(matchesProjectFilters({ ...thread, updatedAt: start - 1 }, 'desktop:a', filters, start)).toBe(false);
  expect(matchesProjectFilters({ ...thread, state: 'idle' }, 'desktop:a', filters, start)).toBe(false);
  expect(matchesProjectFilters(thread, '无项目对话', clearFilters, periodStart('all'))).toBe(true);
});
