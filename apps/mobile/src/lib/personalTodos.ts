import { Capacitor, registerPlugin } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { Preferences } from '@capacitor/preferences';
import { refreshTodayWidget } from './todayWidget';
import { occursOn, validRepeat, type TodoRepeat } from './todoCalendar';

export type TodoSource = { scope: string; assistant: 'codex' | 'antigravity' | 'copilot'; threadId: string; messageId: string };
export type PersonalTodo = { source?: TodoSource; id: number; title: string; done: boolean; remindAt?: number; dailyTimes?: string[];
  noteId?: string; repeat?: TodoRepeat; subtasks?: TodoStep[]; subtaskDay?: string;
  dailyCompletion?: { day: string; times: string[] } };
export type TodoStep = { title: string; done: boolean };
export const maxTodoSteps = 24;

export function todoSteps(todo: PersonalTodo, day: string) {
  const steps = todo.subtasks ?? [];
  return todo.dailyTimes?.length && todo.subtaskDay !== day ? steps.map(step => ({ ...step, done: false })) : steps;
}

const storageKey = 'codex.remote.personal-todos';
export type TodoReminderStatus = { display: boolean; exact: boolean; banner: boolean; testAt?: number; testReceived?: number;
  clockMode?: boolean; lastDelay?: number; restricted?: boolean };
const dailyReminders = registerPlugin<{
  scheduleTest(): Promise<{ testAt: number }>;
  setClockMode(options: { enabled: boolean }): Promise<void>;
  getStatus(): Promise<TodoReminderStatus>;
  update(options: { id: number; previousTimes: string[]; previousOnce: boolean }): Promise<void>;
  dismiss(options: { id: number; time: string }): Promise<void>;
}>('TodoDailyReminders');
export const testTodoAlarm = () => dailyReminders.scheduleTest();
export async function setTodoClockMode(enabled: boolean) {
  await dailyReminders.setClockMode({ enabled });
  return todoReminderStatus();
}
export const maxDailyReminderTimes = 6;
let pending = Promise.resolve();

async function readTodos(): Promise<PersonalTodo[]> {
  const { value } = await Preferences.get({ key: storageKey });
  return value ? JSON.parse(value) as PersonalTodo[] : [];
}

export async function loadPersonalTodos() {
  await pending;
  return readTodos();
}

export function supportsTodoReminders() {
  return Capacitor.getPlatform() === 'android';
}

export function todoReminderStatus() { return dailyReminders.getStatus(); }

export async function allowExactTodoReminders() {
  await LocalNotifications.changeExactNotificationSetting();
  return todoReminderStatus();
}

export function orderedDailyTimes(values: string[]) {
  return [...new Set(values.filter(time => /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(time)))].sort().slice(0, maxDailyReminderTimes);
}

export function localTodoDay(date = new Date()) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

export function dailyCompletedTimes(todo: PersonalTodo, day: string): string[] {
  return todo.dailyCompletion?.day === day ? todo.dailyCompletion.times : [];
}

export function personalTodoDone(todo: PersonalTodo, day: string) {
  if (!todo.dailyTimes?.length) return todo.done;
  if (!occursOn(todo.repeat, new Date(day + 'T12:00:00'))) return false;
  const completed = dailyCompletedTimes(todo, day);
  return todo.dailyTimes.every(time => completed.includes(time));
}

export function duePersonalTodo(todo: PersonalTodo, now: Date): string | undefined {
  if (todo.dailyTimes?.length && !occursOn(todo.repeat, now)) return;
  if (personalTodoDone(todo, localTodoDay(now))) return;
  if (!todo.dailyTimes?.length) {
    if (todo.remindAt !== undefined && todo.remindAt <= now.getTime()) return '提醒已到点';
    return;
  }
  const completed = dailyCompletedTimes(todo, localTodoDay(now));
  const clock = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
  const due = orderedDailyTimes(todo.dailyTimes).filter(time => time <= clock && !completed.includes(time));
  if (due.length) return due.join('、');
}

