import { projectPathKey } from './hiddenProjects';
import { isAbsoluteHostPath } from './hostPath';
import { compareReleaseVersions } from './updates';

export function codexStartMode(hostVersion: string, supported: boolean, managed = false) {
  if (managed && !supported) throw new Error('当前连接不支持手机托管，请检查连接或选择桌面运行。');
  if (!supported) return {};
  // Before 2.15.0, setting both flags allowed automatic fallback to the mobile bridge.
  const requiresDesktop = (compareReleaseVersions(hostVersion, '2.15.0') ?? -1) >= 0;
  return { mobileManaged: managed || requiresDesktop, preferDesktop: !managed };
}

export type Directory = { path: string; name: string; ambiguous?: boolean };
export type ChatLocation =
  | { kind: 'projectless' | 'newProject' | 'manual' }
  | { kind: 'project'; path: string; name?: string };

// Desktop resolves a project by directory. Keep names for display, never as identifiers.
export function chatDirectories(projects: readonly Directory[], otherPaths: readonly string[], desktopOnly: boolean) {
  const rows = new Map<string, Directory>();
  for (const { path, name } of projects) {
    if (!isAbsoluteHostPath(path)) continue;
    const key = projectPathKey(path);
    if (!rows.has(key)) rows.set(key, { path, name: name.trim() });
    else if (desktopOnly) rows.set(key, { path, name: '', ambiguous: true });
  }
  if (!desktopOnly) for (const path of otherPaths) {
    if (!isAbsoluteHostPath(path)) continue;
    const key = projectPathKey(path);
    if (!rows.has(key)) rows.set(key, { path, name: '' });
  }
  return [...rows.values()];
}

export function chatLocation(projectModes: boolean, initial?: string): ChatLocation {
  if (initial) return { kind: 'project', path: initial };
  return { kind: projectModes ? 'projectless' : 'manual' };
}

export function selectedProject(rows: Directory[], location: ChatLocation) {
  if (location.kind !== 'project') return;
  const path = projectPathKey(location.path);
  return rows.find(row => !row.ambiguous && projectPathKey(row.path) === path
    && (location.name === undefined || location.name === row.name));
}

export function copilotProjectNames(paths: string[]) {
  return [...new Set(paths.filter(Boolean).map(path => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path))];
}

// Rank only current, verified entries. Never use a recent cwd to create an option.
type RecentThread = Pick<import('../types/protocol').RemoteThread, 'assistant' | 'cwd' | 'projectRoot' | 'updatedAt' | 'projectless' | 'parentThreadId'>;
export function directorySuggestions(rows: Directory[], threads: readonly (RecentThread & { projectId?: string })[],
  assistant: 'codex' | 'antigravity', pinned: string[]) {
  const usage = new Map<string, number>();
  const starred = new Set(pinned.map(projectPathKey));
  for (const thread of threads) {
    if (thread.projectless || thread.parentThreadId || (thread.assistant ?? 'codex') !== assistant) continue;
    const path = thread.projectRoot || thread.cwd;
    if (!path) continue;
    const key = projectPathKey(path);
    if (thread.projectId && pinned.includes('desktop:' + thread.projectId)) starred.add(key);
    usage.set(key, (usage.get(key) ?? 0) + 1);
  }
  const score = (row: Directory) => {
    const key = projectPathKey(row.path);
    return starred.has(key) ? Infinity : usage.get(key) ?? 0;
  };
  const frequent = rows.filter(row => !row.ambiguous && score(row) > 1)
    .sort((a, b) => score(b) - score(a)).slice(0, 3);
  const recent = recentDirectories(rows, threads, assistant);
  // Keep the most recent target easy to find even with a small catalog.
  const common = frequent.filter(row => row !== recent[0]);
  return { recent: recent.filter(row => !common.includes(row)), frequent: common };
}

export function directoryMatches(row: Directory, query: string) {
  const text = (row.name + ' ' + row.path).replaceAll('\\', '/').toLocaleLowerCase();
  return query.trim().replaceAll('\\', '/').toLocaleLowerCase().split(/\s+/).every(word => text.includes(word));
}
export function recentDirectories(rows: Directory[], threads: readonly RecentThread[], assistant: 'codex' | 'antigravity') {
  const times = new Map<string, number>();
  for (const thread of threads) {
    if (thread.projectless || !(thread.projectRoot || thread.cwd) || thread.parentThreadId || (thread.assistant ?? 'codex') !== assistant) continue;
    const key = projectPathKey(thread.projectRoot || thread.cwd);
    const at = thread.updatedAt < 1e12 ? thread.updatedAt * 1000 : thread.updatedAt;
    if (at > (times.get(key) ?? 0)) times.set(key, at);
  }
  return rows.filter(item => !item.ambiguous && times.has(projectPathKey(item.path)))
    .sort((a, b) => times.get(projectPathKey(b.path))! - times.get(projectPathKey(a.path))!).slice(0, 3);
}
