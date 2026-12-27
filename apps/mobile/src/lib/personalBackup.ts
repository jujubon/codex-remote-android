import { checkVolumes, fileDigest, parseVolume, type Volume } from './backupVolumes';
import { decryptBackup, encryptBackup, maxBackupBytes } from './backupFile';
import { parseBackup, type TrainingBackup } from './trainingBackup';
import { readTrainingBackup, restoreTrainingBackup } from './trainingStore';
import { importPersonalTodos, loadPersonalTodos, maxTodoSteps, orderedDailyTimes, type PersonalTodo } from './personalTodos';
import { validRepeat } from './todoCalendar';
import { privateJournal, type Note } from './privateNotes';
import { validNoteCover, validNotePaper } from './noteStationery';
import { trainingCounts } from './backupSummary';

const format = 'rovedock-personal';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const date = (day: string) => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day)
  && new Date(day + 'T00:00:00Z').toJSON()?.slice(0, 10) === day;
const timestamp = (ms: number) => Number.isSafeInteger(ms) && ms >= 0 && ms < 253402300800000;
export type Categories = { todos: boolean; training: boolean; note: boolean; body: boolean };
type Entry = { note: Note; images: { id: string; data: string }[] };
type Part = { volume?: Volume; createdAt: number; training?: TrainingBackup; todos?: PersonalTodo[]; entries: Entry[] };
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('备份内容不完整或格式不受支持。');
}

export function parsePersonalPart(input: unknown): Part {
  const part = input as Part;
  check(part && timestamp(part.createdAt) && Array.isArray(part.entries) && part.entries.length <= 500);
  if (part.volume !== undefined) parseVolume(part.volume);
  if (part.training !== undefined) part.training = parseBackup(part.training);
  if (part.todos !== undefined) {
    check(Array.isArray(part.todos) && part.todos.length <= 10000);
    for (const todo of part.todos) {
      // Source links are specific to a pairing. Never restore a link supplied by a file.
      if (todo && typeof todo === 'object') { delete todo.source; delete todo.noteId; }
      check(todo && Number.isInteger(todo.id) && todo.id <= -1_000_000_000 && todo.id > -2_000_000_000
        && typeof todo.title === 'string' && todo.title.length <= 1000 && typeof todo.done === 'boolean'
        && (todo.remindAt === undefined || timestamp(todo.remindAt) && todo.remindAt > 0));
      if (todo.dailyTimes !== undefined) {
        check(Array.isArray(todo.dailyTimes) && todo.dailyTimes.length <= 6 &&
          todo.dailyTimes.every(t => typeof t === 'string') && orderedDailyTimes(todo.dailyTimes).length === todo.dailyTimes.length);
      }
      if (todo.repeat !== undefined) check(todo.dailyTimes?.length && !todo.remindAt && validRepeat(todo.repeat));
      if (todo.subtasks !== undefined) check(Array.isArray(todo.subtasks) && todo.subtasks.length <= maxTodoSteps
        && todo.subtasks.every(step => step && typeof step.title === 'string' && !!step.title.trim() && step.title.length <= 160 && typeof step.done === 'boolean'));
      if (todo.subtaskDay !== undefined) check(date(todo.subtaskDay));
      const completion = todo.dailyCompletion;
      if (completion !== undefined) check(completion && date(completion.day) && Array.isArray(completion.times)
        && completion.times.every(t => todo.dailyTimes?.includes(t)));
    }
    check(new Set(part.todos.map(t => t.id)).size === part.todos.length);
  }
  const ids = new Set<string>();
  for (const entry of part.entries) {
    const note = entry?.note;
    check(note && typeof note.id === 'string' && uuid.test(note.id) && !ids.has(note.id)
      && (note.kind === 'note' || note.kind === 'body') && typeof note.title === 'string' && note.title.length <= 120
      && typeof note.text === 'string' && note.text.length <= 8000 && typeof note.pinned === 'boolean'
      && (note.folder === undefined || typeof note.folder === 'string' && note.folder.length <= 36)
      && (note.tags === undefined || Array.isArray(note.tags) && note.tags.length <= 12
        && note.tags.every(t => typeof t === 'string' && t.length <= 24))
      && typeof note.date === 'string' && date(note.date) && timestamp(note.editedAt)
      && Array.isArray(note.photos) && note.photos.length <= 3 && Array.isArray(entry.images)
      && entry.images.length === note.photos.length && new Set(note.photos.map(p => p.id)).size === note.photos.length);
    // Unknown decorations should never prevent recovery of the actual writing.
    if (note.kind !== 'note' || !validNoteCover(note.cover)) delete note.cover;
    if (note.kind !== 'note' || !validNotePaper(note.paper)) delete note.paper;
    check(!('removedAt' in note));
    ids.add(note.id);
    note.photos.forEach((photo, index) => {
      const img = entry.images[index];
      check(typeof photo.id === 'string' && uuid.test(photo.id) && ['front', 'side', 'back'].includes(photo.angle)
        && img?.id === photo.id && typeof img.data === 'string' && img.data.length <= 1_000_000
        && img.data.startsWith('/9j') && atob(img.data).length >= 4);
    });
  }
  return part;
}

