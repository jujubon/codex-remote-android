// The history request has its own lifetime, independent of the active turn
// and heartbeat. A late page must not advance a newer request's cursor.
export class HistoryRequests {
  private requests = new Map<string, { thread: string; timer: ReturnType<typeof setTimeout> }>();
  get size() { return this.requests.size; }
  get(id: string) { return this.requests.get(id)?.thread; }
  hasThread(thread: string) {
    for (const entry of this.requests.values()) if (entry.thread === thread) return true;
    return false;
  }
  start(id: string, thread: string, expired: () => void) {
    this.delete(id);
    const timer = setTimeout(() => { if (this.delete(id)) expired(); }, 30_000);
    this.requests.set(id, { thread, timer });
  }
  delete(id: string) {
    const entry = this.requests.get(id);
    if (!entry) return false;
    clearTimeout(entry.timer);
    return this.requests.delete(id);
  }
  clear() {
    for (const id of this.requests.keys()) this.delete(id);
  }
}
