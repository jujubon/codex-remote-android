import { EventEmitter } from "node:events";
import { watch, watchFile, unwatchFile } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { watchRollout } from "../src/desktop-rollout.js";

vi.mock("node:fs", () => ({ watch: vi.fn(), watchFile: vi.fn(), unwatchFile: vi.fn() }));
afterEach(() => vi.resetAllMocks());

it.each(["error", "rename"])("falls back once after %s, and releases the file listener", event => {
  const watcher = Object.assign(new EventEmitter(), { close: vi.fn() });
  vi.mocked(watch).mockImplementationOnce((...args: unknown[]) => {
    watcher.on("change", args.at(-1) as (event: string) => void);
    return watcher as ReturnType<typeof watch>;
  });
  const changed = vi.fn();
  const stop = watchRollout("fixture.jsonl", changed);
  watcher.emit("change", "change");
  expect(changed).toHaveBeenCalledOnce();
  if (event === "error") watcher.emit("error", new Error("watch interrupted"));
  else watcher.emit("change", "rename");
  watcher.emit("error", new Error("closing"));
  expect(watcher.close).toHaveBeenCalled();
  expect(watchFile).toHaveBeenCalledOnce();
  expect(watchFile).toHaveBeenCalledWith("fixture.jsonl", { persistent: false, interval: 450 }, changed);
  stop();
  expect(unwatchFile).toHaveBeenCalledWith("fixture.jsonl", changed);
  changed.mockClear();
  watcher.emit("change", "change");
  watcher.emit("error", new Error("late error"));
  expect(changed).not.toHaveBeenCalled();
  expect(watchFile).toHaveBeenCalledOnce();
});

it("leaves the heartbeat usable when neither file mechanism is available", () => {
  vi.mocked(watch).mockImplementationOnce(() => { throw new Error("watch unavailable"); });
  vi.mocked(watchFile).mockImplementationOnce(() => { throw new Error("stat unavailable"); });
  const stop = watchRollout("fixture.jsonl", vi.fn());
  stop();
  expect(watchFile).toHaveBeenCalledOnce();
  expect(unwatchFile).not.toHaveBeenCalled();
});
