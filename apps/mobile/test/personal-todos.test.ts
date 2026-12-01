import { beforeEach, expect, test, vi } from 'vitest';
import { LocalNotifications } from '@capacitor/local-notifications';
import { loadPersonalTodos, savePersonalTodo } from '../src/lib/personalTodos';

const storage = vi.hoisted(() => new Map<string, string>());
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => 'android' } }));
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
