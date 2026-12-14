import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LocalNotifications } from '@capacitor/local-notifications';
import { duePersonalTodo, loadPersonalTodos, localTodoDay, orderedDailyTimes, personalTodoDone, savePersonalTodo, setDailyTodoCompleted } from '../src/lib/personalTodos';

const storage = vi.hoisted(() => new Map<string, string>());
const updateDaily = vi.hoisted(() => vi.fn());
const dismissDaily = vi.hoisted(() => vi.fn(async () => {}));
const getStatus = vi.hoisted(() => vi.fn(async () => ({ display: true, exact: true, banner: true })));
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => 'android' },
  registerPlugin: () => ({ update: updateDaily, dismiss: dismissDaily, getStatus, refresh: async () => {} }) }));
vi.mock('@capacitor/local-notifications', () => ({ LocalNotifications: {
  checkPermissions: vi.fn(async () => ({ display: 'granted' })),
  requestPermissions: vi.fn(),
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
  expect(updateDaily).toHaveBeenLastCalledWith({ id: todo.id, previousTimes: [], previousOnce: false });
  expect(saved.notice).toBe('');

  await savePersonalTodo({ ...todo, title: '准备今天的材料' });
  expect(updateDaily).toHaveBeenLastCalledWith({ id: todo.id, previousTimes: [], previousOnce: true });

  await savePersonalTodo({ ...todo, done: true });
  expect(updateDaily).toHaveBeenCalledTimes(3);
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
  expect(updateDaily).toHaveBeenCalledTimes(1);
});

test('reports missing exact-alarm access after handing the reminder to Android', async () => {
  getStatus.mockResolvedValueOnce({ display: true, exact: false, banner: true });
  const result = await savePersonalTodo({ title: '定时提醒', done: false, dailyTimes: ['12:05'] });
  expect(updateDaily).toHaveBeenCalledTimes(1);
  expect(result.notice).toContain('请允许精确定时');
});

test('keeps one daily todo with several times and cancels all former times on deletion', async () => {
  const dailyTimes = orderedDailyTimes(['19:30', '12:30', '12:30', '25:00']);
  expect(dailyTimes).toEqual(['12:30', '19:30']);
  const saved = await savePersonalTodo({ title: '每日提醒', done: false, dailyTimes });
  const todo = saved.todos[0]!;
  expect(updateDaily).toHaveBeenLastCalledWith({ id: todo.id, previousTimes: [], previousOnce: false });
  expect(await loadPersonalTodos()).toEqual([todo]);
  await savePersonalTodo({ ...todo, dailyTimes: ['12:45', '18:45'] });
  expect(updateDaily).toHaveBeenLastCalledWith({ id: todo.id, previousTimes: ['12:30', '19:30'], previousOnce: false });
  await savePersonalTodo(todo, true);
  expect(updateDaily).toHaveBeenLastCalledWith({ id: todo.id, previousTimes: ['12:45', '18:45'], previousOnce: false });
  expect(await loadPersonalTodos()).toEqual([]);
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
  expect(updateDaily).toHaveBeenCalledTimes(3);
  expect(updateDaily).toHaveBeenLastCalledWith({ id, previousTimes: [], previousOnce: false });
  expect(dismissDaily.mock.calls).toEqual([[{ id, time: '12:30' }], [{ id, time: '18:30' }]]);
  const { todos: [restored] } = await setDailyTodoCompleted(id, '18:30', false, day);
  expect(personalTodoDone(restored!, day)).toBe(false);
  expect(updateDaily).toHaveBeenCalledTimes(4);
  expect(updateDaily).toHaveBeenLastCalledWith({ id, previousTimes: [], previousOnce: false });
  await setDailyTodoCompleted(id, '18:30', true, day);
  vi.setSystemTime(new Date(2026, 11, 3, 0, 0));
  const [today] = await loadPersonalTodos();
  expect(personalTodoDone(today!, localTodoDay())).toBe(false);
  await expect(setDailyTodoCompleted(id, '12:30', true, day)).rejects.toThrow('日期已变更');
  const { todos: [next] } = await setDailyTodoCompleted(id, '12:30', true);
  expect(next?.dailyCompletion).toEqual({ day: localTodoDay(), times: ['12:30'] });
});

test('workbench shows only elapsed times that are incomplete on the current day', () => {
  const todo = { id: -1_000_000_002, title: '重复待办', done: false, dailyTimes: ['12:00', '18:00'],
    dailyCompletion: { day: '2026-12-06', times: ['12:00'] } };
  expect(duePersonalTodo(todo, new Date(2026, 11, 6, 13))).toBeUndefined();
  expect(duePersonalTodo(todo, new Date(2026, 11, 6, 18))).toBe('18:00');
  expect(duePersonalTodo(todo, new Date(2026, 11, 7, 13))).toBe('12:00');
  expect(duePersonalTodo({ ...todo, dailyTimes: undefined, remindAt: new Date(2026, 11, 7, 12).getTime() },
    new Date(2026, 11, 7, 13))).toBe('提醒已到点');
});
