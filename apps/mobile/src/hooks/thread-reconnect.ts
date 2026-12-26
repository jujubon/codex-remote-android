import { createRequestId, type ClientMessage } from '../types/protocol';

type Selection = string | null;
type SyncRequest = Extract<ClientMessage, { type: 'sync.resume' | 'threads.list' | 'threads.sync' }>;

// Correlate the initial replay and index reply. Only a completed index can
// reopen a cached selection. A manual navigation always beats a late reply.
export class ThreadReconnect {
  private resumeId?: string;
  private listId?: string;
  private selection: Selection = null;
  private removed = new Set<string>();

  begin(selected: Selection, version?: string, cursor?: number): SyncRequest {
    this.selection = selected;
    this.listId = undefined;
    this.resumeId = createRequestId('resume');
    return { type: 'sync.resume', requestId: this.resumeId, syncVersion: version, cursor,
      threadIds: selected ? [selected] : [] };
  }

  replayed(id: string | undefined, knownVersion?: number): SyncRequest | undefined {
    if (!this.resumeId || (id && this.resumeId !== id)) return;
    return this.list(this.selection, knownVersion);
  }

  list(selected: Selection, knownVersion?: number, legacy = false): SyncRequest {
    this.resumeId = undefined;
    this.selection = selected;
    this.listId = createRequestId(legacy ? 'threads' : 'threads-sync');
    return legacy ? { type: 'threads.list', requestId: this.listId }
      : { type: 'threads.sync', requestId: this.listId, knownVersion };
  }

  afterReset(selected: Selection) {
    return this.list(this.resumeId ? this.selection : selected);
  }

  recoverGap(id?: string) {
    // Replay may contain multiple stale deltas. Its index request is still due.
    if (this.resumeId || (this.listId && this.listId !== id)) return;
    return this.list(this.listId ? this.selection : null);
  }

  finish(id: string | undefined, selected: Selection): Selection {
    if (!this.listId || this.listId !== id) return null;
    this.listId = undefined;
    return this.selection === selected ? selected : null;
  }

  cancelOpen() { this.selection = null; }

  remove(id: string) {
    this.removed.add(id);
    if (this.selection === id) this.selection = null;
  }

  observe(rows: readonly { id: string }[]) {
    for (const row of rows) this.removed.delete(row.id);
  }

  wasRemoved(id: string) { return this.removed.has(id); }

  reset() {
    this.listId = this.resumeId = undefined;
    this.selection = null;
    this.removed.clear();
  }
}

// A live delta can already have delivered the same change as a sync reply.
export function deltaAction(known: number | undefined, base: number, version: number) {
  if (known === undefined) return 'ignore';
  if (base === known) return 'apply';
  return version <= known ? 'duplicate' : 'resync';
}