// Each independently authenticated document fits the Android document picker bridge.
// Keep only one group of images in memory and never write plaintext to a temp file.
export async function* personalParts(selection: Categories, password: string) {
  const createdAt = Date.now();
  let part: Part = { createdAt, entries: [] };
  if (selection.training) part.training = await readTrainingBackup();
  if (selection.todos) part.todos = (await loadPersonalTodos()).map(({ source: _source, noteId: _noteId, ...item }) => item);
  const batch = crypto.randomUUID();
  const previous: string[] = [];
  const encode = async (item: Part, last = false) => {
    const volume: Volume = { batch, index: previous.length + 1, ...(last ? { previous: [...previous] } : {}) };
    const data = await encryptBackup(parsePersonalPart({ ...item, volume }), password, format);
    if (!last) previous.push(await fileDigest(data));
    return data;
  };
  const bytes = (item: unknown) => new TextEncoder().encode(JSON.stringify(item)).length;
  const chunkLimit = maxBackupBytes * .73;
  let used = bytes(part);
  if (used > chunkLimit && part.todos?.length) {
    const todos = part.todos;
    delete part.todos;
    if (part.training) yield await encode(part);
    part = { createdAt, entries: [], todos: [] };
    used = bytes(part);
    for (const todo of todos) {
      const size = bytes(todo) + 1;
      if (used + size > chunkLimit) {
        yield await encode(part);
        part = { createdAt, entries: [], todos: [] };
        used = bytes(part);
      }
      part.todos!.push(todo);
      used += size;
    }
  }
  if (selection.note || selection.body) {
    for (const note of (await privateJournal.list()).notes) {
      if (!selection[note.kind]) continue;
      const entry: Entry = { note, images: [] };
      for (const photo of note.photos) {
        const { data } = await privateJournal.photo({ noteId: note.id, photoId: photo.id });
        entry.images.push({ id: photo.id, data });
      }
      const size = bytes(entry) + 1;
      if (used + size > chunkLimit) {
        yield await encode(part);
        part = { createdAt, entries: [] };
        used = bytes(part);
      }
      used += size;
      part.entries.push(entry);
    }
  }
  if (part.entries.length || part.todos || part.training) yield await encode(part, true);
  else throw new Error('所选分类暂无可导出的记录。');
}

export async function previewPersonal(file: File, password: string) {
  if (!file.size || file.size > maxBackupBytes) throw new Error('请选择单个不超过 8 MB 的加密备份。');
  const raw = await file.text();
  const part = parsePersonalPart(await decryptBackup(raw, password, format));
  const local = part.entries.length ? await privateJournal.list({ includeTrash: true }) : undefined;
  const existing = new Map(local?.notes.map(n => [n.id, n]));
  const reserved = new Set(local?.draftIds);
  const todoIds = new Map(part.todos ? (await loadPersonalTodos()).map(t => [t.id,t]) : []);
  const entries = part.entries.filter(entry => !existing.has(entry.note.id) && !reserved.has(entry.note.id));
  check(entries.length + existing.size <= 500);
  const todos = part.todos?.filter(t => !todoIds.has(t.id)) ?? [];
  const training = part.training && await restoreTrainingBackup(part.training, false);
  const count = (items: Entry[], kind: Note['kind']) => items.filter(entry => entry.note.kind === kind).length;
  const photos = (items: Entry[]) => items.reduce((sum, entry) => sum + entry.images.length, 0);
  const counts = [
    { label: '待办', added: todos.length, skipped: (part.todos?.length ?? 0) - todos.length },
    { label: '备忘录', added: count(entries, 'note'), skipped: count(part.entries, 'note') - count(entries, 'note') },
    { label: '身材记录', added: count(entries, 'body'), skipped: count(part.entries, 'body') - count(entries, 'body') },
    { label: '照片', added: photos(entries), skipped: photos(part.entries) - photos(entries) },
    ...(part.training && training ? trainingCounts(part.training, training) : []),
  ];
  const differences: string[] = [];
  let conflicts = 0;
  function describe(label: string, exists: boolean, different: boolean) {
    if (different) conflicts++;
    if (differences.length < 20) differences.push((!exists ? '新增' : different ? '内容不同，保留本机' : '跳过已有') + ' · ' + label);
  }
  for (const { note } of part.entries) {
    const old = existing.get(note.id);
    const content = (n: Note) => JSON.stringify([n.kind, n.editedAt, n.title, n.date, n.text, n.folder, n.tags,
      n.cover, n.paper, n.pinned, n.photos.map(p => [p.id, p.angle])]);
    const draft = reserved.has(note.id);
    describe((note.kind === 'body' ? '身材记录 ' : '备忘 ') + (note.title || note.date) + (draft ? '（有草稿）' : ''),
      !!old || draft, draft || !!old && ('removedAt' in old || content(old) !== content(note)));
  }
  for (const todo of part.todos ?? []) {
    const old = todoIds.get(todo.id);
    describe('待办 ' + todo.title, !!old, !!old && (old.title !== todo.title || old.done !== todo.done ||
      old.remindAt !== todo.remindAt || JSON.stringify([old.dailyTimes,old.repeat,old.dailyCompletion,old.subtasks]) !==
        JSON.stringify([todo.dailyTimes,todo.repeat,todo.dailyCompletion,todo.subtasks])));
  }
  return { entries, todos, backup: part.training, training, createdAt: part.createdAt, counts, conflicts, differences,
    existing: existing.size, volume: part.volume, digest: await fileDigest(raw) };

}

