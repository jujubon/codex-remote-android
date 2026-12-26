import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { loadedSnapshot, SharedRpc, SharedTurnClient } from "../src/shared-turns.js";

function session() {
  const actions: Array<[string, any]> = [];
  const state = { loaded: true, status: "active", turn: "live", loseAck: false };
  const rpc = {
    ready: true, close() {},
    async request(method: string, params: any) {
      switch (method) {
        case "thread/loaded/list": return params.cursor ? { data: state.loaded ? ["t"] : [] } : { data: ["other"], nextCursor: "page2" };
        case "thread/read": return { thread: { id: "t", status: { type: state.status } } };
        case "thread/turns/list": return { data: [{ id: state.turn, status: "inProgress", items: [] }] };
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
