import { afterEach, expect, it, vi } from 'vitest';
import { copilotDraftKey, copilotSubmission, mergeLatestPage, prependPage } from '../src/lib/copilotChat';
import { composerDraftKey } from '../src/lib/composerDraft';

afterEach(() => vi.unstubAllGlobals());

it('isolates new Copilot drafts by project and account but keeps existing and unassigned keys', () => {
  const a = copilotDraftKey('host', 'alice', 'new', 'A');
  expect(a).not.toBe(copilotDraftKey('host', 'alice', 'new', 'B'));
  expect(a).not.toBe(copilotDraftKey('host', 'bob', 'new', 'A'));
  expect(a).not.toBe(copilotDraftKey('other', 'alice', 'new', 'A'));
  expect(copilotDraftKey('host', 'alice', 'new', '')).toBe(composerDraftKey('host', 'copilot:alice:new'));
  expect(copilotDraftKey('host', 'alice', '123', 'B')).toBe(composerDraftKey('host', 'copilot:alice:123'));
});

it('recovers an unconfirmed request after remount without storing message or attachment content', async () => {
  const entries = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => entries.get(key),
    setItem: (key: string, value: string) => entries.set(key, value),
    removeItem: (key: string) => entries.delete(key),
  });
  const key = copilotDraftKey('host', 'alice', 'new', 'A');
  const file = { name: 'notes.txt', data: 'aGVsbG8=' };
  const initial = await copilotSubmission(key, 'a private message', [file]);
  expect(initial.retry).toBe(false);
  const stored = [...entries.values()][0]!;
  for (const value of [file.name, file.data, 'a private message']) expect(stored).not.toContain(value);
  vi.resetModules();
  const { copilotSubmission: submit } = await import('../src/lib/copilotChat');
  const retry = await submit(key, 'a private message', [{ ...file }]);
  expect(retry).toMatchObject({ id: initial.id, retry: true });
  const changed = await submit(key, 'a private message', [{ ...file, data: 'eWVz' }]);
  expect(changed.id).not.toBe(initial.id);
  retry.acknowledge();
  expect(entries.size).toBe(1);
  changed.acknowledge();
  expect(entries.size).toBe(0);
});

it('preserves older turns across a live refresh without appending a stale page after a gap', () => {
  const page = (beforeTurnId: string | null, ...ids: string[]) => ({ id: 'chat', beforeTurnId, turns: ids.map(id => ({ id })) });
  const recent = page('c', 'c', 'd');
  const older = page(null, 'a', 'b');
  const full = prependPage(recent, 'c', older);
  expect(full).toEqual(page(null, 'a', 'b', 'c', 'd'));
  expect(prependPage(full, 'c', older)).toBe(full);
  expect(prependPage(recent, 'c', { ...older, id: 'other' })).toBe(recent);
  expect(mergeLatestPage(full, page('d', 'd', 'e'))).toEqual(page(null, 'a', 'b', 'c', 'd', 'e'));
  expect(mergeLatestPage(full, page('x', 'x', 'y'))).toEqual(page('x', 'x', 'y'));
});
