import { afterEach, expect, it, vi } from 'vitest';
import { RemoteReceipts } from '../src/lib/remoteReceipts';

afterEach(() => vi.useRealTimers());

it('settles once and ignores late acknowledgements after a timeout or disconnect', async () => {
  vi.useFakeTimers();
  const receipts = new RemoteReceipts();
  const timedOut = vi.fn();
  const first = receipts.wait('first', 30_000, timedOut);
  expect(receipts.wait('first', 30_000)).toBe(first);
  expect(receipts.settle('first', true)).toBe(true);
  expect(receipts.settle('first', false)).toBe(false);
  await expect(first).resolves.toBe(true);

  const interrupted = receipts.wait('interrupted', 30_000, timedOut);
  receipts.disconnect();
  await expect(interrupted).resolves.toBe(false);
  expect(receipts.settle('interrupted', true)).toBe(false);

  const expired = receipts.wait('expired', 30_000, timedOut);
  vi.advanceTimersByTime(30_000);
  await expect(expired).resolves.toBe(false);
  expect(timedOut).toHaveBeenCalledOnce();
  expect(receipts.settle('expired', true)).toBe(false);
});
