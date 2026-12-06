export class RemoteReceipts {
  private readonly pending = new Map<string, { promise: Promise<boolean>; finish: (accepted: boolean) => void }>();

  wait(requestId: string, timeoutMs: number, onTimeout?: () => void): Promise<boolean> {
    const existing = this.pending.get(requestId);
    if (existing) return existing.promise;

    let resolve!: (accepted: boolean) => void;
    const promise = new Promise<boolean>(done => { resolve = done; });
    const timer = setTimeout(() => {
      if (this.settle(requestId, false)) onTimeout?.();
    }, timeoutMs);
    this.pending.set(requestId, {
      promise,
      finish: accepted => {
        clearTimeout(timer);
        resolve(accepted);
      },
    });
    return promise;
  }

  settle(requestId: string | undefined, accepted: boolean): boolean {
    if (!requestId) return false;
    const receipt = this.pending.get(requestId);
    if (!receipt) return false;
    this.pending.delete(requestId);
    receipt.finish(accepted);
    return true;
  }

  disconnect(): void {
    for (const requestId of this.pending.keys()) this.settle(requestId, false);
  }
}
