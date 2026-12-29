import { describe, expect, it, vi } from "vitest";
import { runningTasks, stopTask } from "../src/worker-tasks.js";
import { launchProfile } from "../src/shared-registry.js";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

describe("local registered task controls", () => {
  it("does not claim a conversation and rechecks the exact active turn before submitting one stop", async () => {
    const entry = { file: "fake", instance: "one", pid: 10 };
    let turn = "current";
    const sent: unknown[] = [];
    const rpc = { close: vi.fn(), async request(method: string, params: any) {
      if (method === "thread/loaded/list") return { data: ["first", "idle"] };
      if (method === "thread/read") return { thread: { id: params.threadId, name: "A\nB",
        status: { type: params.threadId === "idle" ? "idle" : "active" } } };
      if (method === "thread/turns/list" && params.itemsView === "notLoaded")
        return { data: [{ id: turn, status: "inProgress" }] };
      if (method === "turn/interrupt") { sent.push(params); return {}; }
      throw new Error(method);
    } };
    const connect = async () => rpc;
    const { result, incomplete } = await runningTasks("file", connect, async () => [entry]);
    expect(incomplete).toBe(false);
    expect(result).toEqual([{ ...entry, threadId: "first", turnId: "current", title: "A B" }]);
    turn = "next";
    expect(await stopTask(result[0], connect)).toBe(false);
    expect(sent).toHaveLength(0);
    turn = "current";
    expect(await stopTask(result[0], connect)).toBe(true);
    expect(sent).toEqual([{ threadId: "first", turnId: "current" }]);
    expect(rpc.close).toHaveBeenCalledTimes(3);
  });

  it("requires a login and separates account, configuration and flags without exposing them", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rovedock-ident-"));
    try {
      const profile = (flags: string[] = []) => launchProfile("codex.exe", { CODEX_HOME: dir }, flags, []);
      expect(await profile()).toBeUndefined();
      const login = (key: string) => writeFile(join(dir, "auth.json"), JSON.stringify({ OPENAI_API_KEY: key }));
      await login("synthetic-user-A");
      const a = await profile();
      expect(a).toMatch(/^[a-f0-9]{64}$/);
      expect(await profile()).toBe(a);
      expect(await profile(["--strict-config"])).not.toBe(a);
      await login("synthetic-user-B");
      expect(await profile()).not.toBe(a);
      await login("synthetic-user-A");
      await writeFile(join(dir, "config.toml"), "model='offline'");
      expect(await profile()).not.toBe(a);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
