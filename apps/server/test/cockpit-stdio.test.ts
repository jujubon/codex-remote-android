import { describe, expect, it } from "vitest";
import { desktopFlags } from "../src/cockpit-stdio.js";

describe("Cockpit desktop CLI dispatch", () => {
  it("retains desktop overrides before and after app-server, including quoted values", () => {
    const prefix = ["-c", "features.prefer_mxc=true"];
    const flags = ["--analytics-default-enabled", "-c", 'value="A B"'];
    expect(desktopFlags([...prefix, "app-server", ...flags])).toEqual({ prefix, flags });
  });
  it.each([["--stdio"], ["--listen", "stdio://"], ["--listen=stdio://"]])("replaces only stdio (%s)", (...args) => {
    expect(desktopFlags(["app-server", ...args])).toEqual({ prefix: [], flags: [] });
  });
  it.each([
    ["-c", "features.prefer_mxc=true", "app-server", "--startup-oauth", "--startup-client-info", "{}"],
    ["app-server", "--listen", "off"], ["app-server", "--listen=ws://127.0.0.1:10000"],
    ["app-server", "--ws-auth", "capability-token"], ["app-server", "proxy"],
    ["app-server", "--help"], ["exec", "app-server"], ["mcp-server"], ["--version"],
  ])("passes through other CLI operations without a transport change (%s)", (...args) => {
    expect(desktopFlags(args)).toBeUndefined();
  });
});
