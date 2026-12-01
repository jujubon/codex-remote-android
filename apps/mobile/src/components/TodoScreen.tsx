import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { MailTodo } from '@codex-mobile/protocol';
import type { RemoteConfig } from '../lib/configStore';
import { deviceRequest } from '../lib/deviceTools';
import { loadPersonalTodos, savePersonalTodo, supportsTodoReminders, type PersonalTodo } from '../lib/personalTodos';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { ConfirmationDialog } from './ConfirmationDialog';
import { ArrowLeftIcon, CheckIcon, ChevronRightIcon, ClipboardIcon, MailIcon, PlusIcon, TrashIcon } from './Icons';

const filters = [
  ['pending', '待处理'], ['review', '待确认'], ['done', '已完成'],
] as const;
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function dateInputValue(at?: number) {
  if (!at) return '';
  const date = new Date(at);
  return new Date(at - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function TodoScreen({ mailConfig, canLoadMail, mailRevision, target, filter, onFilter, onBack, onOpenMail }: {
  mailConfig?: RemoteConfig; canLoadMail: boolean; mailRevision: number; target?: number;
  filter: MailTodo['state']; onFilter: (filter: MailTodo['state']) => void;
  onBack: () => void; onOpenMail: (id: string) => void;
}) {
  const [local, setLocal] = useState<PersonalTodo[]>();
  const [mail, setMail] = useState<MailTodo[]>();
  const [localError, setLocalError] = useState('');
  const [mailError, setMailError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [mailBusy, setMailBusy] = useState<string>();
  const [editing, setEditing] = useState<PersonalTodo>();
  const [deleting, setDeleting] = useState<PersonalTodo>();
  const [title, setTitle] = useState('');
  const [reminder, setReminder] = useState('');
  const [formError, setFormError] = useState('');
  const editor = useRef<HTMLDialogElement>(null);
  const editorTitle = useId();
  const request = useRef(0);

  useEffect(() => {
    let current = true;
    void loadPersonalTodos().then(todos => { if (current) setLocal(todos); })
      .catch(() => { if (current) setLocalError('暂时无法读取本机待办。'); });
    return () => { current = false; };
  }, []);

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
    setEditing(todo);
    setTitle(todo?.title ?? '');
    setReminder(dateInputValue(todo?.remindAt));
    setFormError('');
    editor.current?.showModal();
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const trimmed = title.trim();
    const remindAt = reminder ? new Date(reminder).getTime() : undefined;
    if (!trimmed) { setFormError('请输入待办名称。'); return; }
    if (remindAt !== undefined && (!Number.isFinite(remindAt) || (remindAt <= Date.now() && reminder !== dateInputValue(editing?.remindAt)))) {
      setFormError('请选择未来的提醒时间。');
      return;
    }
    setBusy(true);
    try {
      const result = await savePersonalTodo({ id: editing?.id, title: trimmed, remindAt, done: editing?.done ?? false });
      setLocal(result.todos);
      setNotice(result.notice || '已保存待办。');
      onFilter(editing?.done ? 'done' : 'pending');
      editor.current?.close();
    } catch {
      setFormError('暂时无法保存待办，请重试。');
    } finally { setBusy(false); }
  }

  async function toggleTodo(todo: PersonalTodo) {
    if (busy) return;
    setBusy(true);
    setLocalError('');
    try {
      const result = await savePersonalTodo({ ...todo, done: !todo.done });
      setLocal(result.todos);
      setNotice(result.notice || (todo.done ? '已恢复待办。' : '已完成。'));
    } catch {
      setLocalError('暂时无法更新待办，请重试。');
    } finally { setBusy(false); }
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

  const personalRows = local?.filter(todo => filter === (todo.done ? 'done' : 'pending')) ?? [];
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
    <div className="computer-scroll todo-scroll">
      <div className="segmented-controls todo-filters" role="group" aria-label="筛选待办"
        data-selected={filters.findIndex(([state]) => state === filter)}>
        {filters.map(([state, label]) => <button key={state} type="button" aria-pressed={filter === state}
          onClick={() => { onFilter(state); setNotice(''); }}>
          {label}{state === 'review' && reviewCount > 0 && <small>{reviewCount}</small>}
        </button>)}
      </div>
      {notice && <p role="status" className="computer-feedback">{notice}</p>}
      {localError && <p role="alert" className="computer-feedback" data-tone="error">{localError}</p>}
      {personalRows.length > 0 && <section className="dock-group" aria-label="个人待办">
        <h2>个人待办</h2>
        <ul className="dock-list todo-list">
          {personalRows.map(todo => <li key={todo.id} className="todo-row" id={`todo-${todo.id}`} data-done={todo.done}
            data-highlighted={target === todo.id || undefined}>
            <button className="todo-check" type="button" disabled={busy} aria-label={`${todo.done ? '恢复' : '完成'} ${todo.title}`}
              onClick={() => void toggleTodo(todo)}><span>{todo.done && <CheckIcon aria-hidden="true" />}</span></button>
            <button className="todo-title" type="button" disabled={busy} onClick={() => openEditor(todo)}>
              <span><strong>{todo.title}</strong>
                {todo.remindAt && !todo.done && <small>提醒 · {dateFormat.format(todo.remindAt)}</small>}
              </span><ChevronRightIcon aria-hidden="true" />
            </button>
          </li>)}
        </ul>
      </section>}
      {mailConfig && <section className="dock-group" aria-label="邮件待办">
        <div className="dock-section-heading"><h2>邮件待办</h2>
          {canLoadMail && mailError && <button className="dock-link" type="button" onClick={() => void loadMail()}>重试</button>}
        </div>
        {!canLoadMail && <p role="status" className="dock-empty">连接电脑后同步邮件待办。</p>}
        {canLoadMail && mailError && <p role="alert" className="computer-feedback" data-tone="error">{mailError}</p>}
        {canLoadMail && !mail && !mailError && <p role="status" className="dock-empty">正在读取邮件待办…</p>}
        {mailRows.length > 0 && <ul className="dock-list todo-list">
          {mailRows.map(todo => <li key={todo.id} className="todo-row" data-done={todo.state === 'done'}>
            <button className="todo-check" type="button" disabled={!canLoadMail || !!mailBusy}
              aria-label={`${todo.state === 'review' ? '加入待办' : todo.state === 'done' ? '恢复' : '完成'} ${todo.title}`}
              aria-busy={mailBusy === todo.id} onClick={() => void updateMail(todo)}>
              <span>{todo.state === 'done' ? <CheckIcon aria-hidden="true" /> : todo.state === 'review' ? <PlusIcon aria-hidden="true" /> : null}</span>
            </button>
            <button className="todo-title" type="button" onClick={() => onOpenMail(todo.id)} disabled={!canLoadMail}>
              <span><strong>{todo.title}</strong><small><MailIcon aria-hidden="true" /> {todo.mailbox === 'qq' ? 'QQ 邮箱' : '学校邮箱'}
                {todo.deadline && ` · ${todo.deadline}`}{todo.remindAt && todo.remindAt > Date.now() && ` · ${dateFormat.format(todo.remindAt)} 提醒`}</small>
              </span><ChevronRightIcon aria-hidden="true" />
            </button>
          </li>)}
        </ul>}
        {canLoadMail && mail && !mailError && !mailRows.length && <p className="dock-empty">这里还没有邮件待办</p>}
      </section>}
      {local && !personalRows.length && !mailRows.length && filter !== 'review' && <div className="todo-empty">
        <span className="dock-row-icon"><ClipboardIcon aria-hidden="true" /></span>
        <h2>{filter === 'done' ? '还没有已完成的待办' : '还没有个人待办'}</h2>
        {filter === 'pending' && <button className="secondary-button" type="button" disabled={busy} onClick={() => openEditor()}>添加待办</button>}
      </div>}
      {filter === 'review' && !mailConfig && <p className="dock-empty">邮件里的 AI 建议会出现在这里。</p>}
    </div>
    <AssistantSettingsSheet dialogRef={editor} titleId={editorTitle} title={editing ? '编辑待办' : '新增待办'} closeLabel="关闭待办编辑"
      onClosed={() => undefined} locked={busy}>
      <form className="todo-editor" onSubmit={event => void save(event)}>
        <label>待办名称<input type="text" value={title} placeholder="例如：吃药" maxLength={160} required autoFocus
          enterKeyHint="done" onChange={event => setTitle(event.target.value)} /></label>
        {supportsTodoReminders() && <label>提醒时间 <small>可选</small><input type="datetime-local" value={reminder}
          onChange={event => setReminder(event.target.value)} /></label>}
        {reminder && supportsTodoReminders() && <button className="dock-link" type="button" onClick={() => setReminder('')}>移除提醒</button>}
        {formError && <p className="computer-feedback" data-tone="error" role="alert">{formError}</p>}
        <div className="todo-editor-actions">
          {editing && <button className="secondary-button todo-delete" type="button" disabled={busy} onClick={() => setDeleting(editing)}>
            <TrashIcon aria-hidden="true" />删除
          </button>}
          <button className="primary-button" type="submit" disabled={busy || !title.trim()}>{busy ? '正在保存…' : '保存待办'}</button>
        </div>
      </form>
    </AssistantSettingsSheet>
    {deleting && <ConfirmationDialog title="删除这条待办？" icon={<TrashIcon />} tone="danger" confirmLabel="删除待办"
      onClose={() => setDeleting(undefined)} onConfirm={async () => {
        const result = await savePersonalTodo(deleting, true);
        setLocal(result.todos);
        setNotice(result.notice || '已删除待办。');
        editor.current?.close();
      }}><p>{deleting.title}</p></ConfirmationDialog>}
  </main>;
}
