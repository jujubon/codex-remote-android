import type { DesktopProject } from '../types/protocol';
import { useCallback, useEffect, useMemo, useState } from 'react';

type VisibilityByHost = Record<string, string[]>;

export function projectPathKey(path: string) {
  return /^(?:[A-Za-z]:|\\\\)/.test(path) ? path.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase() : path;
}

function readExcluded(key: string): VisibilityByHost {
  try {
    const groups = JSON.parse(localStorage.getItem(key) ?? '{}');
    if (!groups || typeof groups !== 'object' || Array.isArray(groups)) return {};
    const result: VisibilityByHost = {};
    for (const [host, paths] of Object.entries(groups)) {
      if (Array.isArray(paths) && paths.every(path => typeof path === 'string')) result[host] = paths;
    }
    return result;
  } catch { return {}; }
}

// A route may change even when the paired computer and GitHub account stay the same.
// Fold older route-specific lists into the canonical key once for that account.
export function copilotVisibilityScope(stableScope: string, routeScope: string, login?: string) {
  const host = 'copilot:' + stableScope + ':' + (login ?? '');
  if (!stableScope || !routeScope || !login || stableScope === routeScope) return host;
  const alias = 'copilot:' + routeScope + ':' + login;
  for (const key of ['codex-mobile.hidden-threads.v1', 'codex-mobile.hidden-projects.v1', 'codex-mobile.removed-projects.v1']) {
    const groups = readExcluded(key);
    if (!groups[alias]?.length) continue;
    groups[host] = [...new Set([...(groups[host] ?? []), ...groups[alias]])];
    delete groups[alias];
    try { localStorage.setItem(key, JSON.stringify(groups)); } catch { return alias; }
  }
  return host;
}

// Migrate the old folder preferences once, only if exactly one desktop
// project owns that root. Other accounts and other assistants stay separate.
export function projectOwners(projects: readonly DesktopProject[] = []) {
  const roots = new Map<string, string | null>();
  for (const p of projects) for (const path of p.rootPaths) {
    const root = projectPathKey(path);
    const id = 'desktop:' + p.id;
    roots.set(root, roots.has(root) && roots.get(root) !== id ? null : id);
  }
  return (path: string) => roots.get(projectPathKey(path)) ?? path;
}

function useExcluded(host: string, key: string, normalize: (value: string) => string,
    projects?: readonly DesktopProject[], codexHost?: string) {
  const [stored, setStored] = useState(() => ({ host, groups: readExcluded(key) }));
  const identify = useMemo(() => projectOwners(projects), [projects]);
  const source = stored.host === host ? stored.groups : readExcluded(key);
  if (stored.host !== host) setStored({ host, groups: source });
  const groups = useMemo(() => {
    if (!codexHost || !source[codexHost]?.some(p => identify(p) !== p)) return source;
    return { ...source, [codexHost]: [...new Set(source[codexHost]!.map(identify))] };
  }, [source, codexHost, identify]);
  useEffect(() => {
    if (!codexHost || source === groups) return;
    try { localStorage.setItem(key, JSON.stringify({ ...readExcluded(key), [codexHost]: groups[codexHost] })); }
    catch { /* Keep the migrated preferences for this session. */ }
    setStored(prev => prev.groups === source ? { host, groups } : prev);
  }, [host, key, source, groups, codexHost]);
  const paths = groups[host] ?? [];
  const isHiddenForHost = useCallback((path: string, scope: string) =>
    (groups[scope] ?? []).some(item => normalize(item) === normalize(path)), [groups, normalize]);
  const isHidden = useCallback((path: string) => isHiddenForHost(path, host), [host, isHiddenForHost]);
  function setHidden(path: string, hidden: boolean) {
    setStored(({ groups: current }) => {
      const next = (current[host] ?? []).map(p => host === codexHost ? identify(p) : p).filter(item => normalize(item) !== normalize(path));
      if (hidden) next.push(path);
      const updated = { ...current, ...readExcluded(key), [host]: next };
      try { localStorage.setItem(key, JSON.stringify(updated)); } catch { /* Still usable in memory. */ }
      return { host, groups: updated };
    });
  }
  return { paths, isHidden, isHiddenForHost, setHidden };
}

export function useHiddenProjects(host: string, projects?: readonly DesktopProject[], codexHost = host) {
  return useExcluded(host, 'codex-mobile.hidden-projects.v1', projectPathKey, projects, codexHost);
}

const threadKey = (id: string) => id;

export function readThreadVisibility(scope: string) {
  const hiddenThreads = new Set(readExcluded('codex-mobile.hidden-threads.v1')[scope]);
  const excludedProjects = new Set([
    ...(readExcluded('codex-mobile.hidden-projects.v1')[scope] ?? []),
    ...(readExcluded('codex-mobile.removed-projects.v1')[scope] ?? []),
  ].map(projectPathKey));
  return (id: string, project?: string) => !hiddenThreads.has(id) && (!project || !excludedProjects.has(projectPathKey(project)));
}

export function useHiddenThreads(host: string) {
  return useExcluded(host, 'codex-mobile.hidden-threads.v1', threadKey);
}

export function useRemovedProjects(host: string, projects?: readonly DesktopProject[], codexHost = host) {
  return useExcluded(host, 'codex-mobile.removed-projects.v1', projectPathKey, projects, codexHost);
}
