import { expect, test } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ComponentProps } from 'react';
import { NewThreadSheet } from '../src/components/NewThreadSheet';
import { chatDirectories, chatLocation, codexStartMode, copilotProjectNames, directoryMatches, directorySuggestions, selectedProject } from '../src/lib/chatLocation';

const known = [{ name: '同名', path: 'D:/Code/repo' }, { name: '同名', path: 'C:/Other/repo' }];

test('finds words across the title and normalized path without making new destinations', () => {
  expect(directoryMatches(known[1], '同名 c:\\other')).toBe(true);
  expect(directoryMatches(known[0], '同名 c:\\other')).toBe(false);
  const threads = [0, 1, 1].map((n, i) => ({ cwd: known[n].path, parentThreadId: null, updatedAt: 1730000000 - i }));
  const rows = [...known, { path: 'D:/removed', name: 'shared', ambiguous: true }];
  const result = directorySuggestions(rows, threads, 'codex', ['D:/removed', 'D:/outside']);
  expect(result.recent).toEqual([known[0]]);
  expect(result.frequent).toEqual([known[1]]);
  expect(directorySuggestions(rows, threads, 'antigravity', [])).toEqual({ frequent: [], recent: [] });
});

test('desktop projects use only returned roots, preserve duplicate names and preselect the exact folder', () => {
  const directories = chatDirectories(known, ['D:/Code/secondary'], true);
  expect(directories).toEqual(known);
  expect(selectedProject(directories, chatLocation(true, 'c:\\other\\repo\\'))).toEqual(known[1]);
  expect(selectedProject(directories, chatLocation(true, 'D:/Code/secondary'))).toBeUndefined();
  expect(selectedProject(directories, { kind: 'project', name: '旧名称', path: known[0].path })).toBeUndefined();
});

test('ambiguous desktop directories cannot be targeted, even with identical names', () => {
  const shared = [...known, { name: '同名', path: 'd:\\code\\Repo\\' }];
  const rows = chatDirectories(shared, [], true);
  expect(rows).toHaveLength(2);
  expect(rows[0]?.ambiguous).toBe(true);
  expect(selectedProject(rows, chatLocation(true, known[0].path))).toBeUndefined();
  expect(chatDirectories(shared, ['not-a-path', 'D:/AG', 'd:\\ag'], false))
    .toEqual([...known, { path: 'D:/AG', name: '' }]);
});

test('Copilot uses short category names, never desktop paths', () => {
  expect(copilotProjectNames(['C:\\Users\\example\\Demo\\', 'D:/Code/Demo', '/work/App', ''])).toEqual(['Demo', 'App']);
});

function sheet(overrides: Partial<ComponentProps<typeof NewThreadSheet>> = {}) {
  const noop = () => {};
  return renderToStaticMarkup(<NewThreadSheet assistant="codex" canCreate canUseAntigravity desktopOnly
    antigravityModels={{ options: [], loading: false, refresh: async () => {} }} onChangeAssistant={noop}
    codexProjectMenus directories={known} projectStatus="" projectListState="ready"
    models={[]} defaultModel="" onClose={noop} onRefresh={noop} onStart={() => false} {...overrides} />);
}

test('desktop creation is strict on new, old and unknown hosts, and only explicit consent requests mobile control', () => {
  for (const version of ['2.15.0', '2.15.1', '3.0.0'])
    expect(codexStartMode(version, true)).toEqual({ mobileManaged: true, preferDesktop: true });
  for (const version of ['2.14.1', '', 'unavailable'])
    expect(codexStartMode(version, true)).toEqual({ mobileManaged: false, preferDesktop: true });
  expect(codexStartMode('2.15.0', true, true)).toEqual({ mobileManaged: true, preferDesktop: false });
  expect(codexStartMode('2.14.1', true, true)).toEqual({ mobileManaged: true, preferDesktop: false });
  expect(codexStartMode('2.14.1', false)).toEqual({});
  expect(() => codexStartMode('2.15.0', false, true)).toThrow('不支持手机托管');
});