export async function restorePersonal(preview: Awaited<ReturnType<typeof previewPersonal>>) {
  if (preview.backup) await restoreTrainingBackup(preview.backup, true);
  for (const entry of preview.entries) await privateJournal.save({ ...entry, insertOnly: true });
  return preview.todos.length ? (await importPersonalTodos(preview.todos)).warning : '';
}

type PartPreview = Awaited<ReturnType<typeof previewPersonal>>;
type PartCheck = Pick<PartPreview, 'digest' | 'volume' | 'createdAt'> & { file: File };
export async function previewSet(files: File[], password: string) {
  const checked: PartCheck[] = [];
  const totals = new Map<string, PartPreview['counts'][number]>();
  const differences: string[] = [];
  const notes = new Set<string>(), tasks = new Set<number>();
  let conflicts = 0, training = false, existing = 0;
  for (const file of files) {
    const part = await previewPersonal(file, password);
    checked.push({ file, digest: part.digest, createdAt: part.createdAt, volume: part.volume });
    for (const row of part.counts) {
      const before = totals.get(row.label);
      totals.set(row.label, { label: row.label, added: row.added + (before?.added ?? 0), skipped: row.skipped + (before?.skipped ?? 0) });
    }
    existing = Math.max(existing, part.existing);
    for (const entry of part.entries) notes.add(entry.note.id);
    for (const todo of part.todos) tasks.add(todo.id);
    if (part.backup) { check(!training); training = true; }
    conflicts += part.conflicts;
    differences.push(...part.differences.slice(0,20-differences.length));
  }
  const verification = checkVolumes(checked);
  const added = (label: string) => totals.get(label)?.added ?? 0;
  check(added('待办') === tasks.size && added('备忘录') + added('身材记录') === notes.size);
  if (notes.size + existing > 500) throw Error('合并后会超过 500 条记录，请先核对本机备忘录和回收站。');
  return { verified: checked.sort((a,b) => (a.volume?.index ?? 0) - (b.volume?.index ?? 0)), verification,
    counts: [...totals.values()], differences, conflicts, createdAt: checked[0]!.createdAt, todoCount: tasks.size };
}

export async function restoreSet(set: Awaited<ReturnType<typeof previewSet>>, password: string, allowPartial: boolean) {
  const { partial } = checkVolumes(set.verified);
  if (partial && !allowPartial) throw Error('请确认是否只恢复所选分卷。');
  const warnings = new Set<string>();
  // A picker can point to a replaced or inaccessible file. Detect a changed later
  // volume before committing anything from an earlier one, without retaining photos.
  for (const item of set.verified) {
    if (item.file.size > maxBackupBytes || await fileDigest(await item.file.text()) !== item.digest)
      throw Error('备份文件已更改，请重新预览。');
  }
  // Re-read one file at a time. Re-check both the file identity and current local IDs before insert-only restore.
  for (const item of set.verified) {
    const part = await previewPersonal(item.file, password);
    if (part.digest !== item.digest) throw Error('备份文件已更改，请重新预览。');
    const warning = await restorePersonal(part);
    if (warning) warnings.add(warning);
  }
  return [...warnings].join(' ');
}
