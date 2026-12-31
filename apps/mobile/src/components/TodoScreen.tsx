import { personalMotionAllowed } from '../lib/personalMotion';
import { useInitialSectionWait } from './usePersonalRead';
import { TodoWeek } from './TodoWeek';
import { PersonalArt } from './PersonalArt';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { MailTodo } from '@codex-mobile/protocol';
import type { RemoteConfig } from '../lib/configStore';
import { deviceRequest } from '../lib/deviceTools';
import { allowExactTodoReminders, dailyCompletedTimes, loadPersonalTodos, localTodoDay, maxDailyReminderTimes, orderedDailyTimes, personalTodoDone,
  maxTodoSteps, todoSteps, toggleTodoStep, type TodoStep,
  saveSchedule, savePersonalTodo, setDailyTodoCompleted, setTodoClockMode, supportsTodoReminders, todoReminderStatus, type PersonalTodo, type TodoReminderStatus } from '../lib/personalTodos';
import { CodexBackground } from '../lib/background';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { ConfirmationDialog } from './ConfirmationDialog';
import { ArrowLeftIcon, CheckIcon, ChevronRightIcon, ClipboardIcon, MailIcon, PlusIcon, TrashIcon, UpdateIcon } from './Icons';
import { SwipeActions } from './SwipeActions';
import { nextTodoDay, occursOn, repeatLabel, todoAgenda, weekdayNames, type TodoRepeat } from '../lib/todoCalendar';
import { useTodoReorder } from '../hooks/useTodoReorder';
import { suggestTodoTime } from '../lib/todoQuickTime';
import './todo-schedule.css';

const filters = [
  ['pending', '待处理'], ['review', '待确认'], ['done', '已完成'],
] as const;
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const reminderModes = [['none', '不提醒'], ['once', '单次'], ['daily', '每天'], ['weekdays', '工作日'], ['weekly', '每周'], ['monthly', '每月']] as const;
type ReminderMode = typeof reminderModes[number][0];
type DeleteTarget = { kind: 'personal'; todo: PersonalTodo } | { kind: 'mail'; todo: MailTodo };

