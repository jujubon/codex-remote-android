import type { DesktopProject, RemoteThread } from '../types/protocol';
import { projectPathKey } from './hiddenProjects';

// Match the host's path normalization without changing the real working folder.
function rootKey(path: string) {
  if (typeof path !== 'string') return '';
  const normalized = path.replace(/^\\\\\?\\/, '').replace(/\\/g, '/').replace(/\/+$/, '');
  return /^(?:[a-z]:|\/\/)/i.test(normalized) ? normalized.toLowerCase() : normalized;
}

function isCodexProject(thread: RemoteThread) {
  return !thread.projectless && (thread.assistant ?? 'codex') === 'codex';
}

type Owner = Pick<RemoteThread, 'projectId' | 'projectLabel' | 'projectRoot'>;

function projectResolver(threads: readonly RemoteThread[], projectMap?: readonly DesktopProject[]) {
  const roots = new Map<string, Owner | null>();
  const byId = new Map<string, Owner>();
  function addRoot(path: string, owner: Owner) {
    const key = rootKey(path);
    if (!key) return;
    const existing = roots.get(key);
    if (existing === undefined) roots.set(key, owner);
    else if (existing && existing.projectId !== owner.projectId) roots.set(key, null);
  }
  if (projectMap === undefined) {
    // Older hosts expose only primary roots. Restrict this fallback to exact
    // matches, since the list may omit a more specific nested project.
    for (const row of threads) {
      if (isCodexProject(row) && row.projectId && row.projectRoot) addRoot(row.projectRoot, row);
    }
  } else {
    for (const { id, name, rootPaths } of projectMap) {
      const owner = { projectId: id, projectLabel: name, projectRoot: rootPaths[0] };
      byId.set(id, owner);
      for (const root of rootPaths) addRoot(root, owner);
    }
  }
  return (row: RemoteThread) => {
    if (row.projectId) return byId.get(row.projectId);
    // A retained desktop root can identify a moved chat even outside its cwd.
    // If that root was removed, resolve the actual cwd against the new catalog.
    if (row.projectRoot) {
      const explicit = roots.get(rootKey(row.projectRoot));
      if (explicit !== undefined || projectMap === undefined) return explicit;
    }
    let path = rootKey(row.cwd);
    while (path) {
      const owner = roots.get(path);
      // A shared directory must not fall through to a less specific parent.
      if (owner !== undefined || projectMap === undefined) return owner;
      const slash = path.lastIndexOf('/');
      if (slash < 0) break;
      path = path.slice(0, slash);
    }
    return undefined;
  };
}

export function hasPartialProjects(threads: readonly RemoteThread[], projectMap?: readonly DesktopProject[]) {
  const resolve = projectResolver(threads, projectMap);
  return threads.some(row => isCodexProject(row) && !row.projectId &&
    (row.projectLabel || row.projectRoot || resolve(row)));
}

// Keep inferred IDs out of the saved index. The next versioned list remains
// authoritative for moves, renames, detachments and newly ambiguous folders.
export function displayThreadProjects(threads: RemoteThread[], labels: ReadonlyMap<string, string>, projectMap?: readonly DesktopProject[]) {
  const resolve = projectResolver(threads, projectMap);
  return threads.map(thread => {
    if (!isCodexProject(thread)) return thread;
    const owner = resolve(thread);
    let label = thread.projectLabel;
    if (projectMap === undefined) {
      const path = thread.projectRoot || thread.cwd;
      if (!label && typeof path === 'string') label = labels.get(projectPathKey(path.replace(/^\\\\\?\\(?=[a-z]:\\)/i, '')));
      if (!owner || (label && owner.projectLabel && label !== owner.projectLabel)) {
        return !thread.projectLabel && label ? { ...thread, projectLabel: label } : thread;
      }
    }
    if (!owner || (thread.projectId === owner.projectId && thread.projectRoot === owner.projectRoot &&
      thread.projectLabel === owner.projectLabel)) return thread;
    return { ...thread, projectId: owner.projectId, projectRoot: owner.projectRoot, projectLabel: owner.projectLabel || label };
  });
}

// A delayed live/replayed desktop detail has no index version. The index owns
// the mapping once known. Live messages and runtime state must still update.
export function preserveIndexedProject(previous: RemoteThread | undefined, incoming: RemoteThread) {
  if (!previous || (!previous.projectId && !previous.projectless) || previous.assistant === 'antigravity') return incoming;
  return { ...incoming, projectId: previous.projectId, projectLabel: previous.projectLabel,
    projectRoot: previous.projectRoot, projectless: previous.projectless };
}
