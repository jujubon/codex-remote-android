import type { ServerMessage } from "@codex-mobile/protocol";
import type { WebSocket } from "ws";
import type { AppServerBridge } from "./app-server-bridge.js";
import { legacyHistory, sizedHistory } from "./history-wire.js";
import { asRecord } from "./gateway-values.js";
import { canonicalContentImagePaths, isMethodUnavailable, threadMetadataFromPayload, turnInProgress,
  turnTimestamp } from "./gateway-thread-projection.js";

interface ThreadTurnsListResult {
  data?: Array<Record<string, unknown>>;
  nextCursor?: string | null;
  backwardsCursor?: string | null;
}

// Both live-history repair and phone paging use the same cursor and cached-turn rules.
// All output goes through the gateway's per-socket filtering and size controls.
export class GatewayHistory {
  constructor(
    private readonly bridge: Pick<AppServerBridge, "request">,
    private readonly send: (socket: WebSocket, message: ServerMessage) => void,
  ) {}

  async readTurnsPage(
    threadId: string,
    cursor: string | null,
    limit: number,
    knownTurnIds?: string[],
    replayLatest = 0,
    timeoutMs?: number,
    forPhone = false,
  ): Promise<{
    turns: Array<Record<string, unknown>>;
    cachedTurns: Array<Record<string, unknown>>;
    history: { nextCursor: string | null; backwardsCursor: string | null; hasMore: boolean; legacyFullHistory?: boolean };
  }> {
    const known = new Set((knownTurnIds ?? []).slice(0, 500));
    // The phone's old cache could contain the prompt and reply without the complete process.
    const cached = (turn: Record<string, unknown>) => known.has(String(turn.id ?? "")) && !turnInProgress(turn)
      && !(Array.isArray(turn.items) && turn.items.some(value => {
        const item = asRecord(value);
        return item && (item.type === "agentMessage" ? item.phase === "commentary"
          : item.type !== "userMessage" && item.type !== "steeringUserMessage");
      }));
    try {
      const fetchPage = async (count: number) => await this.bridge.request("thread/turns/list", {
        threadId,
        ...(cursor ? { cursor } : {}),
        limit: count,
        sortDirection: "desc",
        itemsView: "full",
      }, timeoutMs) as ThreadTurnsListResult;
      const result = forPhone ? await sizedHistory(limit, fetchPage) : await fetchPage(limit);
      const recent = result.data ?? [];
      return {
        turns: recent.filter((turn, index) => index < replayLatest || !cached(turn)).reverse(),
        cachedTurns: recent.filter(cached).reverse(),
        history: {
          nextCursor: result.nextCursor ?? null,
          backwardsCursor: result.backwardsCursor ?? null,
          hasMore: Boolean(result.nextCursor),
        },
      };
    } catch (error) {
      if (!isMethodUnavailable(error)) throw error;
      const result = await this.bridge.request("thread/read", { threadId, includeTurns: true }, timeoutMs);
      const metadata = threadMetadataFromPayload(result, threadId);
      const allTurns = Array.isArray(metadata.turns) ? metadata.turns.filter((turn): turn is Record<string, unknown> => Boolean(asRecord(turn))) : [];
      if (forPhone) {
        const { data, nextCursor } = legacyHistory(allTurns, cursor, limit);
        return {
          turns: data.filter((turn, index) => index < replayLatest || !cached(turn)).reverse(),
          cachedTurns: data.filter(cached).reverse(),
          history: { nextCursor, backwardsCursor: null, hasMore: Boolean(nextCursor), legacyFullHistory: !cursor && !nextCursor },
        };
      }
      return {
        turns: allTurns.filter((turn, index) => index >= allTurns.length - replayLatest || !cached(turn)),
        cachedTurns: allTurns.filter(cached),
        history: { nextCursor: null, backwardsCursor: null, hasMore: false, legacyFullHistory: true },
      };
    }
  }

  replayCachedItems(socket: WebSocket, threadId: string, cachedTurns: Record<string, unknown>[]): void {
    // A cached turn may be missing its final reply or a user message containing an image.
    for (const turn of cachedTurns) {
      const turnId = turn.id;
      if (typeof turnId !== "string" || !Array.isArray(turn.items)) continue;
      const rawTime = turn.completedAtMs ?? turn.turnCompletedAtMs ?? turn.completedAt ?? turnTimestamp(turn);
      const completedAtMs = typeof rawTime === "number" && rawTime > 0
        ? rawTime < 1_000_000_000_000 ? rawTime * 1_000 : rawTime
        : undefined;
      for (const rawItem of turn.items) {
        const item = asRecord(rawItem);
        if (!item || typeof item.id !== "string") continue;
        const finalReply = item.type === "agentMessage" && item.phase !== "commentary";
        const hasImage = item.type === "userMessage" && canonicalContentImagePaths(item).length > 0;
        if (!finalReply && !hasImage) continue;
        this.send(socket, {
          type: "event",
          method: "item/completed",
          params: { threadId, turnId, ...(finalReply ? { completedAtMs } : {}), item },
        });
      }
    }
  }
}