function dateInputValue(at?: number) {
  if (!at) return '';
  const date = new Date(at);
  return new Date(at - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function TodoScreen({ mailConfig, canLoadMail, mailRevision, target, filter, onFilter, onBack, onOpenMail, onOpenSource, canOpenSource, onOpenNote }: {
  onOpenNote?: (noteId: string) => void;
  onOpenSource?: (source: NonNullable<PersonalTodo['source']>) => void;
  canOpenSource?: (source: NonNullable<PersonalTodo['source']>) => boolean;
  mailConfig?: RemoteConfig; canLoadMail: boolean; mailRevision: number; target?: number;
  filter: MailTodo['state']; onFilter: (filter: MailTodo['state']) => void;
  onBack: () => void; onOpenMail: (id: string) => void;
}) {
  const [local, setLocal] = useState<PersonalTodo[]>();
  const [day, setDay] = useState(localTodoDay);
  const [mail, setMail] = useState<MailTodo[]>();
  const [localError, setLocalError] = useState('');
  const [mailError, setMailError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [mailBusy, setMailBusy] = useState<string>();
  const [editing, setEditing] = useState<PersonalTodo>();
  const [deleting, setDeleting] = useState<DeleteTarget & { requestId: number }>();
  const deleteRequest = useRef(0);
  const [swiped, setSwiped] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [extraDays, setExtraDays] = useState<string[]>([]);
  const [reminder, setReminder] = useState('');
  const [mode, setMode] = useState<ReminderMode>('none');
  const [daily, setDaily] = useState<string[]>(['']);
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const [monthDay, setMonthDay] = useState(1);
  const [steps, setSteps] = useState<TodoStep[]>([]);
  const [editedDay, setEditedDay] = useState(day);
  const [finishing, setFinishing] = useState<number>();
  const list = useTodoReorder(filter, local, mail, day, finishing);
  const [ignored, ignore] = useState('');
  const [preset, setPreset] = useState('');
  const suggestion = useMemo(() => suggestTodoTime(title, new Date()), [title, day]);
  useEffect(() => {
    if (finishing === undefined) return;
    const timer = window.setTimeout(() => setFinishing(undefined), 260);
    return () => window.clearTimeout(timer);
  }, [finishing]);
  function showCompletion(id: number) {
    if (personalMotionAllowed()) setFinishing(id);
  }
  const repeats = mode !== 'none' && mode !== 'once';
  const originalMode = editing?.dailyTimes?.length ? editing.repeat?.kind ?? 'daily' : editing?.remindAt ? 'once' : 'none';
  const dirty = title !== (editing?.title ?? '') || mode !== originalMode
    || (mode === 'once' && (extraDays.length > 0 || reminder !== dateInputValue(editing?.remindAt)))
    || (repeats && daily.join(',') !== (editing?.dailyTimes ?? []).join(','))
    || (mode === 'weekly' && editing?.repeat?.kind === 'weekly' && weekdays.join(',') !== editing.repeat.weekdays.join(','))
    || (mode === 'monthly' && editing?.repeat?.kind === 'monthly' && monthDay !== editing.repeat.monthDay)
    || JSON.stringify(steps) !== JSON.stringify(editing ? todoSteps(editing, editedDay) : []);
  const [formError, setFormError] = useState('');
  const [reminderStatus, setReminderStatus] = useState<TodoReminderStatus>();
  const editor = useRef<HTMLDialogElement>(null);
  const editorTitle = useId();
  const request = useRef(0);

  useEffect(() => {
    let midnight: number;
    function updateDay() {
      window.clearTimeout(midnight);
      const now = new Date();
      setDay(localTodoDay(now));
      const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      midnight = window.setTimeout(updateDay, next.getTime() - now.getTime() + 100);
    }
    updateDay();
    document.addEventListener('visibilitychange', updateDay);
    return () => {
      window.clearTimeout(midnight);
      document.removeEventListener('visibilitychange', updateDay);
    };
  }, []);

  useEffect(() => {
    let current = true;
    void loadPersonalTodos().then(todos => { if (current) setLocal(todos); })
      .catch(() => { if (current) setLocalError('暂时无法读取本机待办。'); });
    return () => { current = false; };
  }, []);

  useEffect(() => {
    if (!supportsTodoReminders()) return;
    let active = true;
    const refresh = () => {
      if (document.visibilityState === 'visible') void todoReminderStatus()
        .then(status => { if (active) setReminderStatus(status); }).catch(() => undefined);
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => { active = false; document.removeEventListener('visibilitychange', refresh); };
  }, []);

  async function openReminderSettings() {
    try {
      if (reminderStatus?.display && !reminderStatus.exact) {
        setReminderStatus(await allowExactTodoReminders());
      } else {
        await CodexBackground.openNotificationSettings({ kind: 'todo' });
      }
    } catch {
      if (editor.current?.open) setFormError('无法打开系统设置。');
      else setNotice('无法打开系统设置。');
    }
  }

  const needsPermission = reminderStatus && (!reminderStatus.display || !reminderStatus.exact || !reminderStatus.banner);
  const reminderSettings = <button type="button" className="dock-link" onClick={() => void openReminderSettings()}>
    {!reminderStatus?.display ? '开启通知权限' : !reminderStatus.exact ? '允许精确定时' : '待办横幅设置'}<ChevronRightIcon aria-hidden="true" />
  </button>;

  const loadMail = useCallback(async () => {
    if (!canLoadMail || !mailConfig) return;
    const sequence = ++request.current;
    try {
      const todos = await deviceRequest<MailTodo[]>(mailConfig, 'mail/tasks');
      if (sequence === request.current) { setMail(todos); setMailError(''); }
    } catch (failure) {
      if (sequence === request.current) setMailError(failure instanceof Error ? failure.message : '无法读取邮件待办。');
    }
  }, [canLoadMail, mailConfig]);

  useEffect(() => {
    void loadMail();
    return () => { request.current++; };
  }, [loadMail, mailRevision]);

  useEffect(() => {
    if (!target || !local?.length) return;
    document.getElementById(`todo-${target}`)?.scrollIntoView({ block: 'nearest' });
  }, [local, target]);

  function openEditor(todo?: PersonalTodo) {
    ignore('');
    setPreset('');
    setEditing(todo);
    setExtraDays([]);
    setTitle(todo?.title ?? '');
    setReminder(dateInputValue(todo?.remindAt));
    setMode(todo?.dailyTimes?.length ? todo.repeat?.kind ?? 'daily' : todo?.remindAt ? 'once' : 'none');
    const today = new Date();
    setEditedDay(localTodoDay(today));
    setWeekdays(todo?.repeat?.kind === 'weekly' ? todo.repeat.weekdays : [today.getDay() || 7]);
    setMonthDay(todo?.repeat?.kind === 'monthly' ? todo.repeat.monthDay : today.getDate());
    setSteps(todo ? todoSteps(todo, localTodoDay(today)) : []);
    setDaily(todo?.dailyTimes?.length ? todo.dailyTimes : ['']);
    setFormError('');
    editor.current?.showModal();
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const trimmed = title.trim();
    const remindAt = mode === 'once' && reminder ? new Date(reminder).getTime() : undefined;
    const dailyTimes = repeats ? orderedDailyTimes(daily) : undefined;
    const repeat: TodoRepeat | undefined = mode === 'weekdays' ? { kind: mode }
      : mode === 'weekly' ? { kind: mode, weekdays } : mode === 'monthly' ? { kind: mode, monthDay } : undefined;
    if (mode === 'weekly' && !weekdays.length) { setFormError('请至少选择一周中的一天。'); return; }
    const subtasks = steps.map(step => ({ ...step, title: step.title.trim() }));
    if (subtasks.some(step => !step.title)) { setFormError('请填写子任务内容或移除空白行。'); return; }
    if (!trimmed) { setFormError('请输入待办名称。'); return; }
    if (mode === 'once' && (remindAt === undefined || !Number.isFinite(remindAt) ||
        (remindAt <= Date.now() && reminder !== dateInputValue(editing?.remindAt)))) {
      setFormError('请选择未来的提醒时间。');
      return;
    }
    if (dailyTimes && (!dailyTimes.length || dailyTimes.length !== daily.length)) {
      setFormError('请填写提醒时间，每个时间只需添加一次。');
      return;
    }
    setBusy(true);
    try {
      const done = !repeats && (editing?.done ?? false);
      const multiple = !editing && mode === 'once' && extraDays.length;
      const result = multiple ? await saveSchedule({ title: trimmed, steps: subtasks,
        dates: [remindAt!, ...extraDays.map(date => new Date(date + 'T' + reminder.slice(11)).getTime())] })
        : await savePersonalTodo({ id: editing?.id, title: trimmed, remindAt, dailyTimes, done, repeat,
        subtasks: subtasks.length ? subtasks : undefined, subtaskDay: editedDay });
      setLocal(result.todos);
      setNotice(result.notice || '已保存待办。');
      if (supportsTodoReminders()) void todoReminderStatus().then(setReminderStatus).catch(() => undefined);
      const saved = result.todos.find(todo => todo.id === result.id);
      onFilter(saved && personalTodoDone(saved, localTodoDay()) ? 'done' : 'pending');
      editor.current?.close();
    } catch {
      setFormError(extraDays.length && mode === 'once' ? '请核对每个日期，确保不重复且尚未到点，再尝试保存。' : '暂时无法保存待办，请重试。');
    } finally { setBusy(false); }
  }

  async function toggleTodo(todo: PersonalTodo) {
    if (busy) return;
    setBusy(true);
    setLocalError('');
    try {
      const result = await savePersonalTodo({ ...todo, done: !todo.done });
      if (!todo.done) showCompletion(todo.id);
      setLocal(result.todos);
      setNotice(result.notice || (todo.done ? '已恢复待办。' : '已完成。'));
    } catch {
      setLocalError('暂时无法更新待办，请重试。');
    } finally { setBusy(false); }
  }

  async function toggleDailyTime(todo: PersonalTodo, time: string, done: boolean) {
    if (busy) return;
    setBusy(true);
    setLocalError('');
    try {
      const result = await setDailyTodoCompleted(todo.id, time, done, day);
      setLocal(result.todos);
      const saved = result.todos.find(item => item.id === todo.id);
      if (done && saved && personalTodoDone(saved, day)) showCompletion(todo.id);
      setNotice(result.notice || (done ? (saved && personalTodoDone(saved, day) ? '今天的提醒已全部完成，下个提醒日会自动重置。' : `${time} 已完成。`) : `已撤销 ${time} 的完成记录。`));
    } catch (error) {
      setDay(localTodoDay());
      setLocalError(error instanceof Error ? error.message : '暂时无法更新待办，请重试。');
    } finally { setBusy(false); }
  }

  async function toggleStep(id: number, index: number) {
    if (busy) return;
    setBusy(true);
    setLocalError('');
    try { setLocal(await toggleTodoStep(id, index, day)); }
    catch { setLocalError('未能更新子任务，请重新打开待办。'); }
    finally { setBusy(false); }
  }

  async function updateMail(todo: MailTodo) {
    if (!canLoadMail || !mailConfig || mailBusy) return;
    setMailBusy(todo.id);
    const operation = todo.state === 'done' ? 'reopen' : todo.state === 'review' ? 'add' : 'complete';
    try {
      await deviceRequest(mailConfig, `mail/${todo.id}/action`, { operation });
      await loadMail();
      setNotice(operation === 'complete' ? '已完成。' : '已移到待处理。');
    } catch (failure) {
      setMailError(failure instanceof Error ? failure.message : '暂时无法更新邮件待办。');
    } finally { setMailBusy(undefined); }
  }

  function confirmDelete(target: DeleteTarget) {
    setDeleting({ ...target, requestId: ++deleteRequest.current });
  }

  function row(id: string, target: DeleteTarget | undefined, content: ReactNode) {
    return <li key={id} data-todo-row={id} data-finishing={filter === 'pending' && target?.kind === 'personal' && target.todo.id === finishing || undefined}>{target
      ? <SwipeActions id={id} open={swiped === id} onChange={setSwiped}
        actions={[{ label: '删除', tone: 'delete', icon: <TrashIcon />, onSelect: () => confirmDelete(target) }]}>{content}</SwipeActions>
      : content}</li>;
  }

  async function removeTodo(target: DeleteTarget) {
    if (target.kind === 'personal') {
      const result = await savePersonalTodo(target.todo, true);
      setLocal(result.todos);
      setNotice(result.notice || '已删除待办。');
      editor.current?.close();
      return;
    }
    if (!canLoadMail || !mailConfig) throw new Error('请连接电脑后再移除邮件待办。');
    await deviceRequest(mailConfig, `mail/${target.todo.id}/action`, { operation: 'dismiss' });
    setMail(current => current?.filter(todo => todo.id !== target.todo.id));
    setNotice('已从待办移除。');
    void loadMail();
  }

  const personalRows = local?.filter(todo => filter === (personalTodoDone(todo, day) ? 'done' : 'pending')
    || (filter === 'pending' && todo.id === finishing)) ?? [];
  const groups = filter === 'pending' ? todoAgenda(personalRows, day)
    : personalRows.length ? [{ key: 'done', label: '已完成', todos: personalRows }] : [];
  const waitingForLocal = useInitialSectionWait(!local && !localError && filter !== 'review');
  const waitingForMail = !!mailConfig && canLoadMail && !mail && !mailError;
  const mailRows = mail?.filter(todo => todo.state === filter) ?? [];
  const reviewCount = mail?.filter(todo => todo.state === 'review').length ?? 0;
  return <main className="app-screen computer-screen todo-screen" data-computer-transition="push">
    <header className="top-bar computer-top-bar">
      <button type="button" className="nav-icon-button" aria-label="返回工作台" onClick={onBack}><ArrowLeftIcon /></button>
      <h1>待办</h1>
      <button className="primary-button dock-new todo-add" type="button" disabled={!local || busy} onClick={() => openEditor()}>
        <PlusIcon aria-hidden="true" />新增
      </button>
    </header>
    <div className="computer-scroll todo-scroll" ref={list}>
      <div className="segmented-controls todo-filters" role="group" aria-label="筛选待办"
        data-selected={filters.findIndex(([state]) => state === filter)}>
        {filters.map(([state, label]) => <button key={state} type="button" aria-pressed={filter === state}
          onClick={() => { setFinishing(undefined); onFilter(state); setSwiped(null); setNotice(''); }}>
          {label}{state === 'review' && reviewCount > 0 && <small>{reviewCount}</small>}
        </button>)}
      </div>
      {filter === 'pending' && local && <TodoWeek todos={local} today={day} onOpen={openEditor} busy={busy} setBusy={setBusy}
        onSaved={(todos, message) => { setLocal(todos); setNotice(message); }} />}
      {filter === 'review' && <p className="todo-filter-note">邮件 AI 提取的建议，加入后会出现在待处理。</p>}
      {notice && <p role="status" className="computer-feedback">{notice}</p>}
      {needsPermission && local?.some(todo => !todo.done && (todo.dailyTimes?.length || (todo.remindAt ?? 0) > Date.now()))
        ? reminderSettings : null}
      {filter !== 'review' && reminderStatus?.exact && !reminderStatus.clockMode && reminderStatus.display &&
        local?.some(todo => !todo.done && (todo.dailyTimes?.length || (todo.remindAt ?? 0) > Date.now())) &&
        <button type="button" className="dock-link" onClick={async () => {
          try {
            setReminderStatus(await setTodoClockMode(true));
            setNotice('已开启系统闹钟模式。可在「通知设置 → 通知自检」中关闭或试发提醒。');
          } catch { setNotice('无法切换，请检查精确定时权限。'); }
        }}>锁屏提醒延迟？开启系统闹钟模式<ChevronRightIcon /></button>}
      {localError && <p role="alert" className="computer-feedback" data-tone="error">{localError}</p>}
      {groups.map(group => <section className="dock-group" key={group.key} aria-label={`个人待办 · ${group.label}`}>
        <h2 className="todo-date-group" data-overdue={group.key === 'overdue' || undefined}>{group.label} <small>{group.todos.length}</small></h2>
        <ul className="dock-list todo-list">
          {group.todos.map(todo => {
            const times = todo.dailyTimes;
            const completed = dailyCompletedTimes(todo, day);
            const scheduled = !times?.length || occursOn(todo.repeat, new Date(day + 'T12:00:00'));
            const next = !scheduled && nextTodoDay(todo.repeat, day);
            const checklist = todoSteps(todo, day);
            return row(String(todo.id), { kind: 'personal', todo }, <div>
              <div className="todo-row" id={`todo-${todo.id}`} data-done={personalTodoDone(todo, day)}
                data-highlighted={target === todo.id || undefined}>
            {times?.length ? <span className="todo-repeat" aria-hidden="true"><UpdateIcon /></span>
              : <button className="todo-check" type="button" disabled={busy} aria-label={`${todo.done ? '恢复' : '完成'} ${todo.title}`}
                onClick={() => void toggleTodo(todo)}><span>{todo.done && <CheckIcon aria-hidden="true" />}</span></button>}
            <button className="todo-title" type="button" disabled={busy} onClick={() => openEditor(todo)}>
              <span><strong>{todo.title}</strong>
                {times?.length ? <small>{repeatLabel(todo.repeat)} · {next
                  ? `${next.getMonth() + 1}/${next.getDate()} ${times.join('、')}`
                  : `今天已完成 ${completed.length}/${times.length}`}</small>
                  : todo.remindAt && !todo.done && <small>单次提醒 · {dateFormat.format(todo.remindAt)}</small>}
              </span><ChevronRightIcon aria-hidden="true" />
            </button>
              </div>
              {todo.noteId && onOpenNote && <button type="button" className="dock-link todo-source-link"
                onClick={() => todo.noteId && onOpenNote(todo.noteId)}>回到原笔记</button>}
              {todo.source && <button type="button" className="dock-link todo-source-link"
                disabled={!canOpenSource?.(todo.source)}
                onClick={() => todo.source && onOpenSource?.(todo.source)}>
                {canOpenSource?.(todo.source) ? '回到对话原文' : '原对话暂不可用'}
              </button>}
              {scheduled && times?.length ? <div className="todo-daily-checks" role="group" aria-label={`${todo.title}今天的提醒`}>
                {times.map(time => {
                  const checked = completed.includes(time);
                  return <button key={time} className="todo-daily-check" type="button" disabled={busy} aria-pressed={checked}
                    aria-label={`${todo.title} ${time}`} onClick={() => void toggleDailyTime(todo, time, !checked)}>
                    <span>{checked && <CheckIcon aria-hidden="true" />}</span><time>{time}</time>
                  </button>;
                })}
              </div> : null}
              {!!checklist.length && <details className="todo-checklist">
                <summary>子任务 {checklist.filter(step => step.done).length}/{checklist.length}</summary>
                {!scheduled && <small>可在提醒当天勾选</small>}
                {checklist.map((step, i) => <label key={i}>
                  <input type="checkbox" checked={step.done} disabled={busy || !scheduled} onChange={() => void toggleStep(todo.id, i)} />
                  <span>{step.title}</span>
                </label>)}
              </details>}
            </div>);
          })}
        </ul>
      </section>)}
      {waitingForLocal && <p className="dock-empty" role="status">正在读取本机待办…</p>}
      {mailConfig && !waitingForLocal && <section className="dock-group" aria-label="邮件待办">
        <div className="dock-section-heading"><h2>邮件待办</h2>
          {canLoadMail && mailError && <button className="dock-link" type="button" onClick={() => void loadMail()}>重试</button>}
        </div>
        {!canLoadMail && <p role="status" className="dock-empty">连接电脑后同步邮件待办。</p>}
        {canLoadMail && mailError && <p role="alert" className="computer-feedback" data-tone="error">{mailError}</p>}
        {waitingForMail && <p role="status" className="dock-empty">正在读取邮件待办…</p>}
        {mailRows.length > 0 && <ul className="dock-list todo-list">
          {mailRows.map(todo => row(todo.id, canLoadMail && !mailBusy ? { kind: 'mail', todo } : undefined,
            <div className="todo-row" data-done={todo.state === 'done'}>
            <button className="todo-check" type="button" disabled={!canLoadMail || !!mailBusy}
              aria-label={`${todo.state === 'review' ? '加入待办' : todo.state === 'done' ? '恢复' : '完成'} ${todo.title}`}
              aria-busy={mailBusy === todo.id} onClick={() => void updateMail(todo)}>
              <span>{todo.state === 'done' ? <CheckIcon aria-hidden="true" /> : todo.state === 'review' ? <PlusIcon aria-hidden="true" /> : null}</span>
            </button>
            <button className="todo-title" type="button" onClick={() => onOpenMail(todo.id)} disabled={!canLoadMail}>
              <span><strong>{todo.title}</strong><small><MailIcon aria-hidden="true" /> {todo.mailbox === 'qq' ? 'QQ 邮箱' : '学校邮箱'}
                {todo.deadline && ` · ${todo.deadline}`}{todo.remindAt && todo.remindAt > Date.now() && ` · 单次提醒 ${dateFormat.format(todo.remindAt)}`}</small>
              </span><ChevronRightIcon aria-hidden="true" />
            </button>
          </div>))}
        </ul>}
        {canLoadMail && mail && !mailError && !mailRows.length && <p className="dock-empty todo-mail-empty">
          {(filter === 'review' || !!personalRows.length) && <PersonalArt kind="mail" />}这里还没有邮件待办</p>}
      </section>}
      {local && !waitingForMail && !personalRows.length && !mailRows.length && filter !== 'review' && <div className="todo-empty">
        <PersonalArt kind="checklist" />
        <span className="dock-row-icon"><ClipboardIcon aria-hidden="true" /></span>
        <h2>{filter === 'done' ? '还没有已完成的待办' : '还没有个人待办'}</h2>
        {filter === 'pending' && <button className="secondary-button" type="button" disabled={busy} onClick={() => openEditor()}>添加待办</button>}
      </div>}
    </div>
    <AssistantSettingsSheet dialogRef={editor} titleId={editorTitle} title={editing ? '编辑待办' : '新增待办'} closeLabel="关闭待办编辑"
      onClosed={() => undefined} locked={busy} dirty={dirty}>
      <form className="todo-editor" inert={busy} onChange={() => setFormError('')} onSubmit={event => void save(event)}>
        <label>待办名称<input type="text" disabled={busy} value={title} placeholder={supportsTodoReminders() ? "如 明天下午三点取快递" : "例如：吃药"} maxLength={160} required autoFocus
          enterKeyHint="done" onChange={event => setTitle(event.target.value)} /></label>
        {supportsTodoReminders() && <div className="todo-reminder-fields">
          {!editing && mode === 'none' && suggestion && ignored !== suggestion.source && <div className="todo-quick-time">
            <small>从「{suggestion.source}」{suggestion.defaultTime ? '建议' : '识别'} · 本机时间 {suggestion.time.replace('T', ' ')}</small>
            <div>
              <button type="button" className="secondary-button" onClick={() => {
                setReminder(suggestion.time); setPreset(suggestion.time); setMode('once'); setFormError('');
              }}>设为单次提醒</button>
              <button type="button" className="dock-link" onClick={() => ignore(suggestion.source)}>忽略</button>
            </div>
          </div>}
          {mode === 'once' && !!preset && reminder === preset && <div className="todo-quick-time">
            <div><small role="status">保存后才会提醒</small>
              <button type="button" className="dock-link" onClick={() => {
                setMode('none'); setReminder(''); setPreset(''); ignore(suggestion?.source ?? ''); setFormError('');
              }}>撤销提醒</button>
            </div>
          </div>}
          <div className="todo-repeat-grid" role="group" aria-label="提醒频率">
            {reminderModes.map(([value, label]) => <button key={value} type="button" aria-pressed={mode === value}
              onClick={() => { setMode(value); setPreset(''); setFormError(''); }}>{label}</button>)}
          </div>
          {mode === 'once' && <label>提醒时间<input type="datetime-local" value={reminder}
            onChange={event => { setPreset(''); setReminder(event.target.value); }} /></label>}
          {!editing && mode === 'once' && !!reminder && <div className="todo-more-days">
            {extraDays.map((date, i) => <label key={i}>另一天
              <input aria-label={'额外日期 ' + (i+1)} type="date" value={date} min={day}
                onChange={e => setExtraDays(extraDays.map((d, j) => i === j ? e.target.value : d))} />
              <button type="button" className="dock-link" onClick={() => setExtraDays(extraDays.filter((_, j) => i !== j))}>移除</button>
            </label>)}
            <button className="dock-link" type="button" onClick={() => setExtraDays([...extraDays, ''])}>＋ 添加日期</button>
            {!!extraDays.length && <small>每天 {reminder.slice(11)} 提醒，每个日期保存为独立待办。</small>}
          </div>}
          {mode === 'weekdays' && <p className="todo-filter-note">周一至周五提醒，不按法定节假日调休。</p>}
          {mode === 'weekly' && <div className="todo-weekdays" role="group" aria-label="每周提醒日期">
            {weekdayNames.map((name, index) => {
              const weekday = index + 1;
              const selected = weekdays.includes(weekday);
              return <button key={weekday} type="button" aria-pressed={selected} aria-label={'周' + name}
                onClick={() => setWeekdays(selected ? weekdays.filter(n => n !== weekday) : [...weekdays, weekday].sort())}>{name}</button>;
            })}
          </div>}
          {mode === 'monthly' && <>
            <label className="todo-month-day">每月提醒日期
              <select value={monthDay} onChange={e => setMonthDay(Number(e.target.value))}>
                {Array.from({ length: 31 }, (_, index) => <option key={index} value={index + 1}>{index + 1} 日</option>)}
              </select>
            </label>
            {monthDay >= 29 && <p className="todo-filter-note">当月没有这一天时，在当月最后一天提醒。</p>}
          </>}
          {repeats && <>
            {daily.map((time, index) => <div className="todo-daily-time" key={index}>
              <label>第 {index + 1} 个时间<input type="time" value={time}
                onChange={event => setDaily(daily.map((current, slot) => slot === index ? event.target.value : current))} /></label>
              {daily.length > 1 && <button className="nav-icon-button todo-delete" type="button" aria-label={`移除第 ${index + 1} 个时间`}
                onClick={() => setDaily(daily.filter((_, slot) => slot !== index))}><TrashIcon aria-hidden="true" /></button>}
            </div>)}
            {daily.length < maxDailyReminderTimes && <button className="dock-link" type="button" onClick={() => setDaily([...daily, ''])}>
              <PlusIcon aria-hidden="true" />添加时间</button>}
          </>}
          {mode !== 'none' && reminderSettings}
        </div>}
        {!!steps.length && <div className="todo-step-editor">
          <strong>子任务清单</strong>
          <p className="todo-filter-note">子任务独立勾选，不会自动完成待办或取消提醒。{repeats && '每个提醒日重新开始。'}</p>
          {steps.map((step, i) => <div key={i}>
            <input type="text" value={step.title} placeholder={'子任务 ' + (i + 1)} aria-label={'子任务 ' + (i + 1)} maxLength={160}
              onChange={e => setSteps(steps.map((value, j) => i === j ? { ...value, title: e.target.value } : value))} />
            <button type="button" className="nav-icon-button todo-delete" aria-label={'移除子任务 ' + (i + 1)}
              onClick={() => setSteps(steps.filter((_, j) => i !== j))}><TrashIcon aria-hidden="true" /></button>
          </div>)}
        </div>}
        {steps.length < maxTodoSteps && <button type="button" className="dock-link" onClick={() => setSteps([...steps, { title: '', done: false }])}>
          <PlusIcon />添加子任务</button>}
        {formError && <p className="computer-feedback" data-tone="error" role="alert">{formError}</p>}
        <div className="todo-editor-actions">
          {editing && <button className="secondary-button todo-delete" type="button" disabled={busy} onClick={() => confirmDelete({ kind: 'personal', todo: editing })}>
            <TrashIcon aria-hidden="true" />删除
          </button>}
          <button className="primary-button" type="submit" disabled={busy || !title.trim()}>{busy ? '正在保存…' : '保存待办'}</button>
        </div>
      </form>
    </AssistantSettingsSheet>
    {deleting && <ConfirmationDialog key={deleting.requestId} title="删除这条待办？" icon={<TrashIcon />} tone="danger" confirmLabel="删除待办"
      onClose={() => setDeleting(current => current?.requestId === deleting.requestId ? undefined : current)}
      onConfirm={() => removeTodo(deleting)}>
      <p>{deleting.todo.title}</p>
      {deleting.kind === 'mail' ? <p>原邮件仍可在收件箱查看。</p>
        : deleting.todo.dailyTimes?.length ? <p>删除后，这条待办的所有重复提醒都会停止。</p> : null}
    </ConfirmationDialog>}
  </main>;
}
