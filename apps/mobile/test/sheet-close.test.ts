import { afterEach, expect, it, vi } from 'vitest';
import { canDismissSheet, guardSheetClose, requestSheetClose } from '../src/lib/sheetClose';
import { readBackupReceipt, recordBackupReceipt, trainingCounts } from '../src/lib/backupSummary';
import type { TrainingBackup } from '../src/lib/trainingBackup';

afterEach(() => { vi.unstubAllGlobals(); });

it('keeps a dirty sheet open on user dismissal, including during a drag, and leaves other sheets alone', () => {
  const sheet = () => ({ open: true, hasAttribute: () => false, close: vi.fn() }) as unknown as HTMLDialogElement;
  const a = sheet(), b = sheet();
  expect(canDismissSheet(a)).toBe(true);
  const ask = vi.fn(() => false), release = guardSheetClose(a, ask);
  requestSheetClose(a);
  expect(ask).toHaveBeenCalledOnce();
  expect(a.close).not.toHaveBeenCalled();
  requestSheetClose(b);
  expect(b.close).toHaveBeenCalledOnce();
  const cleanup = guardSheetClose(a, () => false);
  release();
  expect(canDismissSheet(a)).toBe(false);
  cleanup();
  requestSheetClose(a);
  expect(a.close).toHaveBeenCalledOnce();
  a.hasAttribute = name => name === 'data-confirming';
  requestSheetClose(a);
  expect(a.close).toHaveBeenCalledOnce();
});

it('keeps only receipt metadata and ignores malformed history', () => {
  const items = new Map<string, string>();
  vi.stubGlobal('localStorage', { setItem: (k: string, v: string) => items.set(k, v), getItem: (k: string) => items.get(k) });
  const receipt = recordBackupReceipt('personal', 3, ['待办', '备忘录', 'private title']);
  expect([...items.values()].join()).not.toContain('private title');
  expect(readBackupReceipt('personal')).toEqual({ ...receipt, parts: ['待办', '备忘录'] });
  expect(readBackupReceipt('training')).toBeUndefined();
  items.forEach((_, key) => items.set(key, '{'));
  expect(readBackupReceipt('personal')).toBeUndefined();
});

it('distinguishes missing training items from duplicates', () => {
  const backup = { workouts: [{}, {}], measurements: [{}], profile: {} } as TrainingBackup;
  const counts = trainingCounts(backup, { workouts: 1, measurements: 0, templates: false, profile: true });
  expect(counts.map(({ added, skipped }) => [added, skipped])).toEqual([[1, 1], [0, 1], [0, 1], [1, 0]]);
});
