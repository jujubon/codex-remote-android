import { describe, expect, it } from "vitest";
import { HistoryWire, historyCount, historyPayload, legacyHistory, sizedHistory } from "../src/history-wire.js";
import { boundedHistoryLimit } from "../src/gateway-thread-projection.js";

describe("wire history", () => {
  const turns = Array.from({ length: 12 }, (_, i) => ({
    id: "t" + i, items: [{ id: "cmd-" + i, type: "commandExecution",
      command: "list", aggregatedOutput: "测".repeat(i === 5 ? 600000 : 130000) }],
  }));

  it("walks opaque cursors without skipping the discarded part of any fetch", async () => {
    let cursor: string | null = null;
    const seen: string[] = [];
    do {
      const start: number = cursor ? Number(cursor.slice(2)) : 0;
      const page: {data: typeof turns;nextCursor: string | null} = await sizedHistory(20, async limit => ({
        data: turns.slice(start, start + limit),
        nextCursor: start + limit < turns.length ? "c:" + (start + limit) : null,
      }));
      expect(page.data.length).toBeLessThanOrEqual(3);
      if (page.data[0] === turns[5]) expect(page.data.length).toBe(1);
      seen.push(...page.data.map(t => t.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(turns.map(t => t.id));
  });

  it("avoids gaps with missing cursors, bounds light mode, and handles empty history", async () => {
    expect(await sizedHistory(20, async n => ({ data: turns.slice(0, n) }))).toEqual({ data: turns });
    expect(historyCount([])).toBe(0);
    expect([0, 2, 100, NaN].map(boundedHistoryLimit)).toEqual([1, 2, 50, 20]);
    expect(legacyHistory([], null, 20)).toEqual({ data: [], nextCursor: null });
  });

  it("continues legacy history relative to a stable turn even as new turns arrive", () => {
    const all = [...turns].reverse();
    const first = legacyHistory(all, null, 20);
    const second = legacyHistory([...all, { id: "new" }], first.nextCursor, 20);
    expect([...first.data, ...second.data]).toEqual(turns.slice(0, 5));
    expect(legacyHistory(all, second.nextCursor, 20).data).toEqual([turns[5]]);
    expect(() => legacyHistory([], first.nextCursor, 20)).toThrow(/历史位置/);
  });

  it("projects immutable events and verifies the conversation and byte positions for every part", () => {
    const wire = new HistoryWire();
    const item = turns[0].items[0];
    const preview = (wire.event("A", { item }) as any).item;
    expect(preview.command).toBe(item.command);
    expect(preview.aggregatedOutput).not.toBe(item.aggregatedOutput);
    const { key, bytes } = preview.roveDetail;
    const chunks: Buffer[] = [];
    for (let i = 0; i < bytes; i += 192 * 1024) chunks.push(Buffer.from(wire.chunk("A", key, i).data, "base64"));
    expect(JSON.parse(Buffer.concat(chunks).toString())).toEqual(item);
    expect(() => wire.chunk("B", key, 0)).toThrow();
    for (const offset of [-1, 1, bytes, NaN]) expect(() => wire.chunk("A", key, offset)).toThrow();
    wire.clear();
    expect(() => wire.chunk("A", key, 0)).toThrow();
  });

  it("keeps pending questions and uses bounded storage for generated images", () => {
    const wire = new HistoryWire(300);
    const image = { type: "imageGeneration", result: "x".repeat(140) };
    const first = (wire.event("A", { item: image }) as any).item;
    expect(first.result).toBeUndefined();
    wire.event("B", { item: image });
    expect(() => wire.chunk("A", first.roveDetail.key, 0)).toThrow(/过期/);
    const question = { type: "agentMessage", questions: [{ prompt: "x".repeat(70000) }] };
    const huge = { ...image, result: "x".repeat(500) };
    const snapshot = wire.snapshot({ id: "A", turns: [{items: [question, huge]}] }) as any;
    expect(snapshot.turns[0].items[0]).toEqual(question);
    expect(snapshot.turns[0].items[1]).toMatchObject({content: expect.stringContaining("电脑端")});
  });

  it("bounds even a single extreme turn and returns a correlated error instead of a socket close", () => {
    const wire = new HistoryWire();
    const projected = wire.turns("A", [{ items: Array.from({ length: 3200 }, (_, i) => ({
      id: String(i), type: "commandExecution", command: "x".repeat(850),
    })) }]);
    expect(JSON.parse(historyPayload({ type: "thread.history", turns: projected }, "req"))).toMatchObject({
      type: "error", code: "history_too_large", requestId: "req",
    });
    expect(JSON.parse(historyPayload({ turns: wire.turns("A", [turns[5]]) })).turns[0].items[0].roveDetail).toBeTruthy();
  });
});

it("retains long replies inline unless the item or page exceeds its budget", () => {
  const wire = new HistoryWire();
  const item = { id: "a", type: "agentMessage", text: "答".repeat(30000) + "末尾" };
  expect(wire.event("A", { item })).toEqual({ item });
  const huge = { ...item, text: item.text.repeat(4) };
  const ref = (wire.event("A", { item: huge }) as any).item.roveDetail;
  expect(ref.bytes).toBe(Buffer.byteLength(JSON.stringify(huge)));
  const page = wire.turns("A", [{ items: Array(16).fill(item) }]) as any[];
  expect(page[0].items[0].roveDetail.bytes).toBe(Buffer.byteLength(JSON.stringify(item)));
  const limited = new HistoryWire(1024);
  expect((limited.event("A", { item: huge }) as any).item.text).toContain("电脑端");
});
