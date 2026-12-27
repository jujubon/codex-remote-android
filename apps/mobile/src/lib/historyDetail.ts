import { createRequestId, type ClientMessage, type ServerMessage } from '../types/protocol';

type ReadPart = Extract<ClientMessage, { type: 'thread.item' }>;
type Part = Extract<ServerMessage, { type: 'thread.item' }>;
const maxBytes = 32 * 1024 * 1024;
const partBytes = 192 * 1024;
const unavailable = () => new Error('详情读取中断，请重试。');

export function historyReference(item: unknown) {
  if (!item || typeof item !== 'object' || !('roveDetail' in item)) return;
  const ref = item.roveDetail;
  if (!ref || typeof ref !== 'object' || !('key' in ref) || !('bytes' in ref) ||
      typeof ref.key !== 'string' || !/^[a-f0-9]{64}$/.test(ref.key) ||
      typeof ref.bytes !== 'number' || !Number.isSafeInteger(ref.bytes) || ref.bytes < 1 || ref.bytes > maxBytes) return;
  return { key: ref.key, bytes: ref.bytes };
}

let active: HistoryReader | undefined;
export class HistoryReader {
  private readonly waiting = new Map<string, (part?: Part) => void>();
  private generation = 0;
  constructor(private readonly send: (message: ReadPart) => boolean) {}

  attach() {
    active = this;
    return () => { if (active === this) active = undefined; this.disconnect(); };
  }

  disconnect() {
    this.generation++;
    for (const finish of this.waiting.values()) finish();
  }

  receive(message: ServerMessage): boolean {
    if (message.type === 'thread.item') {
      this.waiting.get(message.requestId)?.(message);
      return true;
    }
    if (message.type === 'error' && message.requestId?.startsWith('historyPart_')) {
      this.waiting.get(message.requestId)?.();
      return true;
    }
    return false;
  }

  private part(threadId: string, key: string, offset: number, signal: AbortSignal) {
    return new Promise<Part>((resolve, reject) => {
      const requestId = createRequestId('historyPart');
      const abort = () => finish();
      const timer = setTimeout(abort, 20_000);
      const finish = (response?: Part) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        this.waiting.delete(requestId);
        if (!response || response.threadId !== threadId || response.key !== key || response.offset !== offset) reject(unavailable());
        else resolve(response);
      };
      this.waiting.set(requestId, finish);
      signal.addEventListener('abort', abort, { once: true });
      try {
        if (signal.aborted || !this.send({ type: 'thread.item', requestId, threadId, key, offset })) finish();
      } catch { finish(); }
    });
  }

  // Pull one part at a time. A cancelled view cannot start another request or
  // resume against a different socket after a reconnect.
  async read(threadId: string, key: string, signal: AbortSignal): Promise<Record<string, unknown>> {
    if (!threadId || !/^[a-f0-9]{64}$/.test(key) || this.waiting.size >= 3) throw unavailable();
    const generation = this.generation;
    let body: Uint8Array | undefined;
    let offset = 0;
    do {
      const part = await this.part(threadId, key, offset, signal);
      if (generation !== this.generation || signal.aborted || !Number.isSafeInteger(part.bytes) ||
          part.bytes < 1 || part.bytes > maxBytes || (body && body.length !== part.bytes) ||
          typeof part.data !== 'string' || part.data.length > partBytes * 4 / 3) throw unavailable();
      const binary = atob(part.data);
      if (binary.length !== Math.min(partBytes, part.bytes - offset)) throw unavailable();
      body ??= new Uint8Array(part.bytes);
      for (let i = 0; i < binary.length; i++) body[offset++] = binary.charCodeAt(i);
    } while (offset < body.length);
    const item = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw unavailable();
    return item;
  }
}

export async function loadHistoryItem(threadId: string, key: string, signal: AbortSignal) {
  if (!active) throw unavailable();
  return active.read(threadId, key, signal);
}
