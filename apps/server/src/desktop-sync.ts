import { createHash } from "node:crypto";
import { rolloutPath, watchRollout } from "./desktop-rollout.js";
import { asRecord } from "./gateway-values.js";
import { nativeSnapshotStatus, turnInProgress } from "./gateway-thread-projection.js";

type Row = Record<string, unknown>;
export type DesktopReadMode = "native" | "history" | "unavailable";
export interface DesktopSnapshot {
  thread: Row;
  turns: Row[];
  source: "native" | "history";
}

export function nativeSnapshot(id: string, raw: unknown): DesktopSnapshot | undefined {
  const data = asRecord(raw);
  const thread = asRecord(data?.thread);
  if (thread?.id !== id || !Array.isArray(data?.turns) || !data.turns.every(t => {
    const turn = asRecord(t);
    return typeof turn?.id === "string" && turn.id && Array.isArray(turn.items) && (turnInProgress(turn) || finished(turn));
  })) return;
  return { thread, turns: data.turns, source: "native" };
}

// A separate app-server process can see an unfinished Desktop rollout as
// interrupted/notLoaded. Neither value confirms that its owner stopped.
export function historySnapshot(id: string, raw: unknown, page: unknown, activeId?: string): DesktopSnapshot | undefined {
  const thread = asRecord(asRecord(raw)?.thread);
  const data = asRecord(page)?.data;
  const turn = Array.isArray(data) ? asRecord(activeId ? data.find(row => asRecord(row)?.id === activeId) : data[0]) : null;
  if (thread?.id !== id || !turn || typeof turn.id !== "string" || !Array.isArray(turn.items)) return;
  if (turn.status === "interrupted" && !(Number(turn.completedAt ?? turn.completedAtMs) > 0)) {
    if (!activeId) return { source: "history", thread, turns: [{ ...turn, status: "unknown" }] };
    return { source: "history", thread: { ...thread, status: { type: "active" } },
      turns: [{ ...turn, status: "inProgress" }] };
  }
  if (!turnInProgress(turn) && !finished(turn)) return;
  return { source: "history", thread: { ...thread, status: { type: turnInProgress(turn) ? "active" : "idle" } }, turns: [turn] };
}

function finished(turn: Row) {
  return ["completed", "failed", "interrupted", "canceled", "cancelled"].includes(String(turn.status).toLowerCase());
}

function fingerprint(data: DesktopSnapshot) {
  return createHash("sha256").update(JSON.stringify([data.source, data.thread.sharedTurnId, data.thread.sharedDetached, data.thread.title, data.thread.updatedAt,
    data.thread.model, data.thread.reasoningEffort, nativeSnapshotStatus(data.thread, data.turns), data.turns])).digest("hex");
}

interface Follow {
  due: number;
  busy: boolean;
  failures: number;
  retryNative: number;
  activeId?: string;
  until: number;
  digest?: string;
  file?: string;
  wake?: NodeJS.Timeout;
  dirty?: boolean;
  started: number;
  historyReady?: boolean;
  release?: () => void;
  pending?: { previous: string | null; expected?: string; expires: number };
}

interface Dependencies {
  home: string;
  selected(): Set<string>;
  eligible(id: string): boolean;
  submitting?(id: string): boolean;
  watch?: typeof watchRollout;
  read(id: string): Promise<DesktopSnapshot | undefined>;
  history(id: string, activeId?: string): Promise<DesktopSnapshot | undefined>;
  publish(id: string, data: DesktopSnapshot, complete: boolean, valid: () => boolean): Promise<void>;
  mode(value?: DesktopReadMode): void;
}

/** Read-only follower. Never starts/resumes a thread or retries a submission. */
export class DesktopSync {
  private readonly follows = new Map<string, Follow>();
  private readonly opening = new Map<string, number>();
  private timer?: NodeJS.Timeout;
  private running = 0;

  constructor(private readonly deps: Dependencies) {}

  start() {
    this.timer ??= setInterval(() => this.tick(), 250);
    this.timer.unref();
  }

  close() {
    clearInterval(this.timer);
    this.timer = undefined;
    for (const id of this.follows.keys()) this.forget(id);
  }

  forget(id: string) {
    const state = this.follows.get(id);
    this.follows.delete(id);
    clearTimeout(state?.wake);
    state?.release?.();
  }

  private follow(id: string): Follow {
    let state = this.follows.get(id);
    if (!state) {
      state = { due: 0, busy: false, failures: 0, retryNative: 0, until: 0, started: 0 };
      this.follows.set(id, state);
    }
    return state;
  }

  async duringOpen(id: string, load: () => Promise<void>) {
    this.opening.set(id, (this.opening.get(id) ?? 0) + 1);
    try { await load(); }
    finally {
      const count = this.opening.get(id)! - 1;
      if (count) this.opening.set(id, count);
      else this.opening.delete(id);
    }
  }

  // Keep the completion boundary across an IPC disconnect, not Desktop ownership.
  lostOwner(id: string, activeId: string | null) {
    if (!this.timer || !activeId || !this.deps.selected().has(id)) return;
    const state = this.follow(id);
    state.activeId = activeId;
    state.until = Date.now() + 30 * 60_000;
    state.due = 0;
  }

  // Only trust the local App Server's path, never a path from a phone.
  opened(id: string, file: unknown, snapshot?: DesktopSnapshot) {
    if (!this.timer || !this.deps.eligible(id) || !this.deps.selected().has(id)) return;
    const state = this.follow(id);
    if (!state.busy && snapshot && !state.pending) {
      const last = snapshot.turns.at(-1);
      if (!state.activeId || !last || !finished(last)) {
        state.digest = fingerprint(snapshot);
        state.due = Date.now() + 750;
      }
      if (last && turnInProgress(last)) {
        state.activeId = String(last.id);
        state.until = Date.now() + 30 * 60_000;
      }
      this.deps.mode(snapshot.source);
    }
    this.observe(id, state, file);
  }