test('offers explicit Codex placement with desktop selected and keeps Antigravity attachments separate', () => {
  const enabled = { mobileManagedSupported: true };
  const html = sheet(enabled);
  expect(html).toMatch(/aria-pressed="true">桌面运行/);
  expect(html).toMatch(/aria-pressed="false">手机托管/);
  expect(sheet()).not.toContain('手机托管');
  expect(sheet({ ...enabled, desktopOnly: false })).not.toContain('手机托管');
  const ag = sheet({ ...enabled, assistant: 'antigravity', antigravityAttachments: true });
  expect(ag).not.toContain('手机托管');
  expect(ag).toContain('new-thread-attachments');
});

test('disambiguates same-name recent shortcuts visibly without exposing unverified directories', () => {
  const recentThreads = known.map(({ path }, index) => ({
    id: String(index), title: '合成测试', cwd: path, updatedAt: Date.now(), state: 'idle' as const, preview: '', unread: 0,
    modelProvider: '', source: null, parentThreadId: null, agentNickname: null, agentRole: null,
  }));
  const html = sheet({ recentThreads });
  for (const row of known) expect(html).toContain('<small>' + row.path + '</small>');
  expect(sheet({ recentThreads, projectListState: 'loading' })).not.toContain('D:/Code/repo');
});

test('the location menu precedes the first prompt, defaults to unassigned and distinguishes same-name projects', () => {
  const html = sheet();
  expect(html.indexOf('新建位置')).toBeLessThan(html.indexOf('首条消息'));
  expect(html).toMatch(/<option value="projectless" selected="">无项目/);
  expect(html).toContain('＋ 新建项目');
  for (const row of known) expect(html).toContain('同名 · ' + row.path);
  expect(html).not.toContain('Copilot');
});

test('a project shortcut never silently falls back while the catalog is stale, missing or unavailable', () => {
  for (const projectListState of ['idle', 'loading', 'error'] as const) {
    const html = sheet({ initialDirectory: known[0].path, projectListState });
    expect(html).not.toContain('D:/Code/repo');
    expect(html).toMatch(/type="submit" disabled=""/);
    expect(sheet({ projectListState })).not.toMatch(/type="submit" disabled=""/);
  }
  expect(sheet({ initialDirectory: 'D:/Removed' })).toContain('请重新选择项目');
  expect(sheet({ initialDirectory: 'D:/Removed' })).toMatch(/type="submit" disabled=""/);
  expect(sheet({ initialDirectory: known[0].path })).not.toMatch(/type="submit" disabled=""/);
});

test('legacy connections keep manual paths, Antigravity cannot create a Codex project, disconnected drafts stay locked', () => {
  const legacy = sheet({ codexProjectMenus: false, desktopOnly: false });
  expect(legacy).toContain('电脑工作目录');
  expect(legacy).not.toContain('无项目');
  const ag = sheet({ assistant: 'antigravity' });
  expect(ag).toContain('输入电脑目录');
  expect(ag).toContain('无项目');
  expect(ag).not.toContain('＋ 新建项目');
  expect(sheet({ canCreate: false })).toMatch(/type="submit" disabled=""/);
});

test('Copilot has a separate classification step and does not expose a desktop path or submit a message', () => {
  const html = sheet({ assistant: 'copilot', copilot: { login: 'demo', projects: ['Demo'], onOpen: () => {} } });
  expect(html).toContain('归属项目');
  expect(html).toContain('下一步');
  expect(html).not.toContain('首条消息');
  expect(html).not.toContain('D:/Code/repo');
  const loggedOut = sheet({ assistant: 'copilot', copilot: { projects: [], onOpen: () => {} } });
  expect(loggedOut).toContain('前往 Copilot');
  expect(loggedOut).not.toContain('下一步');
});