async function updateReminder(todo: PersonalTodo, previous?: PersonalTodo, batch = false) {
  if (!supportsTodoReminders()) return '';
  const daily = !todo.done && Boolean(todo.dailyTimes?.length);
  const once = !todo.done && !!todo.remindAt && todo.remindAt > Date.now() && !daily;
  if (daily || once || previous?.dailyTimes?.length || previous?.remindAt) {
    await dailyReminders.update({ id: todo.id, previousTimes: previous?.dailyTimes ?? [], previousOnce: !!previous?.remindAt });
  }
  if (!daily && !once) return '';
  return batch ? 'scheduled' : reminderPermission();
}

async function reminderPermission() {
  let permission = await LocalNotifications.checkPermissions();
  if (permission.display !== 'granted') permission = await LocalNotifications.requestPermissions();
  if (permission.display !== 'granted') return '已保存待办。请开启系统通知权限，才能收到提醒。';
  const status = await todoReminderStatus();
  if (!status.exact) return '提醒已安排。请允许精确定时，避免系统延迟提醒。';
  if (!status.banner) return '提醒已安排。可在系统通知设置中打开待办横幅。';
  return '';
}

export function savePersonalTodo(change: Omit<PersonalTodo, 'id'> & { id?: number }, remove = false) {
  return updateTodos(async todos => {
    const previous = todos.find(item => item.id === change.id);
    if (change.id !== undefined && !previous) throw new Error('这条待办已不存在。');
    let id = change.id;
    if (id === undefined) {
      id = nextId(new Set(todos.map(t => t.id)));
    }
    if (!remove && change.repeat && (!validRepeat(change.repeat) || !change.dailyTimes?.length || change.remindAt != null)) {
      throw new Error('请检查重复日期和提醒时间。');
    }
    const completion = previous?.dailyCompletion;
    const keep = completion && change.dailyTimes?.length && occursOn(change.repeat, new Date(completion.day + 'T12:00:00'));
    const todo = { ...change, source: previous?.source ?? change.source, noteId: previous?.noteId ?? change.noteId, id,
      subtaskDay: change.dailyTimes?.length && change.subtasks?.length ? change.subtaskDay ?? localTodoDay() : undefined,
      dailyCompletion: keep ? {
      day: completion.day, times: completion.times.filter(time => change.dailyTimes?.includes(time)),
    } : undefined };
    const next = remove ? todos.filter(item => item.id !== id)
      : previous ? todos.map(item => item.id === id ? todo : item) : [todo, ...todos];
    await Preferences.set({ key: storageKey, value: JSON.stringify(next) });
    const notice = await updateReminder(remove ? { ...todo, done: true } : todo, previous)
      .catch(() => '待办已更新，但系统未能更新提醒通知。');
    return { todos: next, notice, id };
  });
}

export function setDailyTodoCompleted(id: number, time: string, done: boolean, day = localTodoDay()) {
  return updateTodos(async todos => {
    if (day !== localTodoDay()) throw new Error('日期已变更，请重新勾选。');
    const todo = todos.find(item => item.id === id);
    if (!todo?.dailyTimes?.includes(time)) throw new Error('这条提醒已不存在。');
    if (!occursOn(todo.repeat, new Date(day + 'T12:00:00'))) throw new Error('今天没有这条提醒。');
    const times = dailyCompletedTimes(todo, day).filter(item => item !== time);
    if (done) times.push(time);
    const next = todos.map(item => item.id === id ? { ...item, dailyCompletion: { day, times } } : item);
    await Preferences.set({ key: storageKey, value: JSON.stringify(next) });
    if (supportsTodoReminders()) {
      if (done) await dailyReminders.dismiss({ id, time }).catch(() => undefined);
      try { await dailyReminders.update({ id, previousTimes: [], previousOnce: false }); }
      catch { return { todos: next, notice: '已记录完成状态，但提醒未能重新安排。' }; }
    }
    return { todos: next, notice: '' };
  });
}

export function toggleTodoStep(id: number, index: number, day: string) {
  return updateTodos(async todos => {
    const todo = todos.find(item => item.id === id);
    if (!todo?.subtasks?.[index]) throw new Error('子任务已变更，请重新打开待办。');
    if (todo.dailyTimes?.length && (day !== localTodoDay() || !occursOn(todo.repeat, new Date(day + 'T12:00:00')))) {
      throw new Error('请在提醒当天勾选子任务。');
    }
    const subtasks = todoSteps(todo, day).map((step, i) => i === index ? { ...step, done: !step.done } : step);
    const next = todos.map(item => item.id !== id ? item : {
      ...item, subtasks, subtaskDay: item.dailyTimes?.length ? day : undefined,
    });
    // Checklist progress is independent from reminders and never cancels alarms.
    await Preferences.set({ key: storageKey, value: JSON.stringify(next) });
    return next;
  });
}

