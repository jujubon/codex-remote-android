import { activeFlags, statusType } from "./gateway-thread-projection.js";
import { asRecord } from "./gateway-values.js";

export class GatewayAppServerTurns {
  private readonly statuses = new Map<string, unknown>();
  private readonly currentTurns = new Map<string, string>();
  private readonly completedTurns = new Map<string, string>();
  private readonly quotaFailures = new Map<string, string>();

  resetRuntime(): void {
    this.statuses.clear();
    this.currentTurns.clear();
    this.completedTurns.clear();
  }

  get hasCurrentTurns(): boolean { return this.currentTurns.size > 0; }
  currentId(threadId: string): string | undefined { return this.currentTurns.get(threadId); }
  completedId(threadId: string): string | undefined { return this.completedTurns.get(threadId); }
  status(threadId: string): unknown { return this.statuses.get(threadId); }
  trackedThreads(): IterableIterator<string> { return this.statuses.keys(); }
  hasQuotaFailure(threadId: string): boolean { return this.quotaFailures.has(threadId); }
  quotaFailureId(threadId: string): string | undefined { return this.quotaFailures.get(threadId); }

  started(threadId: string, value: unknown): void {
    const outer = asRecord(value);
    const turn = asRecord(outer?.turn) ?? outer;
    const turnId = typeof turn?.id === "string" ? turn.id : typeof turn?.turnId === "string" ? turn.turnId : null;
    if (turnId && this.completedTurns.get(threadId) === turnId) return;
    this.quotaFailures.delete(threadId);
    if (turnId) this.currentTurns.set(threadId, turnId);
    const previous = asRecord(this.statuses.get(threadId));
    this.statuses.set(threadId, {
      type: "active",
      activeFlags: activeFlags(previous),
    });
  }

  completed(threadId: string, turn: Record<string, unknown> | null): void {
    const completedTurnId = typeof turn?.id === "string"
      ? turn.id
      : typeof turn?.turnId === "string"
        ? turn.turnId
        : null;
    const currentTurnId = this.currentTurns.get(threadId);
    if (currentTurnId && completedTurnId && currentTurnId !== completedTurnId) return;
    this.currentTurns.delete(threadId);
    if (completedTurnId) this.completedTurns.set(threadId, completedTurnId);
    this.statuses.set(threadId, { type: "idle" });
  }

  observeStatus(threadId: string, status: unknown): void {
    const normalized = asRecord(status);
    if (!normalized || typeof normalized.type !== "string") return;
    this.statuses.set(threadId, normalized);
  }

  isActive(threadId: string): boolean {
    if (this.currentTurns.has(threadId)) return true;
    return statusType(this.statuses.get(threadId)) === "active";
  }

  markQuotaFailure(threadId: string, turnId: string): boolean {
    const current = this.currentTurns.get(threadId);
    if (current && current !== turnId) return false;
    this.quotaFailures.set(threadId, turnId);
    if (this.quotaFailures.size > 1000)
      this.quotaFailures.delete(this.quotaFailures.keys().next().value!);
    return true;
  }
}
