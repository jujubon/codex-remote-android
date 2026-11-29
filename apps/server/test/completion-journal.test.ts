import { mkdtemp, readFile, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { CompletionJournal } from "../src/completion-journal.js";

it("delivers unique completion cursors across concurrent writes, reconnects and host restarts", async () => {
  const root = await mkdtemp(join(tmpdir(), "cmr-completions-"));
  const path = join(root, "completions.json");
  let now = 1_800_000_000_000;
  try {
    const store = await CompletionJournal.open(path, () => now);
    const first = { threadId: "thread", turnId: "first", status: "completed" as const };
    const second = { threadId: "thread", turnId: "second", status: "failed" as const };
    const [record, duplicate, next] = await Promise.all([store.record(first), store.record(first), store.record(second)]);
    expect(record).toMatchObject({ ...first, sequence: 1 });
    expect(duplicate).toBeUndefined();
    expect(next).toMatchObject({ ...second, sequence: 2 });

    const reopened = await CompletionJournal.open(path, () => now);
    expect(reopened.generation).toBe(store.generation);
    expect(reopened.replay(store.generation, 1).events).toEqual([next]);
    expect(reopened.replay("different-host", 100).events).toEqual([record, next]);
    expect(Object.keys(JSON.parse(await readFile(path, "utf8")).events[0]).sort())
      .toEqual(["observedAt", "sequence", "status", "threadId", "turnId"]);

    now += 24 * 60 * 60 * 1000 + 1;
    expect(reopened.replay().events).toEqual([]);
    expect(await reopened.record({ ...first, turnId: "third" })).toMatchObject({ sequence: 3 });
  } finally {
    await rm(path, { force: true });
    await rmdir(root);
  }
});