function updateTodos<T>(update: (todos: PersonalTodo[]) => Promise<T>): Promise<T> {
  const operation = pending.then(async () => {
    const result = await update(await readTodos());
    refreshTodayWidget();
    return result;
  });
  pending = operation.then(() => undefined, () => undefined);
  return operation;
}

// Use the same serial queue as edits. Re-importing never replaces local changes.
export function importPersonalTodos(todos: PersonalTodo[]) {
  return updateTodos(async current => {
    const ids = new Set(current.map(item => item.id));
    const extra = todos.filter(item => !ids.has(item.id) && ids.add(item.id));
    if (extra.length) await Preferences.set({ key: storageKey, value: JSON.stringify([...extra, ...current]) });
    let scheduled = false;
    let failed = 0;
    for (const item of extra) {
      try {
        if (await updateReminder(item, undefined, true)) scheduled = true;
      } catch { failed++; }
    }
    const notice = scheduled ? await reminderPermission().catch(() => '请检查待办通知权限。') : '';
    return { added: extra.length, warning: (failed ? failed + ' 条提醒需要在待办中重新设置。' : '') + notice };
  });
}

function nextId(ids: Set<number>) {
  let id: number;
  do { id = -1_000_000_000 - crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000_000; } while (ids.has(id));
  ids.add(id);
  return id;
}

type Schedule = { dates: number[]; title: string; steps: TodoStep[] } | { selected: PersonalTodo[]; time: number };

export function planSchedule(current: PersonalTodo[], change: Schedule, now = Date.now()) {
  const dates = 'dates' in change ? change.dates : [change.time];
  if (!dates.length || dates.some(at => !Number.isSafeInteger(at) || at <= now || !Number.isFinite(new Date(at).getTime())) ||
      new Set(dates).size !== dates.length) throw Error('请选择不同的未来日期和时间。');
  if ('dates' in change) {
    if (!change.title.trim()) throw Error('请输入待办名称。');
    const ids = new Set(current.map(t => t.id));
    const changed: PersonalTodo[] = [...dates].sort((a,b) => a-b).map(remindAt => ({
      id: nextId(ids), done: false, title: change.title.trim(), remindAt,
      subtasks: change.steps.length ? change.steps.map(step => ({ ...step })) : undefined,
    }));
    return { changed, todos: [...changed, ...current] };
  }
  const selected = new Map(change.selected.map(todo => [todo.id, todo]));
  const changed: PersonalTodo[] = [];
  const todos = current.map(todo => {
    const original = selected.get(todo.id);
    if (!original || todo.done || todo.dailyTimes?.length || original.remindAt !== todo.remindAt || original.title !== todo.title)
      return todo;
    const updated = { ...todo, remindAt: change.time };
    changed.push(updated);
    return updated;
  });
  if (!changed.length || changed.length !== selected.size) throw Error('待办已变化，请重新选择。');
  return { changed, todos };
}

// Persist the entire plan once, then reconcile alarms. Do not repeat successful inserts on an OS alarm error.
export function saveSchedule(change: Schedule) {
  return updateTodos(async current => {
    const { todos, changed } = planSchedule(current, change);
    await Preferences.set({ key: storageKey, value: JSON.stringify(todos) });
    let failed = 0, scheduled = false;
    const previous = new Map(current.map(todo => [todo.id, todo]));
    for (const todo of changed) {
      try { if (await updateReminder(todo, previous.get(todo.id), true)) scheduled = true; }
      catch { failed++; }
    }
    const warning = scheduled ? await reminderPermission().catch(() => '请检查系统通知设置。') : '';
    const notice = '已安排 ' + changed.length + ' 条待办。' + (failed ? failed + ' 条系统提醒未更新，请单独核对。' : '') + warning;
    return { todos, notice, id: changed[0]!.id };
  });
}
