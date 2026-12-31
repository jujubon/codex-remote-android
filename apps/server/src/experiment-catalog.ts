import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ExperimentItem } from "@codex-mobile/protocol";
import { asRecord } from "./gateway-values.js";

type Description = Pick<ExperimentItem, "displayTitle" | "purpose" | "helper" | "parentTitle">;
type Project = { projectTitle: string; runs: Map<string, Description> };
export type ExperimentCatalog = Map<string, Project>;

function label(value: unknown, length: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= length &&
    value === value.trim() && !/[\p{Cc}\p{Cf}]/u.test(value);
}

// Exact, source-scoped names only. A malformed optional file must never block
// monitoring or allow one ambiguous label to hide a different experiment.
export function catalogFrom(value: unknown): ExperimentCatalog | undefined {
  const root = asRecord(value);
  if (root?.version !== 1 || !Array.isArray(root.projects) || root.projects.length > 128) return;
  const index: ExperimentCatalog = new Map();
  for (const input of root.projects) {
    const p = asRecord(input);
    if (!p || (p.source !== "local" && p.source !== "remote") ||
        !label(p.project, 42) || !label(p.projectTitle, 48) || !Array.isArray(p.runs)) return;
    const key = JSON.stringify([p.source, p.project]);
    if (index.has(key)) return;
    const runs = new Map<string, Description>();
    for (const entry of p.runs) {
      const run = asRecord(entry);
      if (!run || !label(run.title, 70) || runs.has(run.title) || !label(run.displayTitle, 48) ||
          !label(run.purpose, 160) || (run.helper !== undefined && typeof run.helper !== "boolean") ||
          (run.parentTitle !== undefined && (run.helper !== true || !label(run.parentTitle, 70)))) return;
      runs.set(run.title, {
        displayTitle: run.displayTitle, purpose: run.purpose,
        ...(run.helper === true && { helper: true }),
        ...(typeof run.parentTitle === "string" && { parentTitle: run.parentTitle }),
      });
    }
    index.set(key, { projectTitle: p.projectTitle, runs });
  }
  return index;
}

export async function readCatalog(): Promise<ExperimentCatalog | undefined> {
  if (!process.env.LOCALAPPDATA) return;
  const file = join(process.env.LOCALAPPDATA, "CodexMobileRemote", "experiment-catalog.json");
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 256 * 1024) return;
    return catalogFrom(JSON.parse((await readFile(file, "utf8")).replace(/^\uFEFF/, "")));
  } catch {
    return;
  }
}

export function describeRun(item: ExperimentItem, catalog?: ExperimentCatalog) {
  if (item.kind !== "detected") return;
  const project = catalog?.get(JSON.stringify([item.source, item.project]));
  if (!project) return;
  item.projectTitle = project.projectTitle;
  const run = project.runs.get(item.title);
  if (run) Object.assign(item, run);
}
