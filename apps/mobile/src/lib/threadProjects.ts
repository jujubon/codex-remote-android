import type { RemoteThread } from '../types/protocol';
import { projectPathKey } from './hiddenProjects';

// A project can own multiple directories. Only an exact, unambiguous desktop
// root in this list is evidence for an unindexed row. Names alone never are.
function rootKey(path: string) {
  return typeof path === 'string' ? projectPathKey(path.replace(/^\\\\\?\\(?=[a-z]:\\)/i, '')) : '';
}

function isCodexProject(thread: RemoteThread) {
  return !thread.projectless && (thread.assistant ?? 'codex') === 'codex';
}

function projectRoots(threads: readonly RemoteThread[]) {
  const roots = new Map<string, RemoteThread | null>();
  for (const thread of threads) {
    if (!isCodexProject(thread) || !thread.projectId || !thread.projectRoot) continue;
    const key = rootKey(thread.projectRoot);
    if (!key) continue;
    const owner = roots.get(key);
    if (owner === undefined) roots.set(key, thread);
    else if (owner && owner.projectId !== thread.projectId) roots.set(key, null);
  }
  return roots;
}

export function hasPartialProjects(threads: readonly RemoteThread[]) {
  const roots = projectRoots(threads);
  return threads.some(row => isCodexProject(row) && !row.projectId &&
    (row.projectLabel || row.projectRoot || roots.get(rootKey(row.cwd))));
}

// Keep inferred IDs out of the saved index. The next versioned list remains
// authoritative for moves, renames, detachments and newly ambiguous folders.
export function displayThreadProjects(threads: RemoteThread[], labels: ReadonlyMap<string, string>) {
  const roots = projectRoots(threads);
  return threads.map(thread => {
    if (!isCodexProject(thread)) return thread;
    const key = rootKey(thread.projectRoot || thread.cwd);
    const label = thread.projectLabel || labels.get(key);
    const owner = roots.get(key);
    if (!thread.projectId && owner && (!label || !owner.projectLabel || label === owner.projectLabel)) {
      return { ...thread, projectId: owner.projectId, projectRoot: owner.projectRoot, projectLabel: owner.projectLabel || label };
    }
    return !thread.projectLabel && label ? { ...thread, projectLabel: label } : thread;
  });
}

// A delayed live/replayed desktop detail has no index version. The index owns
// the mapping once known. Live messages and runtime state must still update.
export function preserveIndexedProject(previous: RemoteThread | undefined, incoming: RemoteThread) {
  if (!previous || (!previous.projectId && !previous.projectless) || previous.assistant === 'antigravity') return incoming;
  return { ...incoming, projectId: previous.projectId, projectLabel: previous.projectLabel,
    projectRoot: previous.projectRoot, projectless: previous.projectless };
}
