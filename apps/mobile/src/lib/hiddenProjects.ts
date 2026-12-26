import { useCallback, useState } from 'react';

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

function useExcluded(host: string, key: string, normalize: (value: string) => string) {
  const [stored, setStored] = useState(() => ({ host, groups: readExcluded(key) }));
  const groups = stored.host === host ? stored.groups : readExcluded(key);
  if (stored.host !== host) setStored({ host, groups });
  const paths = groups[host] ?? [];
  const isHiddenForHost = useCallback((path: string, scope: string) =>
    (groups[scope] ?? []).some(item => normalize(item) === normalize(path)), [groups, normalize]);
  const isHidden = useCallback((path: string) => isHiddenForHost(path, host), [host, isHiddenForHost]);
  function setHidden(path: string, hidden: boolean) {
    setStored(({ groups: current }) => {
      const next = (current[host] ?? []).filter(item => normalize(item) !== normalize(path));
      if (hidden) next.push(path);
      const updated = { ...current, ...readExcluded(key), [host]: next };
      try { localStorage.setItem(key, JSON.stringify(updated)); } catch { /* Still usable in memory. */ }
      return { host, groups: updated };
    });
  }
  return { paths, isHidden, isHiddenForHost, setHidden };
}

export function useHiddenProjects(host: string) {
  return useExcluded(host, 'codex-mobile.hidden-projects.v1', projectPathKey);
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

export function useRemovedProjects(host: string) {
  return useExcluded(host, 'codex-mobile.removed-projects.v1', projectPathKey);
}
