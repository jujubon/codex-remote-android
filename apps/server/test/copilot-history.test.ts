import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { CopilotCompanion } from "../src/copilot.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

type Page = { id: string; beforeTurnId: string | null; turns: { id: string; state: string; saveFailed?: boolean }[] };
type Api = {
  threads(login: string): { id: string; state?: string; startedAt?: number; saveFailed?: boolean }[];
  send(body: object): Promise<Page>;
  receipt(body: object, login: string): Promise<{ receipt: Page | null }>;
  thread(id: string, login: string): object;
  snapshot(thread: object, paged?: boolean, before?: string): Page;
  active?: { task: Promise<void> };
  requireAccount(): Promise<{ login: string; token: string }>;
  save(): Promise<void>;
};

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "copilot-history-test-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const id = randomUUID();
  const turns = Array.from({ length: 120 }, () => ({ id: randomUUID(), state: "completed", text: "old", response: "ok" }));
  await writeFile(join(root, "threads.json"), JSON.stringify([{ id, login: "demo", opened: true, title: "chat", turns }]));
  const sendAndWait = vi.fn(async () => ({ data: { content: "reply" } }));
  const session = { sendAndWait, on: vi.fn(), setModel: async () => {}, disconnect: async () => {} };
  async function open() {
    const host = await CopilotCompanion.open(root);
    cleanup.push(() => host.close());
    return Object.assign(host, {
      requireAccount: async () => ({ login: "demo", token: "fixture" }),
      runtime: async () => ({ createSession: async () => session, resumeSession: async () => session }),
    }) as unknown as Api;
  }
  return { id, turns, open, sendAndWait, api: await open() };
}

it("persists all 121 turns, paginates by turn ID and honors a lost receipt after restart", async () => {
  const { id, turns, open, sendAndWait, api } = await fixture();
  const body = { login: "demo", threadId: id, id: randomUUID(), text: "one more", paged: true };
  await api.send(body);
  await api.active?.task;
  const reopened = await open();
  const thread = reopened.thread(id, "demo");
  expect(reopened.snapshot(thread).turns).toHaveLength(120);
  let page = reopened.snapshot(thread, true);
  expect(page.turns).toHaveLength(20);
  const all = [...page.turns];
  while (page.beforeTurnId) {
    page = reopened.snapshot(thread, true, page.beforeTurnId);
    all.unshift(...page.turns);
  }
  expect(all.map(t => t.id)).toEqual([...turns.map(t => t.id), body.id]);
  expect(() => reopened.snapshot(thread, true, randomUUID())).toThrow("历史位置");
  const query = { login: "demo", threadId: id, receiptId: body.id };
  expect((await reopened.receipt(query, "demo")).receipt?.id).toBe(id);
  expect((await reopened.receipt({ ...query, receiptId: randomUUID() }, "demo")).receipt).toBeNull();
  await expect(reopened.receipt(query, "other")).rejects.toThrow("账号");
  await reopened.send(body);
  expect(sendAndWait).toHaveBeenCalledTimes(1);
});

it("checks plain text account ownership, including a change while selecting a model, and accepts legacy clients", async () => {
  const { api, sendAndWait } = await fixture();
  const msg = { id: randomUUID(), text: "new" };
  await expect(api.send({ ...msg, login: "other" })).rejects.toThrow("账号");
  await expect(api.send({ ...msg, paged: true })).rejects.toThrow("账号");
  const auth = vi.spyOn(api, "requireAccount");
  auth.mockResolvedValueOnce({ login: "demo", token: "fixture" }).mockResolvedValueOnce({ login: "changed", token: "fixture" });
  await expect(api.send({ ...msg, login: "demo" })).rejects.toThrow("账号");
  expect(sendAndWait).not.toHaveBeenCalled();
  await api.send(msg);
  await api.active?.task;
  expect((await api.receipt({ receiptId: msg.id, login: "demo" }, "demo")).receipt?.id).toBe(msg.id);
  expect(sendAndWait).toHaveBeenCalledTimes(1);
});

it("keeps polling during final save and signals a persistence failure even on a completed turn", async () => {
  const { id, api } = await fixture();
  const thread = api.thread(id, "demo");
  const save = vi.spyOn(api, "save");
  let fail!: () => void;
  save.mockResolvedValueOnce(undefined).mockImplementationOnce(() => new Promise<void>((_, reject) => {
    fail = () => reject(new Error("fixture"));
  }));
  await api.send({ id: randomUUID(), text: "hello", threadId: id });
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(api.snapshot(thread).turns.at(-1)?.state).toBe("running");
  expect(api.threads("other")).toEqual([]);
  expect(api.threads("demo")[0]).toMatchObject({ id, state: "running", startedAt: expect.any(Number) });
  fail();
  await api.active?.task;
  expect(api.snapshot(thread).turns.at(-1)).toMatchObject({ state: "completed", saveFailed: true });
  expect(api.threads("demo")[0]).toMatchObject({ id, state: "completed", saveFailed: true, startedAt: expect.any(Number) });
});
