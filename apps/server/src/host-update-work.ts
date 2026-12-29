import { FileTransferError } from "./file-transfer.js";

// The WebSocket gateway already tracks its own turns. HTTP work can be
// accepting a request (reading a body or selecting a model) before busy is set.
export function startsDeviceWork(method?: string, url = "") {
  if (method !== "POST") return false;
  const path = url.slice("/api/device/".length);
  if (path === "experiments" || path === "cockpit/recheck" || path === "compatibility") return true;
  return /^(?:copilot\/(?:send|connect|disconnect|model|rename|delete)|body-review|training\/(?:review|backup)|share\/(?:file|link)|mail\/[a-f0-9]{64}\/reply-draft|antigravity\/thread\/delete|thread\/rename)$/.test(path);
}

export class HostUpdateWork {
  private pending = 0;
  private installing = false;

  constructor(private readonly pause: () => boolean, private readonly resume: () => void) {}

  begin() {
    if (this.pending || this.installing || !this.pause()) return false;
    this.installing = true;
    return true;
  }

  end() {
    this.installing = false;
    this.resume();
  }

  guard<Args extends unknown[], T>(work: (...args: Args) => Promise<T>) {
    return async (...args: Args): Promise<T> => {
      if (this.installing) throw new FileTransferError("INVALID_ARGUMENT", "电脑正在更新服务，请稍后再试。", 409);
      this.pending++;
      try { return await work(...args); }
      finally { this.pending--; }
    };
  }
}
