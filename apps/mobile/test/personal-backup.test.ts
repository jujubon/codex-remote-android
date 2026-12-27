import { expect, it, vi } from 'vitest';
import { parsePersonalPart, personalParts, previewPersonal, restorePersonal, previewSet, restoreSet } from '../src/lib/personalBackup';
import { decryptTrainingBackup } from '../src/lib/trainingBackup';
import { importPersonalTodos, loadPersonalTodos } from '../src/lib/personalTodos';
import { privateJournal } from '../src/lib/privateNotes';

const store = vi.hoisted(() => ({ value: '[]' }));
vi.mock('@capacitor/preferences', () => ({ Preferences: {
  get: async () => ({ value: store.value }),
  set: async ({ value }: { value: string }) => { store.value = value; },
} }));
vi.mock('../src/lib/privateNotes', () => ({ privateJournal: { list: vi.fn(), save: vi.fn(), photo: vi.fn() } }));
const note = { kind: 'note' as const, id: '64fd19bc-8200-4d8b-8daa-3704cd5201a1', title: 'local-only',
  date: '2026-11-10', editedAt: 1, pinned: false, text: '记录', photos: [] };
const todo = { id: -1000000000, title: 'work', done: false, dailyTimes: ['09:30'] };
const key = 'test-example';

it('preserves new reminder rules and checklist but never imports note or conversation links', async () => {
  const saved = { ...todo, repeat: { kind: 'weekly', weekdays: [2, 6] },
    subtaskDay: '2026-12-25', subtasks: [{ title: '资料', done: true }] };
  store.value = JSON.stringify([{ ...saved, noteId: note.id, source: { scope: 'private' } }]);
  const encrypted = (await personalParts({ todos: true, training: false, note: false, body: false }, key).next()).value!;
  store.value = '[]';
  const preview = await previewPersonal(new File([encrypted], 'backup.json'), key);
  expect(preview.todos).toEqual([saved]);
  const parse = (extra: object) => parsePersonalPart({ createdAt: 1, entries: [], todos: [{ ...todo, ...extra }] });
  expect(parse({ noteId: note.id }).todos).toEqual([todo]);
  expect(() => parse({ repeat: { kind: 'weekly', weekdays: [] } })).toThrow();
  expect(() => parse({ repeat: { kind: 'monthly', monthDay: 0 } })).toThrow();
  expect(() => parse({ subtasks: [{ title: '', done: false }] })).toThrow();
  expect(() => parse({ subtaskDay: '2026-02-29' })).toThrow();
});

it('previews personal backups without writes and restores missing records without replacing local edits', async () => {
  vi.mocked(privateJournal.list).mockResolvedValueOnce({ notes: [note] }).mockResolvedValue({ notes: [] });
  store.value = JSON.stringify([todo]);
  const parts = personalParts({ todos: true, training: false, note: true, body: false }, key);
  const encrypted = (await parts.next()).value!;
  expect(encrypted).not.toContain(note.title);
  expect(privateJournal.photo).not.toHaveBeenCalled();
  expect((await parts.next()).done).toBe(true);
  const file = new File([encrypted], 'backup.json');
  await expect(previewPersonal(file, 'wrong password')).rejects.toThrow();
  await expect(decryptTrainingBackup(encrypted, key)).rejects.toThrow();
  const broken = JSON.parse(encrypted);
  broken.data = (broken.data.startsWith('A') ? 'B' : 'A') + broken.data.slice(1);
  await expect(previewPersonal(new File([JSON.stringify(broken)], 'broken.json'), key)).rejects.toThrow();
  store.value = '[]';
  const preview = await previewPersonal(file, key);
  expect(preview.todos).toEqual([todo]);
  expect(preview.counts).toEqual(expect.arrayContaining([
    { label: '待办', added: 1, skipped: 0 }, { label: '备忘录', added: 1, skipped: 0 },
  ]));
  expect(privateJournal.save).not.toHaveBeenCalled();
  expect(await loadPersonalTodos()).toEqual([]);
  await importPersonalTodos([{ ...todo, title: 'newer' }]);
  await restorePersonal(preview);
  expect(privateJournal.save).toHaveBeenCalledWith({ note, images: [], insertOnly: true });
  expect(await loadPersonalTodos()).toEqual([{ ...todo, title: 'newer' }]);
  vi.mocked(privateJournal.list).mockResolvedValueOnce({ notes: [note] });
  const duplicate = await previewPersonal(file, key);
  expect(duplicate).toMatchObject({ entries: [], todos: [] });
  expect(duplicate.counts.every(item => item.added === 0)).toBe(true);
  expect(duplicate.counts.reduce((n, item) => n + item.skipped, 0)).toBe(2);
}, 15000);

