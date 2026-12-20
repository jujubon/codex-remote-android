import { afterEach, describe, expect, it, vi } from "vitest";
import { startupReceipt } from "../src/shared-launcher.js";

describe("desktop shortcut startup", () => {
  afterEach(() => vi.useRealTimers());
  it("does not fall back after a confirmed start, even when the relay disconnects", () => {
    vi.useFakeTimers();
    const report = vi.fn();
    const finish = startupReceipt(report);
    finish(true);
    finish(false);
    vi.runAllTimers();
    expect(report.mock.calls).toEqual([[true]]);
  });
  it("signals fallback once after timeout and ignores late receipts", () => {
    vi.useFakeTimers();
    const report = vi.fn();
    const finish = startupReceipt(report);
    vi.advanceTimersByTime(20000);
    finish(true);
    finish(false);
    expect(report.mock.calls).toEqual([[false]]);
  });
  it("reports setup failure immediately", () => {
    vi.useFakeTimers();
    const report = vi.fn();
    startupReceipt(report)(false);
    expect(report.mock.calls).toEqual([[false]]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
