import { useState } from 'react';
import { localTodoDay, saveSchedule, supportsTodoReminders, type PersonalTodo } from '../lib/personalTodos';
import { todoWeek } from '../lib/todoCalendar';
import { ConfirmationDialog } from './ConfirmationDialog';
import { CheckIcon } from './Icons';

export function TodoWeek({ todos, today, busy, onOpen, onSaved, setBusy }: {
  todos: PersonalTodo[]; today: string; busy: boolean; onOpen: (todo: PersonalTodo) => void;
  onSaved: (todos: PersonalTodo[], notice: string) => void; setBusy: (value: boolean) => void;
}) {
  const [offset, setOffset] = useState(0);
  const [day, choose] = useState((new Date(today + 'T12:00:00').getDay() || 7) - 1);
  const [checked, check] = useState<PersonalTodo[]>([]);
  const [when, change] = useState('');
  const [confirm, ask] = useState(false);
  const days = todoWeek(todos, today, offset);
  const chosen = days[day]!;
  const singles = todos.filter(t => !t.done && !t.dailyTimes?.length);
  const heading = chosen.date.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' });
  return <details className="week-panel">
    <summary>周视图{supportsTodoReminders() && '与批量调整'}</summary>
    <div className="week-bar">
      <button className="dock-link" type="button" onClick={() => setOffset(offset - 1)}>上一周</button>
      <button className="dock-link" type="button" onClick={() => {
        setOffset(0); choose((new Date(today + 'T12:00:00').getDay() || 7) - 1);
      }}>{heading} · 回今天</button>
      <button className="dock-link" type="button" onClick={() => setOffset(offset + 1)}>下一周</button>
    </div>
    <div className="week-days" role="group" aria-label="查看每日安排">
      {days.map(({ date, weekday, entries }, i) => <button type="button" key={weekday} aria-pressed={day === i}
        aria-current={localTodoDay(date) === today ? 'date' : undefined}
        aria-label={localTodoDay(date) + ' 周' + weekday + ' ' + entries.length + ' 项'} onClick={() => choose(i)}>
        <small>{weekday}</small><b>{date.getDate()}</b><small>{entries.length || '–'}</small>
      </button>)}
    </div>
    {chosen.entries.length === 0 && <p>这天没有个人提醒。</p>}
    {chosen.entries.map(({ todo, time }) => <button className="week-entry" key={todo.id + time}
      disabled={busy} type="button" onClick={() => onOpen(todo)}><time>{time}</time>
      <span>{todo.title}{todo.dailyTimes?.length ? ' · 重复' : todo.done ? ' · 已完成' : ''}</span></button>)}
    {supportsTodoReminders() && !!singles.length && <details>
      <summary>批量调整提醒{checked.length ? ' · 已选 ' + checked.length : ''}</summary>
      <p>只调整未完成的单次或无日期待办，重复提醒和邮件保持原样。</p>
      <div className="week-choices">{singles.map(todo => <label key={todo.id}>
        <input type="checkbox" disabled={busy} checked={checked.some(t => t.id === todo.id)}
          onChange={e => check(e.target.checked ? [...checked, todo] : checked.filter(t => t.id !== todo.id))} />
        <span>{todo.title}<small>{todo.remindAt ? new Date(todo.remindAt).toLocaleString('zh-CN') : '未设提醒'}</small></span>
      </label>)}</div>
      <label>统一调整到<input aria-label="统一提醒时间" type="datetime-local" value={when} onChange={e => change(e.target.value)} /></label>
      <button className="primary-button" type="button" disabled={busy || !checked.length || !(new Date(when).getTime() > Date.now())}
        onClick={() => ask(true)}>调整 {checked.length} 条提醒</button>
    </details>}
    {confirm && <ConfirmationDialog title="调整这些待办的提醒时间？" icon={<CheckIcon />} confirmLabel="确认调整"
      onClose={() => ask(false)} onConfirm={async () => {
        setBusy(true);
        try {
          const next = await saveSchedule({ selected: checked, time: new Date(when).getTime() });
          onSaved(next.todos, next.notice);
          check([]);
          change('');
        } finally { setBusy(false); }
      }}>
      <p>已选 {checked.length} 条，原提醒时间将替换为 {when.replace('T',' ')}。</p>
    </ConfirmationDialog>}
  </details>;
}
