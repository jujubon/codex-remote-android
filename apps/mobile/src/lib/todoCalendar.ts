import type { PersonalTodo } from './personalTodos';

// Missing repeat + dailyTimes is the original daily alarm format. ISO weekdays start on Monday.
export type TodoRepeat = { kind: 'weekdays' } | { kind: 'weekly'; weekdays: number[] } | { kind: 'monthly'; monthDay: number };
export const weekdayNames = ['一', '二', '三', '四', '五', '六', '日'];
export const agendaLabels = { overdue: '逾期', today: '今日', tomorrow: '明日', week: '本周稍后', later: '以后', undated: '未设日期' };
type Agenda = keyof typeof agendaLabels;

export function validRepeat(repeat: TodoRepeat) {
  if (!repeat) return false;
  if (repeat.kind === 'monthly') return Number.isInteger(repeat.monthDay) && repeat.monthDay >= 1 && repeat.monthDay <= 31;
  if (repeat.kind === 'weekly') return Array.isArray(repeat.weekdays) && repeat.weekdays.length >= 1 && repeat.weekdays.length <= 7
    && repeat.weekdays.every(day => Number.isInteger(day) && day >= 1 && day <= 7)
    && new Set(repeat.weekdays).size === repeat.weekdays.length;
  return repeat.kind === 'weekdays';
}

export function repeatLabel(repeat?: TodoRepeat) {
  if (repeat?.kind === 'monthly') return `每月 ${repeat.monthDay} 日`;
  if (repeat?.kind === 'weekly') return '每周' + repeat.weekdays.map(day => weekdayNames[day - 1]).join('、');
  return repeat?.kind === 'weekdays' ? '周一至周五' : '每天';
}

export function occursOn(repeat: TodoRepeat | undefined, date: Date) {
  if (!repeat) return true;
  const weekday = date.getDay() || 7;
  if (repeat.kind === 'weekdays') return weekday <= 5;
  if (repeat.kind === 'weekly') return repeat.weekdays.includes(weekday);
  // The chosen day is retained, so a February adjustment never shifts March.
  const last = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  return repeat.kind === 'monthly' && date.getDate() === Math.min(repeat.monthDay, last);
}

export function nextTodoDay(repeat: TodoRepeat | undefined, day: string) {
  const date = new Date(day + 'T12:00:00');
  for (let offset = 0; offset <= 31; offset++) {
    if (occursOn(repeat, date)) return date;
    date.setDate(date.getDate() + 1);
  }
}

export function todoAgenda(todos: PersonalTodo[], day: string) {
  const today = new Date(day + 'T00:00:00');
  const after = (days: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + days).getTime();
  const tomorrow = after(1), later = after(2), monday = after(8 - (today.getDay() || 7));
  const groups = new Map<Agenda, { todo: PersonalTodo; at: number }[]>();
  for (const todo of todos) {
    let at = todo.remindAt;
    if (todo.dailyTimes?.length) {
      const date = nextTodoDay(todo.repeat, day);
      const completed = todo.dailyCompletion?.day === day ? todo.dailyCompletion.times : [];
      const time = todo.dailyTimes.find(t => !completed.includes(t)) ?? todo.dailyTimes[0];
      const [hour, minute] = time.split(':').map(Number);
      at = date?.setHours(hour, minute, 0, 0);
    }
    const group: Agenda = at == null ? 'undated' : at < today.getTime() ? 'overdue' : at < tomorrow ? 'today'
      : at < later ? 'tomorrow' : at < monday ? 'week' : 'later';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push({ todo, at: at ?? 0 });
  }
  return (Object.keys(agendaLabels) as Agenda[]).flatMap(key => {
    const rows = groups.get(key);
    return rows ? [{ key, label: agendaLabels[key], todos: rows.sort((a, b) => a.at - b.at).map(row => row.todo) }] : [];
  });
}

export function todoWeek(todos: PersonalTodo[], day: string, offset: number) {
  const start = new Date(day + 'T12:00:00');
  start.setDate(start.getDate() + 1 - (start.getDay() || 7) + offset * 7);
  return weekdayNames.map((weekday, i) => {
    const date = new Date(start);
    date.setDate(date.getDate() + i);
    const next = new Date(date);
    next.setDate(date.getDate() + 1);
    const from = date.setHours(0,0,0,0), end = next.setHours(0,0,0,0);
    const entries = todos.flatMap(todo => {
      if (todo.dailyTimes?.length) return occursOn(todo.repeat, date)
        ? todo.dailyTimes.map(time => ({ todo, time })) : [];
      if (!todo.remindAt || todo.remindAt < from || todo.remindAt >= end) return [];
      return [{ todo, time: new Date(todo.remindAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }) }];
    }).sort((a,b) => a.time.localeCompare(b.time));
    return { weekday, date, entries };
  });
}
