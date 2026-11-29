import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { CompletionEvent } from "@codex-mobile/protocol";

const retentionMs = 24 * 60 * 60 * 1000;
const capacity = 256;
const statuses = new Set(["completed", "failed", "interrupted", "quota_limited"]);
type Completion = Omit<CompletionEvent, "sequence" | "observedAt">;
type Journal = { generation: string; sequence: number; events: CompletionEvent[] };

function validCompletion(value: Completion): boolean {
  return typeof value.threadId === "string" && value.threadId.length > 0 && value.threadId.length <= 200
    && typeof value.turnId === "string" && value.turnId.length > 0 && value.turnId.length <= 200 && statuses.has(value.status);
}

export class CompletionJournal {
  private document: Journal = { generation: randomUUID(), sequence: 0, events: [] };
  private writes = Promise.resolve();

  private constructor(private readonly filename: string, private readonly now: () => number) {}

  static async open(filename: string, now = Date.now): Promise<CompletionJournal> {
    const journal = new CompletionJournal(filename, now);
    const text = await readFile(filename, "utf8").catch(error => {
      if (error.code !== "ENOENT") throw error;
      return "";
    });
    if (text) {
      const stored: Journal = JSON.parse(text);
      if (typeof stored.generation !== "string" || !stored.generation || !Number.isSafeInteger(stored.sequence)
        || stored.sequence < 0 || !Array.isArray(stored.events)
        || stored.events.some((event, index) => !event || !validCompletion(event)
          || !Number.isSafeInteger(event.sequence) || event.sequence <= (stored.events[index - 1]?.sequence ?? 0)
          || event.sequence > stored.sequence || !Number.isFinite(event.observedAt))) throw new Error("Invalid completion journal");
      journal.document = { ...stored, events: journal.recent(stored.events) };
    }
    return journal;
  }

  replay(generation?: string, after?: number) {
    const current = this.document;
    const cursor = generation === current.generation && Number.isSafeInteger(after) && after! >= 0 && after! <= current.sequence ? after! : 0;
    return { generation: current.generation, events: this.recent(current.events).filter(event => event.sequence > cursor) };
  }

  get generation(): string { return this.document.generation; }

  record(completion: Completion): Promise<CompletionEvent | undefined> {
    const save = this.writes.then(async () => {
      if (!validCompletion(completion)) return;
      const current = this.document;
      const existing = this.recent(current.events);
      if (existing.some(event => event.threadId === completion.threadId && event.turnId === completion.turnId)) return;
      const event = { ...completion, sequence: current.sequence + 1, observedAt: this.now() };
      const next = { ...current, sequence: event.sequence, events: [...existing, event].slice(-capacity) };
      await mkdir(dirname(this.filename), { recursive: true, mode: 0o700 });
      const temporary = `${this.filename}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify(next), { mode: 0o600, flag: "wx" });
        await rename(temporary, this.filename);
      } catch (error) {
        await unlink(temporary).catch(() => undefined);
        throw error;
      }
      this.document = next;
      return event;
    });
    this.writes = save.then(() => undefined, () => undefined);
    return save;
  }

  flush(): Promise<void> { return this.writes; }

  private recent(events: CompletionEvent[]): CompletionEvent[] {
    const cutoff = this.now() - retentionMs;
    return events.filter(event => event.observedAt >= cutoff).slice(-capacity);
  }
}
