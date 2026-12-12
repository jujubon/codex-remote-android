import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { win32 } from "node:path";
import { promisify } from "node:util";

// Only follow updates within the same signed Store family. Preserve custom CLI paths.
export function storeInstallation(binary: string) {
  const match = /^[A-Z]:\\(?:[^\\]+\\)*OpenAI\.Codex_(\d+\.\d+\.\d+\.\d+)_(?:x64|arm64|x86)__2p2nqsd0c76g0\\app\\resources\\codex\.exe$/i.exec(binary);
  return match ? { binary, version: match[1] } : undefined;
}

export async function resolveStoreCodex(binary: string) {
  if (process.platform !== "win32" || !process.env.SystemRoot) return;
  // During an AppX upgrade there may briefly be no registered Desktop package at host startup.
  if (!storeInstallation(binary) && process.env.CMR_STORE_LOOKUP !== "1") return;
  const shell = win32.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const query = "Get-AppxPackage OpenAI.Codex | Where-Object { $_.PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0' -and $_.Status -eq 'Ok' } | Sort-Object Version -Descending | Select-Object -First 1 -ExpandProperty InstallLocation";
  try {
    const { stdout } = await promisify(execFile)(shell, ["-NoProfile", "-NonInteractive", "-Command", query],
      { windowsHide: true, timeout: 5000, maxBuffer: 4096 });
    const installation = storeInstallation(win32.join(stdout.trim(), "app", "resources", "codex.exe"));
    if (installation && existsSync(installation.binary)) return installation;
  } catch { /* The original binary may still work while AppX registration is busy. */ }
}
