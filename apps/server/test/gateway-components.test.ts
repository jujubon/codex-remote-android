import type { WebSocket } from 'ws';
import type { ThreadSummary } from '@codex-mobile/protocol';
import { expect, it, vi } from 'vitest';
import { GatewayHistory } from '../src/gateway-history.js';
import { GatewayProjects } from '../src/gateway-projects.js';
import { ThreadIndexStore } from '../src/sync-state.js';

const desktop = vi.hoisted(() => ({ revision: 0, state: '', reads: 0 }));
vi.mock('node:fs/promises', async importActual => ({
  ...await importActual<typeof import('node:fs/promises')>(),
  stat: async () => ({ mtimeMs: desktop.revision, ctimeMs: 0, ino: 1, size: desktop.state.length }),
  readFile: async () => { desktop.reads++; return desktop.state; },
}));

it('commits one desktop snapshot at a time and preserves the last complete catalog through a partial write', async () => {
  const index = new ThreadIndexStore();
  const emit = vi.fn();
  const projects = new GatewayProjects('fixture', true, index, new Set(), new Set(['no-project']), emit);
  const t = { id: 'a', name: 'A', cwd: 'E:/second/work', updatedAt: 1, preview: '', modelProvider: 'fixture' } as ThreadSummary;
  const mobile = { ...t, id: 'no-project' };
  const other = { ...t, id: 'other', assistant: 'antigravity' as const, projectLabel: 'unchanged' };
  index.replace([t, mobile, other]);
  expect(projects.withDesktopSnapshotMembership({ ...t, projectId: 'prior' }).projectId).toBe('prior');
  const state = (roots: string[]) => {
    desktop.revision++;
    desktop.state = JSON.stringify({ 'local-projects': { p: { name: 'Shared', rootPaths: roots } } });
  };
  state(['D:/first', 'E:/second']);
  await Promise.all([projects.refreshProjectMembership(), projects.refreshProjectMembership()]);
  expect(desktop.reads).toBe(1);
  expect(emit).toHaveBeenCalledOnce();
  expect(index.get('a')).toMatchObject({ projectId: 'p', projectRoot: 'D:/first', projectLabel: 'Shared' });
  expect(index.get('no-project')).toMatchObject({ projectless: true });
  expect(index.get('other')).toEqual(other);
  desktop.revision++;
  desktop.state = '{"local-projects":';
  await projects.refreshProjectMembership();
  expect(projects.known).toBe(true);
  expect(emit).toHaveBeenCalledOnce();
  state(['E:/second', 'D:/first']);
  await projects.refreshProjectMembership();
  expect(index.get('a')).toMatchObject({ projectId: 'p', projectRoot: 'E:/second' });
  const version = index.currentVersion;
  state(['E:/second', 'D:/first', 'F:/added']);
  await projects.refreshProjectMembership();
  expect(emit).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'threads.delta', upserts: [],
    baseVersion: version, version, desktopProjectMap: [{ id: 'p', name: 'Shared', rootPaths: ['E:/second','D:/first','F:/added'] }] }));
});

it('pages with a bounded timeout and replays unsaved work, tools and the latest full turn in chronological order', async () => {
  const reply = { type: 'agentMessage', id: 'reply', phase: 'final_answer', text: 'done' };
  const cached = { id: 'seen', completedAt: 1_790_000_000, items: [reply] };
  const request = vi.fn().mockResolvedValue({ data: [{ ...cached, id: 'latest' },
    { id: 'active', status: 'inProgress', items: [] }, { id: 'tool', items: [{ type: 'commandExecution' }] },
    { id: 'comment', items: [{ ...reply, phase: 'commentary' }] }, cached], nextCursor: 'older', backwardsCursor: 'newer' });
  const send = vi.fn();
  const reader = new GatewayHistory({ request }, send);
  const page = await reader.readTurnsPage('one', 'cursor', 6, ['latest','active','tool','comment','seen'], 1, 3500, true);
  expect(request).toHaveBeenCalledWith('thread/turns/list',
    { threadId: 'one', cursor: 'cursor', limit: 6, sortDirection: 'desc', itemsView: 'full' }, 3500);
  expect(page.turns.map(x => x.id)).toEqual(['comment','tool','active','latest']);
  expect(page.history).toEqual({ nextCursor: 'older', backwardsCursor: 'newer', hasMore: true });
  expect(page.cachedTurns.map(x => x.id)).toEqual(['seen','latest']);
  const socket = {} as WebSocket;
  reader.replayCachedItems(socket, 'one', [cached]);
  expect(send).toHaveBeenCalledWith(socket, { type: 'event', method: 'item/completed',
    params: { threadId: 'one', turnId: 'seen', completedAtMs: 1_790_000_000_000, item: reply } });
});

it('does not treat a transient history read failure as permission to load an entire thread', async () => {
  const request = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockRejectedValueOnce(new Error('Unknown method'))
    .mockResolvedValueOnce({ thread: { id: 'a', turns: [{ id: 'old' }, { id: 'recent' }] } });
  const reader = new GatewayHistory({ request }, vi.fn());
  await expect(reader.readTurnsPage('a', null, 1)).rejects.toThrow('timeout');
  expect(request).toHaveBeenCalledOnce();
  const fallback = await reader.readTurnsPage('a', null, 1, [], 0, 4000, true);
  expect(request).toHaveBeenLastCalledWith('thread/read', { threadId: 'a', includeTurns: true }, 4000);
  expect(fallback.turns).toEqual([{ id: 'recent' }]);
  expect(fallback.history.hasMore).toBe(true);
});