it('rejects duplicates, invalid time slots, invalid photo references and unrelated reminder IDs', () => {
  const entry = { note, images: [] };
  const part = { createdAt: 1, entries: [entry] };
  expect(() => parsePersonalPart({ ...part, todos: [{ ...todo, remindAt: Number.MAX_SAFE_INTEGER }] })).toThrow();
  expect(() => parsePersonalPart({ ...part, entries: [{ ...entry, note: { ...note, date: '2023-02-29' } }] })).toThrow();
  expect(() => parsePersonalPart({ ...part, entries: [entry, entry] })).toThrow();
  expect(() => parsePersonalPart({ ...part, todos: [todo, todo] })).toThrow();
  expect(() => parsePersonalPart({ ...part, todos: [{ ...todo, dailyTimes: ['29:32'] }] })).toThrow();
  expect(() => parsePersonalPart({ ...part, todos: [{ ...todo, id: 12345 }] })).toThrow();
  expect(() => parsePersonalPart({ ...part, entries: [{ note, images: [{ id: '../test' }] }] })).toThrow();
});

it('splits large photo groups into independently encrypted documents without splitting a note', async () => {
  const photos = ['front','side','back'].map((angle, i) => ({ id: note.id.slice(0, -1) + i, angle })) as
    { id: string; angle: 'front' | 'side' | 'back' }[];
  const notes = [1,2].map(i => ({ ...note, id: note.id.slice(0, -1) + i, photos }));
  vi.mocked(privateJournal.list).mockResolvedValueOnce({ notes });
  vi.mocked(privateJournal.photo).mockResolvedValue({ data: '/9j/' + 'AAAA'.repeat(249999) });
  const parts = personalParts({ todos: false, training: false, note: true, body: false }, key);
  const files: File[] = [];
  for (let i = 0; i < 2; i++) {
    const part = (await parts.next()).value!;
    files.push(new File([part], String(i) + '.json'));
    expect(part.length).toBeGreaterThan(3_900_000);
    expect(part.length).toBeLessThan(8_000_000);
  }
  expect((await parts.next()).done).toBe(true);
  vi.mocked(privateJournal.list).mockResolvedValue({ notes: [] });
  vi.mocked(privateJournal.save).mockClear();
  const incomplete = await previewSet(files.slice(1), key);
  expect(incomplete.verification).toMatchObject({ partial: true });
  await expect(restoreSet(incomplete, key, false)).rejects.toThrow('确认');
  const selected = await previewSet([...files].reverse(), key);
  expect(selected.verified.map(v => v.volume?.index)).toEqual([1, 2]);
  expect(selected.verification.partial).toBe(false);
  expect(selected.counts.find(c => c.label === '照片')?.added).toBe(6);
  const replacement = new File(['{}'], 'other.json');
  const changed = { ...selected, verified: selected.verified.map((v,i) => i ? { ...v, file: replacement } : v) };
  await expect(restoreSet(changed, key, false)).rejects.toThrow('已更改');
  expect(privateJournal.save).not.toHaveBeenCalled();
  await restoreSet(selected, key, false);
  expect(privateJournal.save).toHaveBeenCalledTimes(2);
}, 30000);

it('previews changes in local metadata, trash and unsaved drafts without overwriting them', async () => {
  vi.mocked(privateJournal.list).mockResolvedValueOnce({ notes: [note] });
  const encrypted = await personalParts({ note: true, training: false, body: false, todos: false }, key).next();
  const file = new File([encrypted.value!], 'note.json');
  for (const local of [{ notes: [{ ...note, pinned: true }] }, { notes: [{ ...note, removedAt: 123 }] },
    { notes: [], draftIds: [note.id] }]) {
    vi.mocked(privateJournal.list).mockResolvedValueOnce(local);
    expect(await previewPersonal(file, key)).toMatchObject({ entries: [], conflicts: 1 });
  }
});
