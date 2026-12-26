import { expect, it } from 'vitest';
import { recentDirectories } from '../src/lib/chatLocation';
import { noticeGroups } from '../src/lib/noticeGroups';
import { defaultWorkbenchLayout, reorderWorkbench } from '../src/lib/workbenchLayout';
import { sortCockpitAccounts } from '../src/lib/cockpitQuota';

it('offers the primary desktop root from current directories only, respecting provider, conflict and child filters', () => {
  const paths = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map(name => ({ path: 'D:/' + name, name, ambiguous: name === 'C' }));
  const threads = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'missing'].map((name, i) => ({
    cwd: 'D:/' + name, assistant: name === 'E' ? 'antigravity' as const : 'codex' as const,
    updatedAt: 1700000000 + i, projectRoot: name === 'G' ? 'D:/A' : undefined,
    projectless: name === 'D', parentThreadId: name === 'F' ? 'p' : null,
  }));
  expect(recentDirectories(paths, threads, 'codex').map(p => p.name)).toEqual(['A','B']);
  expect(recentDirectories(paths, threads, 'antigravity').map(p => p.name)).toEqual(['E']);
});

it('filters unread before grouping, keeps latest day per thread, handles calendar boundaries without mutating the inbox', () => {
  const now = new Date(2026, 0, 1, 0, 8);
  const base = { threadId: 'a', id: 1, kind: 'input' as const, at: now.getTime() - 600000, read: false };
  const events = [base, { ...base, id: 2, read: true, at: now.getTime() }, { ...base, threadId: 'b', id: 3, at: now.getTime() - 12 }];
  expect(noticeGroups(events, false, now).map(v => [v.id, v.day, v.entries.length])).toEqual([['a','今天',2],['b','今天',1]]);
  expect(noticeGroups(events, true, now).map(v => [v.id, v.day])).toEqual([['b','今天'],['a','昨天']]);
  expect(events[0]).toBe(base);
});

it('drag reordering skips unavailable tools, leaves hidden state alone and ignores invalid drop positions', () => {
  const original = defaultWorkbenchLayout();
  const available = { mail: false, notes: true };
  original.hiddenTools.push('notes');
  const tools = reorderWorkbench(original, 'tools', 3, 0, available);
  expect(tools.toolOrder).toEqual(['notes','todos','mail','training','backup']);
  expect(tools.hiddenTools).toEqual(['notes']);
  const modules = reorderWorkbench(tools, 'modules', 0, 3, available);
  expect(modules.modules.map(m => m.id)).toEqual(['continue','usage','shortcuts','running']);
  expect(reorderWorkbench(tools, 'modules', -1, 3, available)).toBe(tools);
  expect(original.modules[0]?.id).toBe('running');
});

it('can surface current accounts or soonest expiry without treating missing dates as expired', () => {
  const list = [undefined, 200, 100].map((subscriptionUntil, index) =>
    ({ subscriptionUntil, key: String(index), label: 'test', current: index === 1 }));
  expect(sortCockpitAccounts(list, 'expiry').map(a => a.key)).toEqual(['2','1','0']);
  expect(sortCockpitAccounts(list, 'current').map(a => a.key)).toEqual(['1','0','2']);
});
