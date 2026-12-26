import { GatewayRequestError } from "./gateway-values.js";

interface TurnSubmissionEntry {
  fingerprint: string;
  createdAt: number;
  promise: Promise<unknown>;
}

const TURN_SUBMISSION_TTL_MS = 10 * 60_000;
const MAX_TURN_SUBMISSIONS = 1_000;

export class GatewayTurnSubmissions {
  private readonly entries = new Map<string, TurnSubmissionEntry>();

  forget(threadId: string, clientUserMessageId: string): void {
    this.entries.delete(threadId + ":" + clientUserMessageId);
  }

  submit(
    threadId: string,
    clientUserMessageId: string | undefined,
    fingerprint: string,
    submit: () => Promise<unknown>,
  ): Promise<unknown> {
    if (!clientUserMessageId) return submit();
    this.prune();
    const key = `${threadId}:${clientUserMessageId}`;
    const existing = this.entries.get(key);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new GatewayRequestError(
          "idempotency_conflict",
          "同一个 clientUserMessageId 被用于不同内容，已拒绝以避免重复或错配。",
        );
      }
      return existing.promise;
    }
    const promise: Promise<unknown> = Promise.resolve().then(submit).catch(error => {
      // An account gate rejects before dispatch. A requeued item must be able
      // to reuse its ID after confirmation. Never retry an uncertain delivery.
      if (error instanceof GatewayRequestError && error.code === "account_unverified" &&
          this.entries.get(key)?.promise === promise) this.entries.delete(key);
      throw error;
    });
    this.entries.set(key, {
      fingerprint,
      createdAt: Date.now(),
      promise,
    });
    return promise;
  }

  private prune(now = Date.now()): void {
    for (const [key, entry] of this.entries) {
      if (now - entry.createdAt > TURN_SUBMISSION_TTL_MS)
        this.entries.delete(key);
    }
    while (this.entries.size >= MAX_TURN_SUBMISSIONS) {
      const oldest = this.entries.keys().next().value as
        string | undefined;
      if (!oldest) break;
      this.entries.delete(oldest);
    }
  }
}
