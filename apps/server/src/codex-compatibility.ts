import { execFile } from "node:child_process";
import type { CodexCompatibility } from "@codex-mobile/protocol";
import { supportsDesktopStreamVersion, type DesktopIpcBridge } from "./desktop-ipc-bridge.js";

export function readCodexCliVersion(binary: string): Promise<string | undefined> {
  return new Promise(resolve => {
    execFile(binary, ["--version"], { windowsHide: true, timeout: 3000, maxBuffer: 4096 }, (error, stdout) => {
      resolve(error ? undefined : stdout.match(/^\s*codex(?:-cli)?\s+(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)/)?.[1]);
    });
  });
}

export function codexCompatibility(appReady: boolean, ipc?: DesktopIpcBridge, desktopVersion?: string, cliVersion?: string): CodexCompatibility {
  const version = ipc?.streamVersion;
  const desktopIpc = !ipc?.supported ? "disabled"
    : version !== undefined && !supportsDesktopStreamVersion(version) ? "incompatible"
    : ipc.ready ? "ready" : "offline";
  return { appServer: appReady ? "ready" : "offline", desktopIpc, desktopVersion, cliVersion, streamVersion: version,
    ...(desktopIpc === "offline" && ipc?.issue ? { desktopIpcIssue: ipc.issue } : {}) };
}
