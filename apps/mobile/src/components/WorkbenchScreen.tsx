import { lazy, Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { MailTodo } from '@codex-mobile/protocol';
import type { Assistant, ConnectionPhase, RemoteThread } from '../types/protocol';
import type { AttentionTarget } from '../lib/attention';
import { loadTraining } from '../lib/trainingStore';
import { duePersonalTodo, loadPersonalTodos, localTodoDay, personalTodoDone, type PersonalTodo } from '../lib/personalTodos';
import { nextTrainingPart, trainingPartLabel } from '../lib/training';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { ConnectionStatus } from './ConnectionStatus';
import {
  moduleNames, readWorkbenchLayout, setModuleMode, writeWorkbenchLayout,
  type ModuleId, type WorkbenchLayout,
} from '../lib/workbenchLayout';
import { DisclosurePanel } from './DisclosurePanel';
import type { AssistantPage } from './AssistantSwitcher';
import { attentionRank, epochMs, runSummary, elapsed } from '../lib/conversationHub';
import { BellIcon, ChevronDownIcon, ArchiveIcon, AlertIcon, ChatIcon, ChevronRightIcon, ClipboardIcon, DumbbellIcon, EditIcon, MailIcon, PlusIcon, SettingsIcon } from './Icons';
import type { CopilotOverview } from './CopilotScreen';

const LayoutSheet = lazy(() => import('./WorkbenchLayoutSheet').then(m => ({ default: m.WorkbenchLayoutSheet })));
const Backup = lazy(() => import('./PersonalBackupSheet').then(m => ({ default: m.PersonalBackupSheet })));

type Quota = { pro?: boolean; checkedAt?: number; percent?: number; weeklyPercent?: number; label?: string; unlimited?: boolean; panel: ReactNode; refresh?: () => void };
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
  preferred = 'codex', choices = ['codex'], onNotifications, unread = 0, onNew, onThread, onCopilot, onAssistant, onTraining, onMail, onTodos, onNotes, onConnection, codexReady }: {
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
  preferred?: AssistantPage;
  choices?: AssistantPage[];
  onNotifications?: () => void;
  unread?: number;
  onNew: (assistant: AssistantPage) => void;
  onThread: (id: string, target?: AttentionTarget) => void;
  onCopilot: (id: string) => void;
  onAssistant: () => void;
  onTraining: () => void;
  onMail?: (id?: string) => void;
  onTodos: (id?: number) => void;
  onNotes?: () => void;
  onConnection?: () => void;
}) {
  const [choice, setChoice] = useState<AssistantPage>(preferred);
  const assistant = choices.includes(choice) ? choice : choices[0] ?? 'codex';
  const quotaSheet = useRef<HTMLDialogElement>(null);
  const quotaTitleId = useId();
  const [backup, setBackup] = useState(false);
  const [layout, setLayout] = useState(readWorkbenchLayout);
  const [editingLayout, setEditingLayout] = useState(false);
  const layoutDialog = useRef<HTMLDialogElement>(null);
  function openLayout() {
    // A second tap can arrive while the native sheet is completing its exit.
    const dialog = layoutDialog.current;
    if (dialog && !dialog.open) dialog.showModal();
    else setEditingLayout(true);
  }
  const [layoutFailed, setLayoutFailed] = useState(false);
  function changeLayout(next: WorkbenchLayout) {
    setLayout(next);
    setLayoutFailed(!writeWorkbenchLayout(next));
  }
  const [showRunning, setShowRunning] = useState(false);
  const runningId = useId();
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
      .sort((left, right) => epochMs(right.updatedAt) - epochMs(left.updatedAt));
    const needsAttention = (thread: RemoteThread) => attention[thread.id] || ['error', 'quota_limited', 'waiting_input', 'waiting_approval'].includes(thread.state);
    const pending = ordered.filter(needsAttention)
      .sort((a, b) => attentionRank(a, attention[a.id]) - attentionRank(b, attention[b.id]));
    const recent = ordered.filter(thread => !needsAttention(thread));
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
    const noShortWindow = !unavailable && assistant === 'codex' && quota.pro && !weekly;
    const unlimited = !unavailable && (quota.unlimited || noShortWindow);
    const value = noShortWindow ? '不限' : unlimited ? '不限额' : percent === undefined ? '—' : `${percent}%`;
    const label = unavailable ? '暂时无法读取' : assistant === 'copilot' ? quota.label ?? '查看详情'
      : assistant === 'antigravity' ? 'Gemini · 周额度' : weekly ? '周额度' : '5 小时';
    const summary = noShortWindow ? 'Pro 无五小时限制' : unlimited ? value : percent === undefined ? '额度暂不可用' : '剩余 ' + value;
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
    const progress = thread.state === 'running' && !target ? runSummary(thread, now.getTime(), phase === 'connected') : undefined;
    const status = target?.kind === 'input' ? '待回复' : target?.kind === 'approval' ? '待审批' : target?.kind === 'queue' ? '队列待处理'
      : thread.state === 'error' ? '执行异常' : thread.state === 'quota_limited' ? '额度受限' : thread.state === 'waiting_input' ? '待回复'
      : thread.state === 'waiting_approval' ? '待审批' : progress?.control ?? '';
    const project = !thread.projectless && (thread.projectLabel || thread.cwd.split(/[/\\]/).filter(Boolean).at(-1));
    return <button key={thread.id} className="dock-list-row dock-task-row" type="button" onClick={() => onThread(thread.id, target)}>
      <span className="dock-row-icon">{target ? <AlertIcon /> : <ChatIcon />}</span>
      <span className="dock-row-copy"><strong>{taskTitle(thread)}</strong>
        <small>{assistants[thread.assistant ?? 'codex']}{project ? ` · ${project}` : ''}{target?.handling === 'desktop' ? ' · 到电脑处理' : ''}</small>
        {progress?.label && <small>{progress.label}</small>}
      </span>
      {status ? <span className="dock-task-status" data-attention={Boolean(target || thread.state === 'error' || thread.state === 'quota_limited')}>{status}</span> : <ChevronRightIcon />}
    </button>;
  }

  type CopilotItem = NonNullable<CopilotOverview['threads']>[number];
  function copilotRow(thread: CopilotItem) {
    return <button key={'copilot:' + thread.id} className="dock-list-row dock-task-row" type="button" onClick={() => onCopilot(thread.id)}>
      <span className="dock-row-icon"><ChatIcon /></span>
      <span className="dock-row-copy"><strong>{taskTitle({ title: thread.title, preview: '' })}</strong><small>Copilot{thread.project && ' · ' + thread.project}</small>
        {thread.state === 'running' && thread.updatedAt > 0 && <small>{now.getTime() - epochMs(thread.updatedAt) < 60000
          ? '刚刚更新' : elapsed(thread.updatedAt, now.getTime()) + '前更新'}</small>}</span>
      {thread.state === 'failed' ? <span className="dock-task-status" data-attention="true">回复失败</span>
        : thread.state === 'running' ? <span className="dock-task-status">回复中</span> : <ChevronRightIcon />}
    </button>;
  }

  const pendingRows = [
    ...pending.filter(t => attentionRank(t, attention[t.id]) <= 1).map(taskRow),
    ...dueTodos.map(({ todo, due }) => <button key={'todo:' + todo.id} className="dock-list-row dock-task-row" type="button" onClick={() => onTodos(todo.id)}>
      <span className="dock-row-icon"><ClipboardIcon /></span>
      <span className="dock-row-copy"><strong>{todo.title}</strong><small>个人待办 · {due}</small></span>
      <span className="dock-task-status" data-attention="true">已到点</span>
    </button>),
    ...pending.filter(t => attentionRank(t, attention[t.id]) === 2).map(taskRow),
    ...actionableMail.map(item => <button key={'mail:' + item.id} className="dock-list-row dock-task-row" type="button" onClick={() => onMail?.(item.id)}>
      <span className="dock-row-icon"><MailIcon /></span>
      <span className="dock-row-copy"><strong>{item.title}</strong><small>{item.mailbox === 'qq' ? 'QQ 邮箱' : '学校邮箱'}{item.deadline ? ' · ' + item.deadline : ''}</small></span>
      <span className="dock-task-status" data-attention="true">{item.state === 'review' ? '待审核' : '需处理'}</span>
    </button>),
    ...pending.filter(t => attentionRank(t, attention[t.id]) === 3).map(taskRow),
    ...(copilotThreads ?? []).filter(t => t.state === 'failed').map(copilotRow),
  ];
  const activity = [
    ...recent.map(t => ({ running: t.state === 'running', at: t.updatedAt < 1e12 ? t.updatedAt * 1000 : t.updatedAt, item: t, copilot: false as const })),
    ...(copilotThreads ?? []).filter(t => t.state !== 'failed').map(t => ({ running: t.state === 'running', at: t.updatedAt, item: t, copilot: true as const })),
  ].sort((a, b) => b.at - a.at);
  const activityRow = (entry: (typeof activity)[number]) => entry.copilot ? copilotRow(entry.item) : taskRow(entry.item);
  const running = activity.filter(t => t.running);
  const recentRows = activity.filter(t => !t.running).slice(0, 3).map(activityRow);

  const checked = quotas[quotaAssistant]?.checkedAt;
  const stale = (Object.keys(assistants) as (keyof typeof assistants)[]).filter(key => {
    const at = quotas[key]?.checkedAt;
    return at && now.getTime() - at > 300_000;
  });
  const modules: Record<ModuleId, { title?: string; count?: number; action?: ReactNode; content: ReactNode }> = {
    running: {
      title: phase === 'connected' ? '正在运行' : '断线前运行',
      count: running.length,
      action: running.length > 3 && <button type="button" className="dock-link" aria-expanded={showRunning} aria-controls={runningId}
            onClick={() => setShowRunning(v => !v)}>{showRunning ? '收起' : '查看全部'} <ChevronRightIcon /></button>,
      content: <div className="dock-list">
          {running.slice(0, 3).map(activityRow)}
          {running.length > 3 && <DisclosurePanel id={runningId} open={showRunning} className="dock-extra-tasks">
            {running.slice(3).map(activityRow)}
          </DisclosurePanel>}
        </div>,
    },
    continue: {
      action: <button className="dock-link" type="button" onClick={onAssistant}>全部对话 <ChevronRightIcon /></button>,
      content: recentRows.length ? <div className="dock-list">{recentRows}</div>
          : running.length ? null : <p className="dock-empty">{phase === 'connected' ? '暂无可继续的对话' : '连接电脑后可查看任务'}</p>,
    },
    usage: {
      action: phase === 'connected' && stale.length > 0 && <small className="dock-usage-age">
            {stale.length === 1 ? assistants[stale[0]!] : stale.length + ' 项'} 待刷新
          </small>,
      content: <div className="dock-quota-grid">
          <div className="dock-quota-card">
            {quotaButton('codex')}
            {quotaButton('codex', true)}
          </div>
          <div className="dock-quota-card">
            {quotaButton('antigravity')}
            {quotaButton('copilot')}
          </div>
        </div>,
    },
    shortcuts: {
      content: <>
        <div className="dock-list">
          {!layout.hiddenTools.includes('todos') && <button type="button" className="dock-list-row" onClick={() => onTodos()}>
            <span className="dock-row-icon"><ClipboardIcon /></span>
            <span className="dock-row-copy"><strong>待办</strong><small>{todoSummary}</small></span>
            <ChevronRightIcon />
          </button>}
          {!layout.hiddenTools.includes('training') && <button type="button" className="dock-list-row" onClick={onTraining}>
            <span className="dock-row-icon"><DumbbellIcon /></span><span className="dock-row-copy"><strong>{trainingTitle}</strong><small>健身记录</small></span><ChevronRightIcon />
          </button>}
          {onMail && !layout.hiddenTools.includes('mail') && <button type="button" className="dock-list-row" onClick={() => onMail()}>
            <span className="dock-row-icon"><MailIcon /></span><span className="dock-row-copy"><strong>邮件</strong><small>{mailLabel}</small></span><ChevronRightIcon />
          </button>}
          {onNotes && !layout.hiddenTools.includes('backup') && <button type="button" className="dock-list-row" onClick={() => setBackup(true)}>
            <span className="dock-row-icon"><ArchiveIcon /></span>
            <span className="dock-row-copy"><strong>备份与恢复</strong><small>加密导出 · 换机导入</small></span>
            <ChevronRightIcon />
          </button>}
          {onNotes && !layout.hiddenTools.includes('notes') && <button type="button" className="dock-list-row" onClick={onNotes}>
            <span className="dock-row-icon"><EditIcon /></span>
            <span className="dock-row-copy"><strong>备忘录</strong><small>笔记和密码箱</small></span>
            <ChevronRightIcon />
          </button>}
        </div>
        <button type="button" className="dock-link dock-empty-tools" onClick={openLayout}>选择常用工具 <ChevronRightIcon /></button>
      </>,
    },
  };
  return <main className="app-screen dock-screen">
    <header className="top-bar main-top-bar dock-top-bar">
      <div className="dock-identity"><img src="/logo.svg?v=5" alt="" className="top-logo" /><h1>工作台</h1></div>
      <div className="dock-header-actions">
        <button type="button" className="nav-icon-button" aria-label="自定义工作台布局" aria-haspopup="dialog" onClick={openLayout}>
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
            <rect x="3" y="3" width="18" height="18" rx="3" /><path d="M3 10h18M11 10v11" />
          </svg>
        </button>
        {onNotifications && <button type="button" className="nav-icon-button dock-bell" onClick={onNotifications}
          aria-label={'通知中心' + (unread ? '，' + unread + ' 条未读' : '')}>
          <BellIcon />{unread > 0 && <span aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}
        </button>}
        <button className="nav-icon-button" type="button" aria-label="设置" onClick={onSettings}><SettingsIcon /></button>
      </div>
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
        <div className="dock-new-pair">
          <button className="primary-button dock-new" type="button" onClick={() => onNew(assistant)}
            aria-label={'新建 ' + assistants[assistant] + ' 对话'} disabled={!canCreate}><PlusIcon />{assistants[assistant]}</button>
          {choices.length > 1 && <label className="dock-assistant-picker"><ChevronDownIcon />
            <select value={assistant} aria-label="新对话使用的助手" onChange={e => setChoice(e.target.value as AssistantPage)}>
              {choices.map(id => <option key={id} value={id}>{assistants[id]}</option>)}
            </select>
          </label>}
        </div>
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
      {layout.modules.map(({ id, mode }) => {
        if (mode === 'hidden' || (id === 'running' && !running.length)) return null;
        const { title, count, action, content } = modules[id];
        const expanded = mode === 'open';
        const heading = 'dock-' + id;
        const panel = heading + '-content';
        return <section key={id} className={'dock-group dock-module ' + (id === 'shortcuts' ? 'dock-shortcuts' : '')} aria-labelledby={heading}>
          <div className="dock-section-heading">
            <h2 id={heading}>
              <button type="button" className="dock-module-toggle" aria-controls={panel} aria-expanded={expanded}
                onClick={() => changeLayout(setModuleMode(layout, id, expanded ? 'collapsed' : 'open'))}>
                {title ?? moduleNames[id]}{count !== undefined && <small>{count}</small>}<ChevronDownIcon />
              </button>
            </h2>
            {expanded && action}
          </div>
          <DisclosurePanel open={expanded} id={panel}>{content}</DisclosurePanel>
        </section>;
      })}
      {layoutFailed && <p className="dock-empty" role="alert">暂时无法保留本次布局，更改仅本次有效。</p>}
    </div>
    {editingLayout && <Suspense fallback={<p role="status">正在打开布局…</p>}>
      <LayoutSheet dialog={layoutDialog} layout={layout} onChange={changeLayout} failed={layoutFailed} mail={Boolean(onMail)} notes={Boolean(onNotes)}
        onClose={() => setEditingLayout(false)} />
    </Suspense>}
    {backup && <Suspense fallback={<p role="status">正在打开备份…</p>}><Backup onClose={() => setBackup(false)}
      onImported={() => {
        void loadPersonalTodos().then(setPersonalTodos).catch(() => undefined);
        void loadTraining().then(setTraining).catch(() => undefined);
      }} /></Suspense>}
    <AssistantSettingsSheet dialogRef={quotaSheet} titleId={quotaTitleId} title={`${assistants[quotaAssistant]} 额度`} closeLabel="关闭额度"
      onClosed={() => setQuotaOpen(false)}>
      {checked && <p className="utility-muted">上次更新 {new Date(checked).toLocaleString()}{now.getTime() - checked > 300_000 ? ' · 数据可能已过期' : ''}</p>}
      {quotaOpen && (quotas[quotaAssistant]?.panel ?? <p className="usage-note">当前连接暂不可用。</p>)}</AssistantSettingsSheet>
  </main>;
}
