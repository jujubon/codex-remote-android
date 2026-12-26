import { describe, expect, it, vi } from "vitest";
import { HostUpdateWork, startsDeviceWork } from "../src/host-update-work.js";

describe("companion update admission", () => {
  it("reserves HTTP work before the first await, excludes new starts until resume and releases on errors", async () => {
    const pause = vi.fn(() => true);
    const resume = vi.fn();
    const work = new HostUpdateWork(pause, resume);
    let finish!: () => void;
    const pending = work.guard(() => new Promise<void>(resolve => { finish = resolve; }))();
    expect(work.begin()).toBe(false);
    expect(pause).not.toHaveBeenCalled();
    finish();
    await pending;
    expect(work.begin()).toBe(true);
    const run = vi.fn(async () => { throw new Error("failure"); });
    await expect(work.guard(run)()).rejects.toMatchObject({ httpStatus: 409 });
    expect(run).not.toHaveBeenCalled();
    expect(work.begin()).toBe(false);
    work.end();
    expect(resume).toHaveBeenCalledOnce();
    await expect(work.guard(run)()).rejects.toThrow("failure");
    expect(work.begin()).toBe(true);
  });

  it("leaves reads, progress, cancellation and the update request available", () => {
    for (const path of ["copilot/send", "body-review", "training/review", "training/backup", "thread/rename"]) {
      expect(startsDeviceWork("POST", "/api/device/" + path)).toBe(true);
      expect(startsDeviceWork("GET", "/api/device/" + path)).toBe(false);
    }
    for (const path of ["copilot/progress", "copilot/thread", "copilot/stop", "copilot/cancel", "update/start"]) {
      expect(startsDeviceWork("POST", "/api/device/" + path)).toBe(false);
    }
  });
});