  private observe(id: string, state: Follow, raw: unknown) {
    const file = rolloutPath(this.deps.home, id, raw);
    if (!file || file === state.file) return;
    state.release?.();
    state.file = file;
    state.release = (this.deps.watch ?? watchRollout)(file, () => {
      if (state.file === file) this.changed(id, state);
    });
  }

  // Coalesce a burst from the first event, without repeatedly pushing the
  // deadline back. A write during a read needs one trailing reconciliation.
  private changed(id: string, state: Follow) {
    if (this.follows.get(id) !== state || state.wake || (state.failures && !state.historyReady)) return;
    if (state.busy) { state.dirty = true; return; }
    const minGap = !this.deps.selected().has(id) ? 1500 : state.historyReady ? 1000 : 400;
    const due = Math.max(Date.now() + 70, state.started + minGap);
    if (state.due <= due) return;
    state.due = due;
    state.wake = setTimeout(() => {
      state.wake = undefined;
      if (this.follows.get(id) === state) this.tick();
    }, due - Date.now());
    state.wake.unref();
  }

  submitted(id: string, previous: string | null, expected?: string) {
    if (!this.timer) return;
    const file = this.follows.get(id)?.file;
    this.forget(id);
    const state = this.follow(id);
    state.pending = { previous, expected, expires: Date.now() + 180_000 };
    this.observe(id, state, file);
  }

  hasPending(id: string) { return Boolean(this.follows.get(id)?.pending); }
  active(id: string) { return Boolean(this.follows.get(id)?.activeId); }
  activeIds() { return [...this.follows].filter(([, s]) => s.activeId || s.pending).map(([id]) => id); }

  private tick() {
    const selected = this.deps.selected();
    const now = Date.now();
    for (const id of selected) if (this.deps.eligible(id)) this.follow(id);
    for (const [id, state] of this.follows) {
      if (this.deps.submitting?.(id)) continue;
      if (state.pending && now >= state.pending.expires) state.pending = undefined;
      if (!this.deps.eligible(id) || (!selected.has(id) && !state.pending && now >= state.until)) {
        this.forget(id);
        continue;
      }
      if (this.running >= 2 || state.busy || now < state.due || this.opening.has(id)) continue;
      state.busy = true;
      state.started = now;
      clearTimeout(state.wake);
      state.wake = undefined;
      this.running++;
      state.due = Infinity;
      void this.refresh(id, state).catch(() => {
        state.dirty = false;
        state.historyReady = false;
        state.due = Date.now() + 3000;
      }).finally(() => {
        if (!Number.isFinite(state.due)) state.due = Date.now() + 500;
        state.busy = false;
        this.running--;
        if (state.dirty) {
          state.dirty = false;
          this.changed(id, state);
        }
      });
    }
    if (!this.follows.size) this.deps.mode();
  }

  private async refresh(id: string, state: Follow) {
    const visible = () => this.deps.selected().has(id);
    const valid = () => this.follows.get(id) === state && this.deps.eligible(id) &&
      (visible() || Boolean(state.pending) || state.until > Date.now());
    let data: DesktopSnapshot | undefined;
    if (Date.now() >= state.retryNative) {
      data = await this.deps.read(id).catch(() => undefined);
      if (!valid()) return;
      if (data) {
        state.failures = state.retryNative = 0;
      } else {
        state.retryNative = Date.now() + Math.min(30_000, 1000 * 2 ** Math.min(state.failures++, 5));
      }
    }
    if (!data) data = await this.deps.history(id, state.activeId ?? state.pending?.expected).catch(() => undefined);
    if (!valid()) return;
    const now = Date.now();
    const selected = visible();
    state.historyReady = data?.source === "history";
    if (selected) this.deps.mode(data?.source ?? "unavailable");
    if (!data) {
      state.due = now + Math.min(10_000, 1000 * Math.max(1, state.failures));
      return;
    }
    if (data.source === "history") this.observe(id, state, data.thread.path);
    const last = data.turns.at(-1);
    // A queued turn may already be visible before we see the preceding final.
    // Only complete the exact turn previously observed, never an unrelated one.
    const previous = state.activeId ?? state.pending?.expected;
    if (data.source === "native" && last && previous && previous !== last.id && last.id !== state.pending?.previous) {
      const missed = await this.deps.history(id, previous).catch(() => undefined);
      if (!valid()) return;
      const prior = missed?.turns.at(-1);
      if (missed && prior?.id === previous && finished(prior)) {
        await this.deps.publish(id, { ...missed, thread: data.thread }, true, valid);
        if (!valid()) return;
        state.activeId = state.pending = undefined;
      }
    }
    if (!last || (state.pending && (state.pending.expected ? last.id !== state.pending.expected : last.id === state.pending.previous))) {
      state.due = now + (state.pending ? 1200 : 5000);
      return;
    }
    const active = turnInProgress(last);
    const complete = finished(last) && (state.activeId === last.id || Boolean(state.pending));
    const digest = fingerprint(data);
    if (state.digest !== digest || complete) {
      await this.deps.publish(id, data, complete, valid);
      if (!valid()) return;
      state.digest = digest;
    }
    if (active || finished(last)) state.pending = undefined;
    state.activeId = active ? String(last.id) : undefined;
    if (!active) state.until = 0;
    else if (selected || !state.until) state.until = now + 30 * 60_000;
    const delay = !selected ? 6000 : active ? 1250 : data.source === "history" ? 3000 : 5000;
    state.due = now + delay;
  }
}
