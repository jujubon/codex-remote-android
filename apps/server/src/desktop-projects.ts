import { posix, win32 } from "node:path";
import type { DesktopProject, ThreadSummary } from "@codex-mobile/protocol";
import { asRecord } from "./gateway-values.js";

type Project = { projectId: string; projectLabel: string; projectRoot?: string };

function pathKey(path: string) {
  const normalized = path.replace(/^\\\\\?\\/, "").replace(/\\/g, "/").replace(/\/+$/, "");
  return /^(?:[a-z]:|\/\/)/i.test(normalized) ? normalized.toLowerCase() : normalized;
}

export function desktopProjects(state: Record<string, unknown>) {
  const source = asRecord(state["local-projects"]);
  // Keep legacy membership lookups working with older/partial rows, but send
  // only complete replacements. Only an explicit empty object clears the map.
  const catalog: DesktopProject[] = [];
  let complete = source !== null;
  const projects = new Map<string, Project>();
  const roots = new Map<string, Project | null>();
  for (const [projectId, raw] of Object.entries(source ?? {})) {
    const row = asRecord(raw);
    if (!projectId.trim() || typeof row?.name !== "string" || !row.name.trim()) {
      complete = false;
      continue;
    }
    const paths = Array.isArray(row.rootPaths)
      ? row.rootPaths.filter((p): p is string => typeof p === "string" && (win32.isAbsolute(p) || posix.isAbsolute(p))) : [];
    if (!Array.isArray(row.rootPaths) || paths.length !== row.rootPaths.length) complete = false;
    const project = { projectId, projectLabel: row.name.trim(), projectRoot: paths[0] };
    catalog.push({ id: projectId, name: project.projectLabel, rootPaths: paths });
    projects.set(projectId, project);
    for (const path of paths) {
      const key = pathKey(path);
      if (key) roots.set(key, roots.has(key) && roots.get(key) !== project ? null : project);
    }
  }
  const assignments = new Map<string, Project>();
  for (const [threadId, raw] of Object.entries(asRecord(state["thread-project-assignments"]) ?? {})) {
    const row = asRecord(raw);
    if (row?.projectKind !== "local" || typeof row.projectId !== "string") continue;
    const project = projects.get(row.projectId);
    if (project) assignments.set(threadId, project);
  }
  return {
    catalog: complete ? catalog : undefined,
    catalogSignature: complete ? JSON.stringify(catalog) : undefined,
    signature: JSON.stringify([[...assignments], [...roots]]),
    resolve(thread: Pick<ThreadSummary, "id" | "cwd">) {
      // Desktop can move a conversation without changing its working directory.
      const assigned = assignments.get(thread.id);
      if (assigned) return assigned;
      let path = pathKey(thread.cwd);
      while (path) {
        if (roots.has(path)) return roots.get(path) ?? undefined;
        const slash = path.lastIndexOf("/");
        if (slash < 0) break;
        path = path.slice(0, slash);
      }
      return undefined;
    },
  };
}

// Desktop gives unassigned chats a dated working directory under Documents/Codex.
// It is not a sidebar project. An explicit assignment or known root wins.
export function standaloneWorkspace(cwd: string) {
  return /(?:^|\/)documents\/codex\/\d{4}-\d{2}-\d{2}\/[^/]+$/i.test(pathKey(cwd));
}
