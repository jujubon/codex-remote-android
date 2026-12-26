import { projectPathKey } from './hiddenProjects';
import { isAbsoluteHostPath } from './hostPath';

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
