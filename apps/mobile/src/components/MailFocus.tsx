import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MailTodo } from '@codex-mobile/protocol';
import type { RemoteConfig } from '../lib/configStore';
import { deviceRequest } from '../lib/deviceTools';
import { localDateTime, mailDeadline, todayReplies, tomorrowMorning } from '../lib/mailPriority';
import { saveMailReminder } from '../lib/mailReminder';
import { supportsTodoReminders } from '../lib/personalTodos';
import { BellIcon, ChevronRightIcon } from './Icons';
import './mail-focus.css';

export function MailReplyDigest({ endpoint, snapshot, now, onOpen }: {
  endpoint: RemoteConfig; snapshot: object; now: Date; onOpen: (id: string) => void;
}) {
  const [tasks, setTasks] = useState<MailTodo[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void deviceRequest<MailTodo[]>(endpoint, 'mail/tasks').then(next => {
      if (active) { setTasks(next); setFailed(false); }
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [endpoint, snapshot]);
  const replies = useMemo(() => todayReplies(tasks ?? [], now), [tasks, now]);
  if (failed || !tasks) return <div className="mail-digest mail-digest-status" role="status">
    {failed ? '今日待回复暂时无法汇总' : '今日待回复 · 读取中…'}
  </div>;
  return <details className="mail-detail-disclosure mail-digest">
    <summary>今日待回复 · {replies.length} 封<span>全部邮箱</span><ChevronRightIcon aria-hidden="true" /></summary>
    <p>仅列出今天收到或提示今天截止、且写明回复的未完成待办。请在邮箱核对是否已回复。</p>
    {replies.map(({ task, due }) => <button type="button" key={task.id} onClick={() => onOpen(task.id)}>
      <small>{task.mailbox === 'qq' ? 'QQ 邮箱' : '学校邮箱'} · {due ? '提示今日截止' : '今日收到'}</small>
      <span>{task.title}</span>
    </button>)}
  </details>;
}

export function MailPersonalReminder({ mail, onDirty, onBusy }: {
  mail: { subject: string; body: string };
  onDirty?: (dirty: boolean) => void;
  onBusy?: (busy: boolean) => void;
}) {
  const supported = supportsTodoReminders();
  const initialTitle = ('处理邮件 · ' + (mail.subject.trim() || '无主题')).slice(0, 160);
  const [title, setTitle] = useState(initialTitle);
  const [time, setTime] = useState('');
  const [mode, setMode] = useState<'none' | 'later' | 'tomorrow' | 'custom'>('none');
  const remind = mode !== 'none';
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const saving = useRef(false);
  const dirty = !notice && (title !== initialTitle || remind);
  useLayoutEffect(() => {
    onBusy?.(busy);
    return () => onBusy?.(false);
  }, [busy, onBusy]);
  useLayoutEffect(() => {
    onDirty?.(dirty);
    return () => onDirty?.(false);
  }, [dirty, onDirty]);
  const evidence = useMemo(() => mailDeadline(mail.body, '原文') ?? mailDeadline(mail.subject, '主题'), [mail.body, mail.subject]);

  async function save() {
    if (saving.current || !title.trim()) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await saveMailReminder(title, remind ? time : undefined);
      if (result.error) setError(result.error);
      else setNotice(result.notice ?? '');
    } catch { setError('暂时无法保存，请在个人待办中核对后重试。'); }
    finally { setBusy(false); saving.current = false; }
  }

  return <section className="mail-personal-reminder" aria-label="邮件个人待办">
    {evidence && <small>截止线索 · {evidence.source}「{evidence.text}」</small>}
    {notice ? <p role="status">{notice}</p> : <details className="mail-detail-disclosure">
      <summary><BellIcon aria-hidden="true" />{supported ? '稍后提醒 · 添加个人待办' : '添加个人待办'}<ChevronRightIcon aria-hidden="true" /></summary>
      <div className="mail-reminder-fields">
        <label>待办名称<input maxLength={160} disabled={busy} value={title} onChange={event => { setTitle(event.target.value); setError(''); }} /></label>
        {supported && <>
          <div role="group" aria-label="提醒时间">
            <button type="button" disabled={busy} aria-pressed={!remind} onClick={() => { setMode('none'); setError(''); }}>不提醒</button>
            <button type="button" disabled={busy} aria-pressed={mode === 'later'}
              onClick={() => { setTime(localDateTime(new Date(Date.now() + 60 * 60_000))); setMode('later'); setError(''); }}>1 小时后</button>
            <button type="button" disabled={busy} aria-pressed={mode === 'tomorrow'} onClick={() => { setTime(tomorrowMorning(new Date())); setMode('tomorrow'); setError(''); }}>明早 9 点</button>
            <button type="button" disabled={busy} aria-pressed={mode === 'custom'} onClick={() => { setMode('custom'); setError(''); }}>自定时间</button>
          </div>
          {remind && <label>手机本地时间<input type="datetime-local" disabled={busy} value={time}
            onChange={event => { setTime(event.target.value); setMode('custom'); setError(''); }} /></label>}
        </>}
        <small>只保存到本机个人待办，邮件状态不变。{remind && '通知可能显示待办名称。'}</small>
        {error && <p role="alert">{error}</p>}
        <button className="primary-button" type="button" disabled={busy || !title.trim() || (remind && !time)}
          onClick={() => void save()}>{busy ? '保存中…' : '保存到个人待办'}</button>
      </div>
    </details>}
  </section>;
}
