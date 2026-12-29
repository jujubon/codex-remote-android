import { mkdtemp, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { codexLoginIdentity, CodexLoginWatch, matchesReloadedAccount } from "../src/codex-login-watch.js";

describe("desktop Codex account changes", () => {
  it("does not acknowledge an identity which changed while the new bridge started", async () => {
    let id = "first";
    const release = vi.fn();
    const watch = new CodexLoginWatch(async () => id, () => true, async () => { id = "third"; }, release);
    await watch.start();
    watch.stop();
    watch.deferReload(id = "second");
    await watch.check();
    await watch.check();
    expect(release).toHaveBeenCalledWith(false);
  });

  it("compares the replacement login with a fresh bridge, including workspace changes", async () => {
    const home = await mkdtemp(join(tmpdir(), "cmr-login-"));
    const auth = join(home, "auth.json");
    try {
      const jwt = "test." + Buffer.from(JSON.stringify({ sub: "third", email: "third@example.test" })).toString("base64url") + ".test";
      await writeFile(auth, JSON.stringify({ tokens: { account_id: "team", id_token: jwt } }));
      const id = (await codexLoginIdentity(home))!;
      const account = { type: "chatgpt", email: "Third@example.test", accountId: "team" };
      expect(await matchesReloadedAccount(home, id, account)).toBe(true);
      expect(await matchesReloadedAccount(home, id, { ...account, accountId: "other" })).toBe(false);
      expect(await matchesReloadedAccount(home, id, { ...account, email: "second@example.test" })).toBe(false);
      expect(await matchesReloadedAccount(home, "old", account)).toBe(false);
    } finally { await rm(auth, { force: true }); await rmdir(home); }
  });
  it("settles an explicit deferral even if the login still matches the first file read", async () => {
    const restart = vi.fn(async () => undefined);
    const watch = new CodexLoginWatch(async () => "same", () => true, restart, vi.fn());
    await watch.start();
    watch.stop();
    watch.deferReload("same");
    await watch.check();
    await watch.check();
    await watch.check();
    expect(restart).toHaveBeenCalledOnce();
  });

  it("identifies account changes without treating routine token refresh as a switch", async () => {
    const home = await mkdtemp(join(tmpdir(), "cmr-login-"));
    const auth = join(home, "auth.json");
    async function login(subject: string, access: string) {
      const jwt = "test." + Buffer.from(JSON.stringify({ sub: subject })).toString("base64url") + ".test";
      await writeFile(auth, JSON.stringify({ auth_mode: "chatgpt", tokens: { account_id: "team", id_token: jwt, access_token: access } }));
      return codexLoginIdentity(home);
    }
    try {
      const first = await login("first", "old-synthetic-token");
      expect(first).toMatch(/^[0-9a-f]{64}$/);
      expect(await login("first", "new-synthetic-token")).toBe(first);
      expect(await login("second", "another-synthetic-token")).not.toBe(first);
    } finally { await rm(auth, { force: true }); await rmdir(home); }
  });

  it("limits a deferred manual reload to the requested identity", async () => {
    let identity = "first";
    const acquire = vi.fn((_deferred: boolean) => false);
    const restart = vi.fn(async () => undefined);
    const watch = new CodexLoginWatch(async () => identity, acquire, restart, vi.fn());
    await watch.start();
    watch.stop();
    identity = "second";
    watch.deferReload(identity);
    await watch.check();
    await watch.check();
    expect(acquire).toHaveBeenLastCalledWith(true);
    expect(restart).not.toHaveBeenCalled();
    identity = "third";
    await watch.check();
    await watch.check();
    expect(acquire).toHaveBeenLastCalledWith(false);
    watch.deferReload(identity);
    acquire.mockReturnValue(true);
    await watch.check();
    await watch.check();
    expect(restart).toHaveBeenCalledOnce();
  });

  it("waits for idle and ignores transient reads or already managed switches", async () => {
    let identity: string | undefined = "first";
    let idle = false;
    const restart = vi.fn(async () => undefined);
    const release = vi.fn();
    const watch = new CodexLoginWatch(async () => identity, () => idle, restart, release);
    await watch.start();
    watch.stop();
    identity = undefined;
    await watch.check();
    identity = "second";
    await watch.check();
    await watch.check();
    expect(restart).not.toHaveBeenCalled();
    idle = true;
    await watch.check();
    await watch.check();
    expect(restart).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledWith(true);
    identity = "third";
    watch.markLoaded(identity);
    await watch.check();
    await watch.check();
    expect(restart).toHaveBeenCalledOnce();
  });
});
