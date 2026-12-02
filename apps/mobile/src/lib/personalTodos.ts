import { Capacitor, registerPlugin } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { Preferences } from '@capacitor/preferences';

export type PersonalTodo = { id: number; title: string; done: boolean; remindAt?: number; dailyTimes?: string[];
  dailyCompletion?: { day: string; times: string[] } };

const storageKey = 'codex.remote.personal-todos';
const channelId = 'personal_todos';
const dailyReminders = registerPlugin<{
  update(options: { id: number; previousTimes: string[] }): Promise<void>;
  dismiss(options: { id: number; time: string }): Promise<void>;
}>('TodoDailyReminders');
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
  const completed = dailyCompletedTimes(todo, day);
  return todo.dailyTimes.every(time => completed.includes(time));
}

async function updateReminder(todo: PersonalTodo, previous?: PersonalTodo) {
  if (!supportsTodoReminders()) return '';
  if (previous?.remindAt) {
    await LocalNotifications.cancel({ notifications: [{ id: todo.id }] });
    const { notifications } = await LocalNotifications.getDeliveredNotifications();
    const matching = notifications.filter(item => item.id === todo.id);
    if (matching.length) await LocalNotifications.removeDeliveredNotifications({ notifications: matching });
  }
  const daily = !todo.done && Boolean(todo.dailyTimes?.length);
  const once = !todo.done && !!todo.remindAt && todo.remindAt > Date.now() && !daily;
  const updateDaily = () => dailyReminders.update({ id: todo.id, previousTimes: previous?.dailyTimes ?? [] });
  if (!daily && previous?.dailyTimes?.length) await updateDaily();
  if (!daily && !once) return '';
  let permission = await LocalNotifications.checkPermissions();
  if (permission.display !== 'granted') permission = await LocalNotifications.requestPermissions();
  if (permission.display !== 'granted') return '已保存待办。开启系统通知权限后，重新保存可启用提醒。';
  if (daily) {
    await updateDaily();
  } else if (todo.remindAt) {
    if (todo.remindAt <= Date.now()) return '所选时间已过，请重新设置提醒。';
    await LocalNotifications.createChannel({ id: channelId, name: '待办提醒', importance: 4, vibration: false });
    await LocalNotifications.schedule({ notifications: [{
      id: todo.id, channelId, title: '待办提醒', body: todo.title,
      schedule: { at: new Date(todo.remindAt), allowWhileIdle: true }, extra: { personalTodoId: todo.id },
    }] });
  }
  const exact = await LocalNotifications.checkExactNotificationSetting();
  return exact.exact_alarm === 'granted' ? '' : '提醒已安排。系统未允许精确定时，通知可能延迟。';
}

export function savePersonalTodo(change: Omit<PersonalTodo, 'id'> & { id?: number }, remove = false) {
  return updateTodos(async todos => {
    const previous = todos.find(item => item.id === change.id);
    if (change.id !== undefined && !previous) throw new Error('这条待办已不存在。');
    let id = change.id;
    if (id === undefined) {
      do {
        id = -1_000_000_000 - crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000_000;
      } while (todos.some(item => item.id === id));
    }
    const completion = previous?.dailyCompletion;
    const todo = { ...change, id, dailyCompletion: completion && change.dailyTimes?.length ? {
      day: completion.day, times: completion.times.filter(time => change.dailyTimes?.includes(time)),
    } : undefined };
    const next = remove ? todos.filter(item => item.id !== id)
      : previous ? todos.map(item => item.id === id ? todo : item) : [todo, ...todos];
    await Preferences.set({ key: storageKey, value: JSON.stringify(next) });
    const notice = await updateReminder(remove ? { ...todo, done: true } : todo, previous)
      .catch(() => '待办已更新，但系统未能更新提醒通知。');
    return { todos: next, notice };
  });
}

export function setDailyTodoCompleted(id: number, time: string, done: boolean, day = localTodoDay()) {
  return updateTodos(async todos => {
    if (day !== localTodoDay()) throw new Error('日期已变更，请重新勾选。');
    const todo = todos.find(item => item.id === id);
    if (!todo?.dailyTimes?.includes(time)) throw new Error('这条提醒已不存在。');
    const times = dailyCompletedTimes(todo, day).filter(item => item !== time);
    if (done) times.push(time);
    const next = todos.map(item => item.id === id ? { ...item, dailyCompletion: { day, times } } : item);
    await Preferences.set({ key: storageKey, value: JSON.stringify(next) });
    if (done && supportsTodoReminders()) await dailyReminders.dismiss({ id, time }).catch(() => undefined);
    return { todos: next, notice: '' };
  });
}

function updateTodos<T>(update: (todos: PersonalTodo[]) => Promise<T>): Promise<T> {
  const operation = pending.then(async () => update(await readTodos()));
  pending = operation.then(() => undefined, () => undefined);
  return operation;
}
