import { describe, expect, it } from 'vitest';
import { displayThreadProjects, hasPartialProjects, preserveIndexedProject } from '../src/lib/threadProjects';
import { resumeThreadIndex } from '../src/lib/remoteCache';
import {
  PROJECT_AUTO_COLLAPSE_THRESHOLD,
  PROJECT_COLLAPSE_STORAGE_KEY,
  defaultProjectCollapsed,
  groupThreadsByCwd,
  visibleInHistory,
  projectCollapsed,
  readProjectCollapsePreferences,
  toggleProjectCollapsePreference,
  writeProjectCollapsePreferences,
} from '../src/components/ThreadList';
import type { RemoteThread, ThreadState } from '../src/types/protocol';

function thread(
  id: string,
  cwd: string,
  updatedAt: number,
  state: ThreadState = 'idle',
  unread = 0,
): RemoteThread {
  return {
    id,
    title: id,
    preview: '',
    updatedAt,
    state,
    unread,
    cwd,
    modelProvider: '',
    parentThreadId: null,
    agentNickname: null,
    agentRole: null,
    source: null,
  };
}

function manyThreads(cwd: string, state: ThreadState = 'idle'): RemoteThread[] {
  return Array.from(
    { length: PROJECT_AUTO_COLLAPSE_THRESHOLD },
    (_, index) => thread(`${cwd}-${index}`, cwd, index, state),
  );
}

