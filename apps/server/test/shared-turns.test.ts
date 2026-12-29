import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { loadedSnapshot, SharedRpc, SharedTurnClient } from "../src/shared-turns.js";

function session() {
  const actions: Array<[string, any]> = [];
  const state = { loaded: true, status: "active", turn: "live", loseAck: false, completedAt: 0 };
  const rpc = {
    ready: true, close() {},
    async request(method: string, params: any) {
      switch (method) {
        case "thread/loaded/list": return params.cursor ? { data: state.loaded ? ["t"] : [] } : { data: ["other"], nextCursor: "page2" };
        case "thread/read": return { thread: { id: "t", status: { type: state.status } } };
        case "thread/turns/list": return { data: [{ id: state.turn, status: state.status === "idle" ? "interrupted" : "inProgress", completedAt: state.completedAt, items: [] }] };
        case "turn/steer":
        case "turn/interrupt":
          actions.push([method, params]);
          if (state.loseAck) throw new Error("lost receipt");
          return method === "turn/steer" ? { turnId: state.turn } : {};
        default: throw Error("unexpected call " + method);
      }
    },
  };
  const client = new SharedTurnClient(fileURLToPath(import.meta.url), async () => rpc as unknown as SharedRpc);
  return { state, actions, client, rpc };
}

describe("Shared Windows execution", () => {
  it("reconciles a detached turn only with its own terminal receipt", async () => {
    const old = session();
    const client = new SharedTurnClient("absent", async () => old.rpc as unknown as SharedRpc,
      async () => [{ file: "old", pid: 19, instance: "prior" }]);
    expect((await client.read("t"))?.thread.sharedDetached).toBe(true);
    old.state.status = "idle";
    expect(await client.read("t")).toBeUndefined();
    old.state.completedAt = 100;
    old.state.turn = "other";
    expect(await client.read("t")).toBeUndefined();
    old.state.turn = "live";
    expect((await client.read("t"))?.turns.at(-1)).toMatchObject({ id: "live", status: "interrupted" });
    expect(await client.read("t")).toBeUndefined();
    expect(old.actions).toEqual([]);
    client.close();
  });
  it("allows only a confirmed stop on the previous worker, even after the active endpoint changes", async () => {
    const current = session(), old = session();
    current.state.loaded = false;
    const client = new SharedTurnClient(fileURLToPath(import.meta.url),
      async file => (file === "previous" ? old.rpc : current.rpc) as unknown as SharedRpc,
      async () => [{ file: "previous", pid: 19, instance: "prior" }]);
    expect((await client.read("t"))?.thread).toMatchObject({ sharedTurnId: "live", sharedDetached: true });
    await expect(client.control("t", "live", { input: [], clientUserMessageId: "test" })).rejects.toMatchObject({ code: "no_active_turn" });
    old.state.turn = "replaced";
    await expect(client.control("t", "live")).rejects.toMatchObject({ code: "no_active_turn" });
    await client.control("t", "replaced");
    expect(old.actions).toEqual([["turn/interrupt", { threadId: "t", turnId: "replaced" }]]);
    expect(current.actions).toEqual([]);
    client.close();
  });
  it("does not guess among two reported background owners", async () => {
    const old = session();
    const client = new SharedTurnClient("absent", async () => old.rpc as unknown as SharedRpc,
      async () => ["a", "b"].map((file, pid) => ({ file, pid, instance: file })));
    await expect(client.read("t")).rejects.toMatchObject({ code: "shared_unconfirmed" });
    await expect(client.control("t", "live")).rejects.toMatchObject({ code: "no_active_turn" });
    expect(old.actions).toEqual([]);
    client.close();
  });
  it("probes the shared service without reading, resuming or steering a thread", async () => {
    const calls: unknown[] = [];
    const rpc = { ready: true, close() {}, async request(method: string, params: unknown) {
      calls.push([method, params]);
      return { data: [] };
    } };
    const client = new SharedTurnClient(fileURLToPath(import.meta.url), async () => rpc as unknown as SharedRpc);
    expect(await client.probe()).toBe(true);
    rpc.ready = false;
    expect(await client.probe()).toBe(false);
    expect(calls).toEqual([["thread/loaded/list", { limit: 1 }]]);
    client.close();
  });

  it("does not claim an independent service's history or inactive turns", async () => {
    const { rpc, state } = session();
    state.loaded = false;
    expect(await loadedSnapshot(rpc, "t")).toBeUndefined();
    state.loaded = true;
    state.status = "notLoaded";
    expect(await loadedSnapshot(rpc, "t")).toBeUndefined();
    state.status = "active";
    expect((await loadedSnapshot(rpc, "t"))?.thread.sharedTurnId).toBe("live");
  });
  it("checks ownership again immediately before steering and before manual stop", async () => {
    const { client, state, actions } = session();
    const guide = { input: [{ type: "text", text: "change direction" }], clientUserMessageId: "test" };
    await client.control("t", "live", guide);
    state.turn = "next";
    await expect(client.control("t", "live")).rejects.toMatchObject({ code: "no_active_turn" });
    await expect(client.control("t", "live", guide)).rejects.toMatchObject({ code: "no_active_turn" });
    await client.control("t", "next");
    client.close();
    expect(actions).toEqual([
      ["turn/steer", { threadId: "t", expectedTurnId: "live", ...guide }],
      ["turn/interrupt", { threadId: "t", turnId: "next" }],
    ]);
  });
  it("never repeats a stop with a missing acknowledgement, even after reading again", async () => {
    const { client, actions, state } = session();
    state.loseAck = true;
    await expect(client.control("t", "live")).rejects.toMatchObject({ code: "submission_state_unknown" });
    await client.read("t");
    client.close();
    expect(actions).toHaveLength(1);
  });
});
