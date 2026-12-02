import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LocalNotifications } from '@capacitor/local-notifications';
import { loadPersonalTodos, localTodoDay, orderedDailyTimes, personalTodoDone, savePersonalTodo, setDailyTodoCompleted } from '../src/lib/personalTodos';

const storage = vi.hoisted(() => new Map<string, string>());
const updateDaily = vi.hoisted(() => vi.fn());
const dismissDaily = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => 'android' }, registerPlugin: () => ({ update: updateDaily, dismiss: dismissDaily }) }));
vi.mock('@capacitor/local-notifications', () => ({ LocalNotifications: {
  schedule: vi.fn(),
  cancel: vi.fn(),
  createChannel: vi.fn(),
  checkPermissions: vi.fn(async () => ({ display: 'granted' })),
  requestPermissions: vi.fn(),
  checkExactNotificationSetting: vi.fn(async () => ({ exact_alarm: 'granted' })),
  getDeliveredNotifications: vi.fn(async () => ({ notifications: [] })),
  removeDeliveredNotifications: vi.fn(),
} }));
vi.mock('@capacitor/preferences', () => ({ Preferences: {
  get: async ({ key }: { key: string }) => ({ value: storage.get(key) ?? null }),
  set: async ({ key, value }: { key: string; value: string }) => { storage.set(key, value); },
} }));

beforeEach(() => {
  storage.clear();
  vi.clearAllMocks();
});
afterEach(() => vi.useRealTimers());

test('edits a reminder in place, cancels it on completion and deletes the completed todo', async () => {
  const remindAt = Date.now() + 60_000;
  const saved = await savePersonalTodo({ title: '吃药', done: false, remindAt });
  const todo = saved.todos[0]!;
  expect(await loadPersonalTodos()).toEqual([todo]);
  expect(LocalNotifications.schedule).toHaveBeenCalledWith({ notifications: [expect.objectContaining({
    id: todo.id, extra: { personalTodoId: todo.id }, schedule: { at: new Date(remindAt), allowWhileIdle: true },
  })] });

  await savePersonalTodo({ ...todo, title: '准备今天的材料' });
  expect(LocalNotifications.cancel).toHaveBeenLastCalledWith({ notifications: [{ id: todo.id }] });
  expect(LocalNotifications.schedule).toHaveBeenCalledTimes(2);

  await savePersonalTodo({ ...todo, done: true });
  expect(LocalNotifications.cancel).toHaveBeenCalledTimes(2);
  expect(LocalNotifications.schedule).toHaveBeenCalledTimes(2);
  expect((await loadPersonalTodos())[0]?.done).toBe(true);
  await savePersonalTodo(todo, true);
  expect(await loadPersonalTodos()).toEqual([]);
});

test('keeps the todo when Android notification permission is denied', async () => {
  vi.mocked(LocalNotifications.checkPermissions).mockResolvedValueOnce({ display: 'denied' });
  vi.mocked(LocalNotifications.requestPermissions).mockResolvedValueOnce({ display: 'denied' });
  const result = await savePersonalTodo({ title: '回电', done: false, remindAt: Date.now() + 60_000 });
  expect(result.notice).toContain('开启系统通知权限');
  expect(await loadPersonalTodos()).toEqual(result.todos);
  expect(LocalNotifications.schedule).not.toHaveBeenCalled();
});

test('keeps one daily todo with several times and cancels all former times on deletion', async () => {
  const dailyTimes = orderedDailyTimes(['19:30', '12:30', '12:30', '25:00']);
  expect(dailyTimes).toEqual(['12:30', '19:30']);
  const saved = await savePersonalTodo({ title: '每日提醒', done: false, dailyTimes });
  const todo = saved.todos[0]!;
  expect(updateDaily).toHaveBeenLastCalledWith({ id: todo.id, previousTimes: [] });
  expect(await loadPersonalTodos()).toEqual([todo]);
  await savePersonalTodo({ ...todo, dailyTimes: ['12:45', '18:45'] });
  expect(updateDaily).toHaveBeenLastCalledWith({ id: todo.id, previousTimes: ['12:30', '19:30'] });
  await savePersonalTodo(todo, true);
  expect(updateDaily).toHaveBeenLastCalledWith({ id: todo.id, previousTimes: ['12:45', '18:45'] });
  expect(await loadPersonalTodos()).toEqual([]);
  expect(LocalNotifications.schedule).not.toHaveBeenCalled();
});

test('completes and restores individual reminders, and starts a new day with both times incomplete', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 2, 12, 0));
  const day = localTodoDay();
  const { todos: [todo] } = await savePersonalTodo({ title: '吃药', done: false, dailyTimes: ['12:30', '18:30'] });
  const id = todo!.id;
  const { todos: [first] } = await setDailyTodoCompleted(id, '12:30', true, day);
  expect(first?.dailyCompletion).toEqual({ day, times: ['12:30'] });
  expect(personalTodoDone(first!, day)).toBe(false);
  const { todos: [second] } = await setDailyTodoCompleted(id, '18:30', true, day);
  expect(personalTodoDone(second!, day)).toBe(true);
  expect(updateDaily).toHaveBeenCalledTimes(1);
  expect(dismissDaily.mock.calls).toEqual([[{ id, time: '12:30' }], [{ id, time: '18:30' }]]);
  const { todos: [restored] } = await setDailyTodoCompleted(id, '18:30', false, day);
  expect(personalTodoDone(restored!, day)).toBe(false);
  await setDailyTodoCompleted(id, '18:30', true, day);
  vi.setSystemTime(new Date(2026, 11, 3, 0, 0));
  const [today] = await loadPersonalTodos();
  expect(personalTodoDone(today!, localTodoDay())).toBe(false);
  await expect(setDailyTodoCompleted(id, '12:30', true, day)).rejects.toThrow('日期已变更');
  const { todos: [next] } = await setDailyTodoCompleted(id, '12:30', true);
  expect(next?.dailyCompletion).toEqual({ day: localTodoDay(), times: ['12:30'] });
});
