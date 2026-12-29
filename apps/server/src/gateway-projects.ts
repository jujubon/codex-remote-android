import { readFile, stat } from "node:fs/promises";
import type { ServerMessage, ThreadSummary } from "@codex-mobile/protocol";
import { desktopProjects, standaloneWorkspace } from "./desktop-projects.js";
import { asRecord } from "./gateway-values.js";
import { toThreadSummary } from "./gateway-thread-projection.js";
import type { ThreadIndexStore } from "./sync-state.js";

// Desktop file updates, list refreshes and live events share one membership snapshot.
export class GatewayProjects {
  private membershipLoad?: Promise<void>;
  private membershipStamp?: string;

  constructor(
    private readonly projectMembershipPath: string,
    private readonly enabled: boolean,
    private readonly threadIndex: ThreadIndexStore,
    private readonly mobileThreads: ReadonlySet<string>,
    private readonly mobileProjectlessIds: ReadonlySet<string>,
    private readonly broadcast: (message: ServerMessage) => void,
  ) {}
  get known() { return this.membershipKnown; }
  get catalog() { return this.projects.catalog; }
  isProjectless(id: string) { return this.projectlessIds.has(id); }
  markProjectless(id: string) { this.projectlessIds.add(id); }

  private projectlessIds = new Set<string>();
  private membershipKnown = false;
  private projects = desktopProjects({});

  withDesktopSnapshotMembership(thread: Record<string, unknown>): Record<string, unknown> {
    // An unavailable Desktop state file is not a project removal.
    if (!this.membershipKnown) return thread;
    const { projectless, projectLabel, projectId, projectRoot } = this.withMembership([toThreadSummary(thread)])[0]!;
    return { ...thread, projectless, projectLabel, projectId, projectRoot };
  }

  withMembership(threads: ThreadSummary[]): ThreadSummary[] {
    return threads.map(thread => {
      if (thread.assistant === "antigravity") return thread;
      if (this.mobileThreads.has(thread.id) && thread.mobileManaged === undefined) thread = { ...thread, mobileManaged: true };
      const assigned = this.projects.resolve(thread);
      const projectless = this.mobileProjectlessIds.has(thread.id) || this.projectlessIds.has(thread.id)
        || (!assigned && !thread.mobileManaged && standaloneWorkspace(thread.cwd));
      if (!projectless && !this.membershipKnown) return thread;
      const project = projectless ? undefined : assigned;
      return { ...thread, projectless, projectLabel: project?.projectLabel,
        projectId: project?.projectId, projectRoot: project?.projectRoot };
    });
  }

  async refreshProjectMembership(): Promise<void> {
    if (!this.enabled) return;
    return this.membershipLoad ??= (async () => {
      const metadata = await stat(this.projectMembershipPath);
      const stamp = `${metadata.mtimeMs}:${metadata.ctimeMs}:${metadata.size}:${metadata.ino}`;
      if (stamp === this.membershipStamp) return;
      const state = asRecord(JSON.parse(await readFile(this.projectMembershipPath, "utf8")));
      if (!state) return;
      const ids = state["projectless-thread-ids"];
      if (ids !== undefined && !Array.isArray(ids)) return;
      const next = new Set((ids ?? []).filter((id): id is string => typeof id === "string"));
      const projects = desktopProjects(state);
      // Desktop may briefly replace the state with an incomplete object.
      if (!projects.catalog && (this.projects.catalog || (!asRecord(state["local-projects"]) && !ids))) return;
      this.membershipStamp = stamp;
      const catalogChanged = projects.catalogSignature !== this.projects.catalogSignature;
      if (this.membershipKnown && !catalogChanged && next.size === this.projectlessIds.size
          && [...next].every(id => this.projectlessIds.has(id))
          && projects.signature === this.projects.signature) return;
      this.projects = projects;
      this.projectlessIds = next;
      this.membershipKnown = true;
      // Apply one Desktop revision atomically on the phone, even for multi-root projects.
      const baseVersion = this.threadIndex.currentVersion;
      const upserts: ThreadSummary[] = [];
      for (const thread of this.threadIndex.snapshot()) {
        if (thread.assistant === "antigravity") continue;
        const { projectless, projectLabel, projectId, projectRoot } = this.withMembership([thread])[0]!;
        if (thread.projectless === projectless && thread.projectLabel === projectLabel &&
            thread.projectId === projectId && thread.projectRoot === projectRoot) continue;
        const change = this.threadIndex.patch(thread.id, { projectless, projectLabel, projectId, projectRoot });
        if (change) upserts.push(...change.upserts);
      }
      // A secondary root or unused project can change without changing any
      // thread. Send the replacement map on the same index version in that case.
      if (upserts.length || (catalogChanged && this.threadIndex.isInitialized)) this.broadcast({
        type: "threads.delta", baseVersion, version: this.threadIndex.currentVersion,
        desktopProjectMap: catalogChanged ? this.projects.catalog : undefined,
        upserts, removedIds: [],
      });
    })().catch(() => {
      // Desktop can replace its state file while we read it.
    }).finally(() => { this.membershipLoad = undefined; });
  }
}
