import { describe, expect, it, vi } from 'vitest';
import { projectHistoryItem } from '../src/components/HistoryDetails';
import { itemToMessage } from '../src/hooks/remote-message-items';
import { knownTurnIds, reconcileThreadSnapshot } from '../src/hooks/remote-message-sync';
import { HistoryReader, historyReference, loadHistoryItem } from '../src/lib/historyDetail';
import { compactCache } from '../src/lib/remoteCache';
import type { ClientMessage } from '../src/types/protocol';

type Request = Extract<ClientMessage, { type: 'thread.item' }>;
const key = 'a'.repeat(64);
const roveDetail = { key, bytes: 123456 };
const partSize = 192 * 1024;
const threadId = 'current';
const prompt = { id: 'prompt', type: 'userMessage', content: '完整内容', roveDetail };
const preview = itemToMessage(prompt, threadId, 'turn', 0)!;

function fixture() {
  const sent: Request[] = [];
  const reader = new HistoryReader(request => { sent.push(request); return true; });
  const controller = new AbortController();
  const read = () => reader.read(threadId, key, controller.signal);
  return { reader, sent, controller, read };
}

describe('history detail transport', () => {
  it('pulls one piece at a time and preserves UTF-8 across byte boundaries', async () => {
    const { reader, sent, read } = fixture();
    const item = { type: 'commandExecution', aggregatedOutput: '中文🌲'.repeat(46000) };
    const bytes = Buffer.from(JSON.stringify(item));
    const result = read();
    for (let offset = 0; offset < bytes.length; offset += partSize) {
      expect(sent).toHaveLength(1);
      const request = sent.shift()!;
      expect(request).toMatchObject({ threadId, key, offset });
      reader.receive({ ...request, bytes: bytes.length, data: bytes.subarray(offset, offset + partSize).toString('base64') });
      await Promise.resolve();
    }
    expect(sent).toHaveLength(0);
    await expect(result).resolves.toEqual(item);
  });

  it('never resumes a partial read on a new socket, even if the previous reply just arrived', async () => {
    const { reader, sent, read } = fixture();
    const result = read();
    reader.receive({ ...sent[0]!, bytes: partSize + 5, data: Buffer.alloc(partSize).toString('base64') });
    reader.disconnect();
    await expect(result).rejects.toThrow();
    expect(sent).toHaveLength(1);
    const next = read();
    reader.receive({ ...sent[0]!, bytes: 2, data: 'e30=' });
    reader.receive({ ...sent[1]!, bytes: 7, data: 'eyJ4IjoxfQ==' });
    await expect(next).resolves.toEqual({ x: 1 });
  });

  it('cancels the previous view and ignores expired replies after detaching', async () => {
    const { reader, sent, controller } = fixture();
    const detach = reader.attach();
    const first = loadHistoryItem(threadId, key, controller.signal);
    controller.abort();
    await expect(first).rejects.toThrow();
    const second = loadHistoryItem(threadId, key, new AbortController().signal);
    detach();
    await expect(second).rejects.toThrow();
    expect(reader.receive({ ...sent[1]!, bytes: 2, data: 'e30=' })).toBe(true);
    await expect(loadHistoryItem(threadId, key, new AbortController().signal)).rejects.toThrow();
  });

  it.each([{ threadId: 'another' }, { key: 'b'.repeat(64) }, { offset: 1 }, { bytes: 3 }, { bytes: 32 * 1024 * 1024 + 1 }])(
    'rejects mismatched or invalid chunks %o', async fields => {
      const { reader, sent, read } = fixture();
      const result = read();
      reader.receive({ ...sent[0]!, bytes: 2, data: 'e30=', ...fields });
      await expect(result).rejects.toThrow();
      expect(sent).toHaveLength(1);
    },
  );

  it('handles expiry and timeouts without swallowing unrelated errors', async () => {
    vi.useFakeTimers();
    try {
      const { reader, sent, read } = fixture();
      const result = read();
      const error = { type: 'error', code: 'UNAVAILABLE', message: 'expired' } as const;
      expect(reader.receive({ ...error, requestId: 'other' })).toBe(false);
      expect(reader.receive({ ...error, requestId: sent[0]!.requestId })).toBe(true);
      await expect(result).rejects.toThrow();
      const timeout = expect(read()).rejects.toThrow();
      vi.advanceTimersByTime(20000);
      await timeout;
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
});

describe('history detail display and cache', () => {
  it('restores the complete prompt and local attachment links without expanding the preview in place', () => {
    const text = '原文'.repeat(35000);
    const projected = projectHistoryItem(preview, { id: prompt.id, type: prompt.type, input: [
      { type: 'text', text }, { type: 'localImage', path: 'D:/art/view.png' },
      { type: 'file', path: 'D:/docs/a.pdf' }, { type: 'image', url: 'https://example.invalid/image.png' },
    ] });
    expect(projected.content).toBe(text);
    expect(projected.attachments).toEqual([
      { type: 'image', path: 'D:/art/view.png', name: 'view.png' },
      { type: 'file', path: 'D:/docs/a.pdf', name: 'a.pdf' },
    ]);
    expect(projected.images).toHaveLength(0);
    expect(preview.content).toBe(prompt.content);
    expect(preview.attachments).toBeUndefined();
    expect(() => projectHistoryItem(preview, { ...prompt, turnId: 'another' })).toThrow();
  });

  it('displays embedded generated images only on demand and rejects external paths', () => {
    const item = { id: 'image', type: 'imageGeneration', roveDetail };
    const message = itemToMessage(item, threadId, 'turn', 1)!;
    expect(message.collapsible).toBe(true);
    expect(projectHistoryItem(message, { ...item, result: 'iVBORw0KGgo=' }).images[0]?.type).toBe('image/png');
    expect(() => projectHistoryItem(message, { ...item, result: 'file:///D:/art/view.png' })).toThrow();
  });

  it('refreshes partial turns after a restart even when both endpoints look complete', () => {
    const reply = { id: 'reply', type: 'agentMessage', text: '回答' };
    const full = itemToMessage({ ...prompt, roveDetail: undefined, content: '普通问题' }, threadId, 'full', 0)!;
    const partial = { ...full, id: 'prompt-tools', turnId: 'tools' };
    const cached = compactCache({
      schema: 4, savedAt: Date.now(), selectedThreadId: threadId, threads: [], syncCursor: 0,
      threadIndexVersion: 0, historyByThread: {}, messagesByThread: { [threadId]: [
        preview, itemToMessage(reply, threadId, 'turn', 1)!,
        partial, itemToMessage({ id: 'cmd', type: 'commandExecution', command: 'ls', roveDetail }, threadId, 'tools', 1)!,
        itemToMessage({ ...reply, id: 'a2' }, threadId, 'tools', 2)!,
        { ...full, id: 'u3' }, itemToMessage({ ...reply, id: 'a3' }, threadId, 'full', 1)!,
      ] },
    }).messagesByThread[threadId]!;
    expect(cached[0]!.detail).toEqual({ roveDetail });
    expect(knownTurnIds(cached)).toEqual(['full']);
    const next = { key: 'b'.repeat(64), bytes: 333 };
    const fresh = itemToMessage({ ...prompt, roveDetail: next, content: '新' }, threadId, 'turn', 0)!;
    const updated = reconcileThreadSnapshot(cached, [fresh]);
    expect(updated[0]!.content).toBe('新');
    expect(historyReference(updated[0]!.detail)).toEqual(next);
  });
});

describe('automatic history reads', () => {
  it('queues multiple answers, skips cancelled views and frees a slot for each next read', async () => {
    const { reader, read, sent } = fixture();
    const first = [read(), read(), read()];
    const cancel = new AbortController();
    const skipped = expect(reader.read('skip', key, cancel.signal)).rejects.toThrow();
    const next = ['fourth', 'fifth'].map(id => reader.read(id, key, new AbortController().signal));
    cancel.abort();
    await skipped;
    expect(sent).toHaveLength(3);
    for (const [i, result] of [...first, ...next].entries()) {
      reader.receive({ ...sent[i]!, bytes: 2, data: 'e30=' });
      await expect(result).resolves.toEqual({});
    }
    expect(sent.slice(3).map(item => item.threadId)).toEqual(['fourth', 'fifth']);
  });

  it('never sends queued reads to another socket', async () => {
    const { reader, read, sent } = fixture();
    const results = Promise.allSettled(Array.from({ length: 6 }, read));
    reader.disconnect();
    expect((await results).every(item => item.status === 'rejected')).toBe(true);
    expect(sent).toHaveLength(3);
  });
});
