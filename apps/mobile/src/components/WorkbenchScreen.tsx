import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { MailTodo } from '@codex-mobile/protocol';
import type { Assistant, ConnectionPhase, RemoteThread } from '../types/protocol';
import type { AttentionTarget } from '../lib/attention';
import { loadTraining } from '../lib/trainingStore';
import { duePersonalTodo, loadPersonalTodos, localTodoDay, personalTodoDone, type PersonalTodo } from '../lib/personalTodos';
import { nextTrainingPart, trainingPartLabel } from '../lib/training';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { ConnectionStatus } from './ConnectionStatus';
import { DisclosurePanel } from './DisclosurePanel';
import { AlertIcon, ChatIcon, ChevronRightIcon, ClipboardIcon, DumbbellIcon, EditIcon, MailIcon, PlusIcon, SettingsIcon } from './Icons';
import type { CopilotOverview } from './CopilotScreen';

type Quota = { percent?: number; weeklyPercent?: number; label?: string; unlimited?: boolean; panel: ReactNode; refresh?: () => void };
type MailSummary = { configured: boolean; recent: number; pending: number };

const assistants = { codex: 'Codex', antigravity: 'Antigravity', copilot: 'Copilot' };

function taskTitle(thread: Pick<RemoteThread, 'title' | 'preview'>): string {
  const title = thread.title.trim() || thread.preview.trim();
  // Unnamed conversations can use the entire first prompt as their title.
  const excerpt = title.match(/^.{1,64}/u)?.[0];
  if (!excerpt) return '未命名对话';
  return excerpt.length === title.length ? excerpt : `${excerpt.trimEnd()}…`;
}

