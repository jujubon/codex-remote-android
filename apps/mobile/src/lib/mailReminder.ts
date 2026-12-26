import { localTimestamp } from './mailPriority';
import { loadPersonalTodos, savePersonalTodo } from './personalTodos';

// Only a user-confirmed title and optional phone-local time leave the mail reader.
export async function saveMailReminder(name: string, time?: string) {
  const title = name.trim();
  if (!title || title.length > 160) return { error: '请输入 160 字以内的待办名称。' };
  const remindAt = time === undefined ? undefined : localTimestamp(time);
  if (time !== undefined && (!remindAt || remindAt <= Date.now())) return { error: '请选择有效的未来时间。' };
  const existing = await loadPersonalTodos();
  if (existing.some(item => !item.done && !item.dailyTimes?.length && item.title === title && item.remindAt === remindAt)) {
    return { error: '已有同名、同提醒时间的个人待办。可修改标题或时间后再保存。' };
  }
  const { notice } = await savePersonalTodo({ title, done: false, remindAt });
  return { notice: notice || (time ? '已存入个人待办，提醒时间为 ' + time.replace('T', ' ') : '已存入个人待办。') };
}
