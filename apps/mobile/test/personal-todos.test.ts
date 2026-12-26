import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LocalNotifications } from '@capacitor/local-notifications';
import { todoSteps, toggleTodoStep } from '../src/lib/personalTodos';
import { nextTodoDay, todoAgenda, validRepeat } from '../src/lib/todoCalendar';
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

test('workdays and selected weekdays suppress inactive dates, including expired slots', async () => {
  vi.useFakeTimers();
  const sunday = new Date(2026, 11, 6, 20);
  vi.setSystemTime(sunday);
  const result = await savePersonalTodo({ title: '检查', done: false, dailyTimes: ['09:00', '18:00'], repeat: { kind: 'weekdays' } });
  const todo = result.todos[0]!;
  expect(result.id).toBe(todo.id);
  expect(duePersonalTodo(todo, sunday)).toBeUndefined();
  await expect(setDailyTodoCompleted(todo.id, '09:00', true)).rejects.toThrow('今天没有');
  const monday = new Date(2026, 11, 7, 20);
  expect(duePersonalTodo(todo, monday)).toBe('09:00、18:00');
  const weekly = await savePersonalTodo({ ...todo, repeat: { kind: 'weekly', weekdays: [5, 7] } });
  expect(duePersonalTodo(weekly.todos[0]!, sunday)).toBe('09:00、18:00');
  expect(duePersonalTodo(weekly.todos[0]!, monday)).toBeUndefined();
  expect(updateDaily).toHaveBeenLastCalledWith({ id: todo.id, previousTimes: ['09:00', '18:00'], previousOnce: false });
});

test('monthly reminders clamp each month independently and reject malformed repeat data', () => {
  const repeat = { kind: 'monthly' as const, monthDay: 31 };
  expect(localTodoDay(nextTodoDay(repeat, '2028-02-01'))).toBe('2028-02-29');
  expect(localTodoDay(nextTodoDay(repeat, '2027-02-01'))).toBe('2027-02-28');
  expect(localTodoDay(nextTodoDay(repeat, '2027-03-01'))).toBe('2027-03-31');
  expect(validRepeat({ kind: 'weekly', weekdays: [1, 1] })).toBe(false);
  expect(validRepeat({ kind: 'monthly', monthDay: 32 })).toBe(false);
});

test('agenda separates dates by local calendar day, week starts Monday and tomorrow wins over week boundary', () => {
  const todo = { title: '日期', done: false, id: -1 };
  const rows = [6, 7, 8, 13, 14].map(day => ({ ...todo, id: -day, remindAt: new Date(2026, 11, day, 9).getTime() }));
  expect(todoAgenda([...rows, todo], '2026-12-07').map(group => group.key))
    .toEqual(['overdue', 'today', 'tomorrow', 'week', 'later', 'undated']);
  const weekly = { ...todo, dailyTimes: ['09:00'], repeat: { kind: 'weekly' as const, weekdays: [1] } };
  expect(todoAgenda([weekly], '2026-12-06')[0]?.key).toBe('tomorrow');
  expect(todoAgenda([weekly], '2026-12-05')[0]?.key).toBe('later');
});

test('subtasks do not dismiss alarms or finish the main todo and roll over for recurring items', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 7, 10));
  const subtasks = [{ title: '材料', done: false }];
  const { id } = await savePersonalTodo({ title: '准备', noteId: 'note', dailyTimes: ['10:00'], done: false, subtasks });
  const [updated] = await toggleTodoStep(id, 0, localTodoDay());
  expect(todoSteps(updated!, '2026-12-07')[0]?.done).toBe(true);
  expect(todoSteps(updated!, '2026-12-08')[0]?.done).toBe(false);
  expect(duePersonalTodo(updated!, new Date())).toBe('10:00');
  expect(updateDaily).toHaveBeenCalledTimes(1);
  expect(dismissDaily).not.toHaveBeenCalled();
  const result = await savePersonalTodo({ id, title: '修改标题', done: false, subtasks: updated?.subtasks });
  expect(result.todos[0]?.noteId).toBe('note');
  expect(todoSteps(result.todos[0]!, '2026-12-09')[0]?.done).toBe(true);
});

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