export function WorkbenchScreen({ phase, detail, threads, attention, quotas, canCreate, mail, mailTasks, copilotThreads, scrollPosition, onSettings, onReconnect,
  onNew, onThread, onCopilot, onAssistant, onTraining, onMail, onTodos, onNotes, onConnection, codexReady }: {
  phase: ConnectionPhase;
  codexReady: boolean;
  detail: string;
  threads: RemoteThread[];
  attention: Record<string, AttentionTarget>;
  quotas: Record<Assistant, Quota> & { copilot?: Quota };
  canCreate: boolean;
  mail?: MailSummary;
  mailTasks?: MailTodo[];
  copilotThreads?: CopilotOverview['threads'];
  scrollPosition: RefObject<number>;
  onSettings: () => void;
  onReconnect: () => void;
  onNew: () => void;
  onThread: (id: string, target?: AttentionTarget) => void;
  onCopilot: (id: string) => void;
  onAssistant: () => void;
  onTraining: () => void;
  onMail?: (id?: string) => void;
  onTodos: (id?: number) => void;
  onNotes?: () => void;
  onConnection?: () => void;
}) {
  const quotaSheet = useRef<HTMLDialogElement>(null);
  const quotaTitleId = useId();
  const pendingId = useId();
  const [quotaAssistant, setQuotaAssistant] = useState<keyof typeof assistants>('codex');
  const [quotaOpen, setQuotaOpen] = useState(false);
  const [showPending, setShowPending] = useState(false);
  const [training, setTraining] = useState<Awaited<ReturnType<typeof loadTraining>>>();
  const [now, setNow] = useState(() => new Date());
  const day = localTodoDay(now);
  const [personalTodos, setPersonalTodos] = useState<PersonalTodo[]>([]);
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = scrollPosition.current;
  }, [scrollPosition]);
  useEffect(() => {
    let mounted = true;
    let timer = 0;
    function syncClock() {
      const now = new Date();
      setNow(now);
      window.clearTimeout(timer);
      timer = window.setTimeout(syncClock, 60_000 - now.getTime() % 60_000);
    }
    syncClock();
    document.addEventListener('visibilitychange', syncClock);
    void loadTraining().then(data => { if (mounted) setTraining(data); }).catch(() => undefined);
    function refreshTodos() {
      if (document.hidden) return;
      void loadPersonalTodos().then(todos => { if (mounted) setPersonalTodos(todos); }).catch(() => undefined);
    }
    refreshTodos();
    document.addEventListener('visibilitychange', refreshTodos);
    return () => {
      mounted = false;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', syncClock);
      document.removeEventListener('visibilitychange', refreshTodos);
    };
  }, []);

  const { pending, recent } = useMemo(() => {
    const ordered = threads.filter(thread => !thread.parentThreadId || attention[thread.id])
      .sort((left, right) => right.updatedAt - left.updatedAt);
    const needsAttention = (thread: RemoteThread) => attention[thread.id] || thread.state === 'error' || thread.state === 'quota_limited';
    const pending = ordered.filter(needsAttention);
    const recent = ordered.filter(thread => !needsAttention(thread))
      .sort((left, right) => Number(right.state === 'running') - Number(left.state === 'running')).slice(0, 3);
    return { pending, recent };
  }, [threads, attention]);
  const dueTodos = personalTodos.flatMap(todo => {
    const due = duePersonalTodo(todo, now);
    return due ? [{ todo, due }] : [];
  });
  const actionableMail = mailTasks?.filter(item => item.state === 'pending' || item.state === 'review') ?? [];
  const trainingPlan = training ? nextTrainingPart(training.history, day) : undefined;
  const finished = training?.history.at(-1);
  const trainingTitle = training?.active ? '继续训练'
    : finished?.date === day ? `今天已练${trainingPartLabel[finished.part]}`
    : trainingPlan === 'rest' ? '今天休息' : trainingPlan ? `今天练${trainingPartLabel[trainingPlan]}` : '健身';
  const mailLabel = mail?.configured
    ? mail.recent ? `近 24 小时 ${mail.recent} 封新邮件` : '近 24 小时无新邮件'
    : '收件箱';
  const personalPending = personalTodos.filter(todo => !personalTodoDone(todo, day)).length;
  const mailPending = mailTasks ? mailTasks.filter(item => item.state === 'pending').length : mail?.pending ?? 0;
  const todoSummary = [
    personalPending ? `个人 ${personalPending} 项待处理` : '',
    mailPending ? `邮件 ${mailPending} 项待处理` : '',
  ].filter(Boolean).join(' · ') || '暂无待处理';

  function quotaButton(assistant: keyof typeof assistants, weekly = false) {
    const quota = quotas[assistant];
    if (!quota) return null;
    const unavailable = phase !== 'connected' || (assistant === 'codex' && !codexReady);
    const percent = unavailable ? undefined : weekly ? quota.weeklyPercent : quota.percent;
    const unlimited = !unavailable && quota.unlimited;
    const value = unlimited ? '不限额' : percent === undefined ? '—' : `${percent}%`;
    const label = unavailable ? '暂时无法读取' : assistant === 'copilot' ? quota.label ?? '查看详情'
      : assistant === 'antigravity' ? 'Gemini · 周额度' : weekly ? '周额度' : '5 小时';
    const summary = unlimited ? value : percent === undefined ? '额度暂不可用' : '剩余 ' + value;
    return <button type="button" className="dock-quota-button" aria-haspopup="dialog"
      aria-label={`${assistants[assistant]}，${unavailable ? label : label + '，' + summary}`}
      onClick={() => { setQuotaAssistant(assistant); setQuotaOpen(true); quotaSheet.current?.showModal(); quota.refresh?.(); }}>
      <span className="dock-quota-title"><strong>{assistants[assistant]}{assistant === 'codex' && (weekly ? ' 周额度' : ' 5 小时')}</strong><b>{value}</b></span>
      <span className="dock-meter" aria-hidden="true"><span style={{ transform: `scaleX(${unlimited ? 1 : (percent ?? 0) / 100})` }} /></span>
      <small>{label}</small>
    </button>;
  }

  function taskRow(thread: RemoteThread) {
    const target = attention[thread.id];
    const status = target?.kind === 'input' ? '待回复' : target?.kind === 'approval' ? '待审批' : target?.kind === 'queue' ? '队列待处理'
      : thread.state === 'error' ? '执行异常' : thread.state === 'quota_limited' ? '额度受限' : thread.state === 'running' ? '进行中' : '';
    const project = !thread.projectless && (thread.projectLabel || thread.cwd.split(/[/\\]/).filter(Boolean).at(-1));
    return <button key={thread.id} className="dock-list-row dock-task-row" type="button" onClick={() => onThread(thread.id, target)}>
      <span className="dock-row-icon">{target ? <AlertIcon /> : <ChatIcon />}</span>
      <span className="dock-row-copy"><strong>{taskTitle(thread)}</strong>
        <small>{assistants[thread.assistant ?? 'codex']}{project ? ` · ${project}` : ''}{target?.handling === 'desktop' ? ' · 到电脑处理' : ''}</small>
      </span>
      {status ? <span className="dock-task-status" data-attention={Boolean(target || thread.state === 'error' || thread.state === 'quota_limited')}>{status}</span> : <ChevronRightIcon />}
    </button>;
  }

  const pendingRows = [
    ...pending.map(taskRow),
    ...dueTodos.map(({ todo, due }) => <button key={'todo:' + todo.id} className="dock-list-row dock-task-row" type="button" onClick={() => onTodos(todo.id)}>
      <span className="dock-row-icon"><ClipboardIcon /></span>
      <span className="dock-row-copy"><strong>{todo.title}</strong><small>个人待办 · {due}</small></span>
      <span className="dock-task-status" data-attention="true">已到点</span>
    </button>),
    ...actionableMail.map(item => <button key={'mail:' + item.id} className="dock-list-row dock-task-row" type="button" onClick={() => onMail?.(item.id)}>
      <span className="dock-row-icon"><MailIcon /></span>
      <span className="dock-row-copy"><strong>{item.title}</strong><small>{item.mailbox === 'qq' ? 'QQ 邮箱' : '学校邮箱'}{item.deadline ? ' · ' + item.deadline : ''}</small></span>
      <span className="dock-task-status" data-attention="true">{item.state === 'review' ? '待审核' : '需处理'}</span>
    </button>),
  ];
  const recentRows = [
    ...recent.map(thread => ({
      running: thread.state === 'running', at: thread.updatedAt < 1e12 ? thread.updatedAt * 1000 : thread.updatedAt, row: taskRow(thread),
    })),
    ...(copilotThreads ?? []).map(thread => ({
      running: thread.state === 'running', at: thread.updatedAt,
      row: <button key={'copilot:' + thread.id} className="dock-list-row dock-task-row" type="button" onClick={() => onCopilot(thread.id)}>
        <span className="dock-row-icon"><ChatIcon /></span>
        <span className="dock-row-copy"><strong>{taskTitle({ title: thread.title, preview: '' })}</strong><small>Copilot</small></span>
        {thread.state === 'running' ? <span className="dock-task-status">进行中</span> : <ChevronRightIcon />}
      </button>,
    })),
  ].sort((left, right) => Number(right.running) - Number(left.running) || right.at - left.at).slice(0, 3);

  return <main className="app-screen dock-screen">
    <header className="top-bar main-top-bar dock-top-bar">
      <div className="dock-identity"><img src="/logo.svg?v=5" alt="" className="top-logo" /><h1>工作台</h1></div>
      <button className="nav-icon-button" type="button" aria-label="设置" onClick={onSettings}><SettingsIcon /></button>
    </header>
    <div className="dock-scroll" ref={scroll} onScroll={event => { scrollPosition.current = event.currentTarget.scrollTop; }}>
      <div className="dock-overview">
        {phase === 'connected' && onConnection
          ? <button className="connection-status connection-connected" type="button" title={detail} onClick={onConnection}>
            <span className="status-dot" /><span>电脑已连接
              {!codexReady && <span className="dock-service-warning" role="status">Codex 恢复中</span>}
            </span><ChevronRightIcon />
          </button>
          : <div className="dock-connection-actions">
            <ConnectionStatus phase={phase} detail={detail} onReconnect={onReconnect} compact showReconnect />
            {onConnection && <button className="dock-link" type="button" onClick={onConnection}>连接自检 <ChevronRightIcon /></button>}
          </div>}
        <button className="primary-button dock-new" type="button" onClick={onNew} disabled={!canCreate}><PlusIcon />新对话</button>
      </div>

      {pendingRows.length > 0 && <section className="dock-group" aria-labelledby="dock-attention">
        <h2 id="dock-attention">待你处理 <small>{pendingRows.length}</small></h2>
        <div className="dock-list">
          {pendingRows.slice(0, 4)}
          {pendingRows.length > 4 && <DisclosurePanel id={pendingId} open={showPending} className="dock-extra-tasks">
            {pendingRows.slice(4)}
          </DisclosurePanel>}
        </div>
        {pendingRows.length > 4 && <button className="dock-link" type="button" aria-expanded={showPending} aria-controls={pendingId}
          onClick={() => setShowPending(current => !current)}>{showPending ? '收起' : '查看全部待处理'} <ChevronRightIcon /></button>}
      </section>}
      <section className="dock-group" aria-labelledby="dock-continue">
        <div className="dock-section-heading"><h2 id="dock-continue">继续任务</h2>
          {recentRows.length > 0 && <button className="dock-link" type="button" onClick={onAssistant}>全部对话 <ChevronRightIcon /></button>}
        </div>
        {recentRows.length ? <div className="dock-list">{recentRows.map(item => item.row)}</div>
          : <p className="dock-empty">{phase === 'connected' ? '暂无可继续的对话' : '连接电脑后可查看任务'}</p>}
      </section>
      <section className="dock-group" aria-labelledby="dock-usage">
        <h2 id="dock-usage">剩余额度</h2>
        <div className="dock-quota-grid">
          <div className="dock-quota-card">
            {quotaButton('codex')}
            {quotaButton('codex', true)}
          </div>
          <div className="dock-quota-card">
            {quotaButton('antigravity')}
            {quotaButton('copilot')}
          </div>
        </div>
      </section>
      <section className="dock-group dock-shortcuts" aria-labelledby="dock-shortcuts">
        <h2 id="dock-shortcuts">常用工具</h2>
        <div className="dock-list">
          <button type="button" className="dock-list-row" onClick={() => onTodos()}>
            <span className="dock-row-icon"><ClipboardIcon /></span>
            <span className="dock-row-copy"><strong>待办</strong><small>{todoSummary}</small></span>
            <ChevronRightIcon />
          </button>
          <button type="button" className="dock-list-row" onClick={onTraining}>
            <span className="dock-row-icon"><DumbbellIcon /></span><span className="dock-row-copy"><strong>{trainingTitle}</strong><small>健身记录</small></span><ChevronRightIcon />
          </button>
          {onMail && <button type="button" className="dock-list-row" onClick={() => onMail()}>
            <span className="dock-row-icon"><MailIcon /></span><span className="dock-row-copy"><strong>邮件</strong><small>{mailLabel}</small></span><ChevronRightIcon />
          </button>}
          {onNotes && <button type="button" className="dock-list-row" onClick={onNotes}>
            <span className="dock-row-icon"><EditIcon /></span>
            <span className="dock-row-copy"><strong>备忘录</strong><small>笔记和密码箱</small></span>
            <ChevronRightIcon />
          </button>}
        </div>
      </section>
    </div>
    <AssistantSettingsSheet dialogRef={quotaSheet} titleId={quotaTitleId} title={`${assistants[quotaAssistant]} 额度`} closeLabel="关闭额度"
      onClosed={() => setQuotaOpen(false)}>{quotaOpen && (quotas[quotaAssistant]?.panel ?? <p className="usage-note">当前连接暂不可用。</p>)}</AssistantSettingsSheet>
  </main>;
}