class MemoryStorage {
  values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

describe('ThreadList project grouping', () => {
  const known = { ...thread('indexed', 'D:/other-root', 1), projectId: 'p', projectRoot: 'D:/Code/app', projectLabel: '随行台' };
  const bare = thread('partial', '\\\\?\\d:\\code\\APP\\', 2);

  it('shows one project before sync and requests a full list even if the partial row has no label', () => {
    const rows = [bare, known];
    const display = displayThreadProjects(rows, new Map());
    expect(groupThreadsByCwd(display)).toEqual([{ cwd: known.projectRoot, items: display }]);
    expect(display[0]).toMatchObject({ projectId: 'p', projectLabel: '随行台', cwd: bare.cwd });
    expect(rows[0]?.projectId).toBeUndefined();
    expect(resumeThreadIndex({ schema: 4, savedAt: 0, threads: rows, threadIndexVersion: 7, projectIndexFormat: 1,
      syncCursor: 9, selectedThreadId: null, messagesByThread: {}, historyByThread: {} })).toBeUndefined();
    expect(hasPartialProjects(display)).toBe(false);
    expect(groupThreadsByCwd(display, path => path === known.projectRoot)[0]?.cwd).toBe('无项目对话');
  });

  it('uses a known primary root without changing the working folder or grouping by title', () => {
    const secondary = { ...bare, cwd: 'D:/secondary', projectRoot: 'D:/code/app/', projectLabel: '随行台' };
    const peer = { ...known, id: 'peer', projectId: 'q', projectRoot: 'D:/Code/peer' };
    const another = { ...thread('elsewhere', 'D:/Code/unrelated', 5), projectLabel: known.projectLabel };
    const rows = displayThreadProjects([known, secondary, peer, another], new Map());
    expect(rows[1]).toMatchObject({ projectId: 'p', cwd: 'D:/secondary', projectRoot: known.projectRoot });
    expect(rows[3]?.projectId).toBeUndefined();
    expect(groupThreadsByCwd(rows)).toHaveLength(3);
  });

  it('does not guess across shared roots, conflicting labels, projectless chats or assistants', () => {
    const other = { ...known, id: 'second', projectId: 'other' };
    expect(displayThreadProjects([known, other, bare], new Map())[2]).toBe(bare);
    const excluded = [{ ...bare, projectLabel: '其他' }, { ...bare, projectless: true },
      { ...bare, assistant: 'antigravity' as const }, { ...bare, cwd: 'D:/Code/app/nested' }];
    expect(displayThreadProjects([known, ...excluded], new Map()).slice(1)).toEqual(excluded);
    expect(hasPartialProjects([known, ...excluded.slice(1)])).toBe(false);
  });

  it('ignores stale live ownership without dropping task progress', () => {
    const live = { ...known, projectId: 'old', projectLabel: '旧', projectRoot: 'D:/old', state: 'running' as const };
    expect(preserveIndexedProject(known, live)).toEqual({ ...known, state: 'running' });
    expect(preserveIndexedProject({ ...bare, projectless: true }, live)).toMatchObject({ projectless: true, projectId: undefined });
    expect(preserveIndexedProject(undefined, live)).toBe(live);
  });

  it('groups desktop roots by project identity while retaining the real working directories', () => {
    const project = { projectId: 'p', projectLabel: 'Shared', projectRoot: '/work/a' };
    const first = { ...thread('a', '/work/old', 2), ...project };
    const second = { ...thread('b', '/work/b', 3), ...project };
    const other = { ...thread('c', '/work/c', 1), ...project, projectId: 'q', projectRoot: '/work/c' };
    expect(groupThreadsByCwd([first, second, other])).toEqual([
      { cwd: '/work/a', items: [second, first] }, { cwd: '/work/c', items: [other] },
    ]);
    expect(groupThreadsByCwd([first, second], path => path === '/work/a')).toEqual([
      { cwd: '无项目对话', items: [second, first] },
    ]);
    expect(second.cwd).toBe('/work/b');
  });

  it('keeps directory and task counts intact while sorting groups and tasks by recency', () => {
    const groups = groupThreadsByCwd([
      thread('a-old', '/work/a', 10),
      thread('b-new', '/work/b', 30),
      thread('a-new', '/work/a', 20),
      thread('without-cwd', '', 50),
      { ...thread('desktop-projectless', '/work/b', 60), projectless: true },
    ]);

    expect(groups).toHaveLength(3);
    expect(groups.map((group) => [group.cwd, group.items.length])).toEqual([
      ['/work/b', 1],
      ['/work/a', 2],
      ['无项目对话', 2],
    ]);
    expect(groups[1]?.items.map((item) => item.id)).toEqual(['a-new', 'a-old']);
    expect(groups.reduce((total, group) => total + group.items.length, 0)).toBe(5);
  });
});

describe('cached desktop project directory', () => {
  const risk = { id: 'risk', name: '前瞻风险', rootPaths: ['D:/first', 'D:/second'] };
  const primary = thread('one', 'D:/first', 1);
  const secondary = thread('two', '\\\\?\\d:\\SECOND\\src\\', 2);

  it('keeps a secondary folder with its project even if all thread metadata is missing on startup', () => {
    const rows = [primary, secondary];
    const display = displayThreadProjects(rows, new Map(), [risk]);
    expect(groupThreadsByCwd(display)).toEqual([{ cwd: 'D:/first', items: [display[1], display[0]] }]);
    expect(display[1]).toMatchObject({ projectId: risk.id, projectLabel: risk.name, cwd: secondary.cwd });
    expect(displayThreadProjects([secondary], new Map(), [risk])[0]?.projectRoot).toBe('D:/first');
    expect(rows.every(row => !row.projectId && !row.projectRoot && !row.projectLabel)).toBe(true);
    expect(hasPartialProjects([secondary], [risk])).toBe(true);
    expect(hasPartialProjects(display, [risk])).toBe(false);
    const staleRoot = { ...secondary, projectRoot: 'D:/retired', projectLabel: '原名称' };
    expect(displayThreadProjects([staleRoot], new Map(), [risk])[0]).toMatchObject({ projectId: risk.id, projectLabel: risk.name });
    expect(groupThreadsByCwd(display, path => path === 'D:/first')[0]?.cwd).toBe('无项目对话');
    expect(groupThreadsByCwd(display, path => path === secondary.cwd).map(g => g.cwd)).toEqual(['D:/first', '无项目对话']);
  });

  it('uses desktop IDs for moves, renames and new primary roots, leaving projectless chats and other assistants alone', () => {
    const assigned = { ...secondary, projectId: 'assigned', projectRoot: 'D:/old', projectLabel: '旧名' };
    const moved = { id: 'assigned', name: risk.name, rootPaths: ['D:/new'] };
    const excluded = [{ ...primary, projectless: true }, { ...secondary, assistant: 'antigravity' as const }];
    const view = displayThreadProjects([assigned, primary, ...excluded], new Map(), [risk, moved]);
    expect(view[0]).toMatchObject({ projectId: 'assigned', projectRoot: 'D:/new', projectLabel: risk.name, cwd: assigned.cwd });
    expect(groupThreadsByCwd(view.slice(0, 2))).toHaveLength(2);
    expect(view.slice(2)).toEqual(excluded);
    expect(hasPartialProjects(excluded, [risk])).toBe(false);
    expect(displayThreadProjects([assigned], new Map(), [risk])[0]).toBe(assigned);
  });

  it('matches the deepest whole path and stops at an ambiguous root without using a broader owner', () => {
    const nested = { id: 'nested', name: '子项目', rootPaths: ['D:/second/src', 'D:/second/src/'] };
    const peer = { ...nested, id: 'peer' };
    const below = thread('nested', 'D:/second/src/run', 10);
    const sibling = thread('sibling', 'D:/second/src2', 20);
    const outside = thread('other', 'D:/second-worktree', 30);
    const rows = displayThreadProjects([below, sibling, outside], new Map(), [risk, nested]);
    expect(rows.map(row => row.projectId)).toEqual(['nested', 'risk', undefined]);
    expect(displayThreadProjects([below], new Map(), [nested, risk, peer])[0]).toBe(below);
    expect(hasPartialProjects([below], [nested, risk, peer])).toBe(false);
  });

  it('preserves POSIX case while accepting UNC path separators and Windows case differences', () => {
    const mixed = { ...risk, rootPaths: ['/Code/Main/', '\\\\Host\\Repo'] };
    const rows = ['/Code/Main/child', '/code/main', '//HOST/repo/task'].map((cwd, i) => thread(String(i), cwd, i));
    expect(displayThreadProjects(rows, new Map(), [mixed]).map(row => row.projectId)).toEqual(['risk', undefined, 'risk']);
  });

  it('distinguishes a cleared directory from legacy data and never guesses by label alone', () => {
    const indexed = { ...secondary, projectId: risk.id, projectRoot: 'D:/first', projectLabel: risk.name };
    const rows = [indexed, primary];
    const labels = new Map([['d:\\first', risk.name]]);
    expect(displayThreadProjects(rows, labels)[1]?.projectId).toBe('risk');
    expect(hasPartialProjects(rows)).toBe(true);
    expect(displayThreadProjects(rows, labels, [])[1]).toBe(primary);
    expect(hasPartialProjects(rows, [])).toBe(false);
    const unrelated = { ...primary, cwd: 'D:/unrelated', projectLabel: risk.name };
    expect(displayThreadProjects([unrelated], labels, [risk])[0]).toBe(unrelated);
  });
});

describe('ThreadList project collapse defaults', () => {
  it('keeps small directories expanded and collapses task-heavy inactive directories', () => {
    expect(defaultProjectCollapsed(manyThreads('/work/a').slice(0, PROJECT_AUTO_COLLAPSE_THRESHOLD - 1))).toBe(false);
    expect(defaultProjectCollapsed(manyThreads('/work/a'))).toBe(true);
  });

  it.each([
    ['running', 0],
    ['waiting_approval', 0],
    ['waiting_input', 0],
    ['idle', 2],
  ] as const)('keeps a task-heavy directory expanded when it needs attention (%s)', (state, unread) => {
    const items = manyThreads('/work/a');
    items[0] = thread('attention', '/work/a', 100, state, unread);
    expect(defaultProjectCollapsed(items)).toBe(false);
  });

  it('toggles from the computed default and preserves independent cwd choices', () => {
    const heavy = manyThreads('/work/heavy');
    const light = [thread('light', '/work/light', 1)];

    const afterHeavyToggle = toggleProjectCollapsePreference('/work/heavy', heavy, {});
    expect(projectCollapsed('/work/heavy', heavy, afterHeavyToggle)).toBe(false);

    const afterLightToggle = toggleProjectCollapsePreference('/work/light', light, afterHeavyToggle);
    expect(projectCollapsed('/work/heavy', heavy, afterLightToggle)).toBe(false);
    expect(projectCollapsed('/work/light', light, afterLightToggle)).toBe(true);
  });
});

describe('ThreadList project collapse persistence', () => {
  it('round-trips explicit expanded and collapsed choices through local storage', () => {
    const storage = new MemoryStorage();
    writeProjectCollapsePreferences({ '/work/a': true, '/work/b': false }, storage);

    expect(storage.getItem(PROJECT_COLLAPSE_STORAGE_KEY)).toBe('{"/work/a":true,"/work/b":false}');
    expect(readProjectCollapsePreferences(storage)).toEqual({ '/work/a': true, '/work/b': false });
  });

  it('ignores malformed and non-boolean stored values without breaking the list', () => {
    const storage = new MemoryStorage();
    storage.setItem(PROJECT_COLLAPSE_STORAGE_KEY, '{"/work/a":true,"/work/b":"yes","":false}');
    expect(readProjectCollapsePreferences(storage)).toEqual({ '/work/a': true });

    storage.setItem(PROJECT_COLLAPSE_STORAGE_KEY, '{broken');
    expect(readProjectCollapsePreferences(storage)).toEqual({});
  });
});

describe('mobile history visibility', () => {
  const ordinary = { ...thread('Guardian review', '/project', 1, 'not_loaded'), preview: 'Approval review' };
  const review = { ...ordinary, source: { subAgent: { other: 'guardian' } } };

  it('uses the desktop source marker and preserves normal unloaded history by default', () => {
    expect(visibleInHistory(ordinary, 'chats')).toBe(true);
    expect(visibleInHistory(review, 'chats')).toBe(false);
    expect(visibleInHistory({ ...review, source: { original: review.source } }, 'chats')).toBe(false);
    expect(visibleInHistory(ordinary, 'loaded')).toBe(false);
    expect(visibleInHistory(review, 'all')).toBe(true);
  });

  it('keeps actionable reviews and unread messages visible', () => {
    for (const state of ['running', 'waiting_approval', 'waiting_input', 'error'] as const) {
      expect(visibleInHistory({ ...review, state }, 'loaded')).toBe(true);
    }
    expect(visibleInHistory({ ...review, unread: 1 }, 'loaded')).toBe(true);
  });
});
