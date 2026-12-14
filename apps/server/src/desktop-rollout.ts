import { watch, watchFile, unwatchFile, type FSWatcher } from "node:fs";
import { posix, win32 } from "node:path";

const uuid = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
const filename = new RegExp("^rollout-\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-(" + uuid + ")(?:_" + uuid + ")?\\.jsonl$", "i");

// App Server can return a namespaced drive path even when CODEX_HOME is a
// normal drive path. Never interpret a device path or a UNC share as local.
function drivePath(value: string) {
  return value.replace(/^\\\\\?\\(?=[A-Za-z]:\\)/, "");
}

export function rolloutPath(home: string, id: string, raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw || raw.includes("\0") || home.startsWith("//") || raw.startsWith("//")) return;
  let file = raw;
  const path = posix.isAbsolute(home) ? posix : win32;
  if (path === win32) {
    home = drivePath(home);
    file = drivePath(file);
    if (![home, file].every(value => /^[a-z]:[\\/]/i.test(value))) return;
  }
  if (!path.isAbsolute(file) || file.split(/[\\/]/).includes("..")) return;
  const parts = path.relative(path.join(home, "sessions"), file).split(path.sep);
  if (parts.length !== 4 || !/^\d{4}\/\d{2}\/\d{2}$/.test(parts.slice(0, 3).join("/"))) return;
  const match = filename.exec(parts[3]);
  if (match && match[1].toLowerCase() === id.toLowerCase()) return file;
}

// A change is just a wake-up signal. Never parse the rollout or relay its path.
export function watchRollout(file: string, changed: () => void) {
  let watcher: FSWatcher | undefined;
  let polling = false;
  let closed = false;
  const fallback = () => {
    if (closed || polling) return;
    polling = true;
    watcher?.close();
    watcher = undefined;
    try { watchFile(file, { persistent: false, interval: 450 }, changed); }
    catch { polling = false; } // The regular sync heartbeat is independent.
  };
  try {
    watcher = watch(file, { persistent: false }, event => {
      if (closed || polling) return;
      if (event === "rename") fallback();
      changed();
    });
    watcher.on("error", fallback);
  } catch { fallback(); }
  return () => {
    closed = true;
    watcher?.close();
    if (polling) unwatchFile(file, changed);
  };
}
