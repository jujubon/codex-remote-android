import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SetupScreen, backupErrorField } from "../src/components/SetupScreen";
import { normalizeBackupUrl, normalizeEmqxHost } from "../src/lib/configStore";

describe("setup controls", () => {
  const server = "https://example.test";
  const lan = "http://192.168.1.50:1234";

  it("offers scan and manual pairing without the sample approval flow", () => {
    const html = renderToStaticMarkup(createElement(SetupScreen, { onSaved: () => {} }));
    expect(html).toContain("扫码配对");
    expect(html).toContain("手动连接");
    expect(html).not.toMatch(/先体验|审批演示/);
  });

  it("keeps the paired setup focused on configuration, pairing and local data", () => {
    const html = renderToStaticMarkup(createElement(SetupScreen, {
      initialConfig: { serverUrl: server, pairingToken: "fixture" },
      onSaved: () => {}, onFullRefresh: async () => {},
    }));
    expect(html).toContain('aria-label="连接参数"');
    expect(html).toContain("扫码配对");
    expect(html).toContain("本机数据");
    expect(html).not.toMatch(/近期线路变化|线路记录|状态切换/);
    expect(html).toContain('type="password"');
  });

  it.each([
    [{}, "可选"],
    [{ localUrl: lan }, "已填写"],
    [{ backupUrl: "https://backup.test" }, "已填写"],
    [{ localUrl: lan, emqxHost: "fixture.emqxsl.com" }, "EMQX"],
  ] as const)("starts collapsed while keeping saved routes and the summary for %j", (routes, label) => {
    const html = renderToStaticMarkup(createElement(SetupScreen, {
      initialConfig: { serverUrl: server, pairingToken: "fixture", ...routes }, onSaved: () => {},
    }));
    expect(html).toMatch(/class="setup-lan-toggle"[^>]*aria-expanded="false"/);
    expect(html).toMatch(/class="setup-lan-panel disclosure-motion"[^>]*inert/);
    expect(html).toContain(`备用连接</span><small>${label}</small>`);
    for (const [key, value] of Object.entries(routes)) {
      if (key !== "emqxHost") expect(html).toContain(`value="${value}"`);
    }
  });

  it("only reveals the backup input responsible for the save error", () => {
    const invalid = new TypeError("Invalid URL");
    expect(backupErrorField(invalid, "https://[", "http://[")).toBeUndefined();
    expect(backupErrorField(invalid, server, "http://[")).toBe("local");
    expect(backupErrorField(new Error("请输入配对令牌"), server, lan)).toBeUndefined();
    expect(backupErrorField(new Error("使用自动切换时，请把固定 HTTPS 域名填在服务器地址。"), lan, lan)).toBeUndefined();
    expect(backupErrorField(new Error("保存失败"), server, lan)).toBeUndefined();
    expect(backupErrorField(new Error("请覆盖 rovedock-mobile 密码"), server, lan)).toBe("password");
    for (const [normalize, expected] of [[normalizeBackupUrl, "backup"], [normalizeEmqxHost, "emqx"]] as const) {
      let error;
      try { normalize("invalid"); } catch (reason) { error = reason; }
      expect(backupErrorField(error, server, lan)).toBe(expected);
    }
  });

  it("keeps credentials while exposing an explicit destructive refresh action", () => {
    const source = readFileSync(new URL("../src/components/SetupScreen.tsx", import.meta.url), "utf8");
    expect(source).toContain("清空缓存并全量刷新");
    expect(source).toContain("连接地址和配对令牌会保留");
    expect(source).toContain("删除所有版本的本地任务缓存");
  });

  it("uses a neutral example endpoint instead of a maintainer deployment", () => {
    const source = readFileSync(new URL("../src/components/SetupScreen.tsx", import.meta.url), "utf8");
    expect(source).toContain('placeholder="https://codex.example.com"');
    expect(source).not.toContain("qinmouren");
  });
});
