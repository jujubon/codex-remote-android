import { UnreadBadge } from './UnreadBadge';
import { lazy, Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { MailTodo } from '@codex-mobile/protocol';
import type { Assistant, ConnectionPhase, RemoteThread } from '../types/protocol';
import type { AttentionTarget } from '../lib/attention';
import { readBackupReceipt } from '../lib/backupSummary';
import { useThreadMarks } from '../lib/threadMarks';
import { useAppearance } from '../lib/appearance';
import { conversationCardKey } from '../lib/conversationCard';
import { LivingHorizon } from './LivingHorizon';
import { PullToSync } from './PullToSync';
import { createTaskObservations, TaskSignal } from './TaskSignal';
import { lastAlerts } from '../lib/taskCenter';
import type { AlertEvent } from '../lib/notificationCenter';
import { loadTraining } from '../lib/trainingStore';
import { duePersonalTodo, loadPersonalTodos, localTodoDay, personalTodoDone, type PersonalTodo } from '../lib/personalTodos';
import { nextTrainingPart, trainingPartLabel } from '../lib/training';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { ConnectionStatus } from './ConnectionStatus';
import {
  availableWorkbenchTools, moduleNames, readWorkbenchLayout, setModuleMode, toolNames, writeWorkbenchLayout,
  type ModuleId, type ToolId, type WorkbenchLayout,
} from '../lib/workbenchLayout';
import { DisclosurePanel } from './DisclosurePanel';
import { attentionRank, epochMs, runSummary, elapsed } from '../lib/conversationHub';
import { ShieldIcon, ChevronDownIcon, ArchiveIcon, AlertIcon, ChatIcon, ChevronRightIcon, ClipboardIcon, DumbbellIcon, EditIcon, MailIcon, PlusIcon, SettingsIcon } from './Icons';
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

export function WorkbenchScreen({ phase, detail, threads, attention, quotas, canCreate, mail, mailTasks, copilotThreads, scrollPosition, expandedTasks, onRefresh, events, onSettings, onReconnect,
  onNew, onThread, onCopilot, onAssistant, onTasks, messageScope, providerScope, onTraining, onMail, onTodos, onNotes, onConnection, codexReady }: {
  phase: ConnectionPhase;
  codexReady: boolean;
  detail: string;
  threads: RemoteThread[];
  attention: Record<string, AttentionTarget>;
  quotas: Partial<Record<Assistant | 'copilot', Quota>>;
  canCreate: boolean;
  mail?: MailSummary;
  mailTasks?: MailTodo[];
  copilotThreads?: CopilotOverview['threads'];
  scrollPosition: RefObject<number>;
  expandedTasks?: RefObject<{ running: boolean; pending: boolean }>;
  onRefresh?: () => Promise<void>;
  events?: AlertEvent[];
  onSettings: () => void;
  onReconnect: () => void;
  onNew: () => void;
  onThread: (id: string, target?: AttentionTarget) => void;
  onCopilot: (id: string) => void;
  onAssistant: () => void;
  onTasks?: (pinnedOnly?: boolean) => void;
  messageScope?: string;
  providerScope?: string;
  onTraining: () => void;
  onMail?: (id?: string) => void;
  onTodos: (id?: number) => void;
  onNotes?: () => void;
  onConnection?: () => void;
}) {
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
  const [showRunning, setShowRunning] = useState(expandedTasks?.current.running ?? false);
  const runningId = useId();
  const pendingId = useId();
  const [quotaAssistant, setQuotaAssistant] = useState<keyof typeof assistants>('codex');
  const [quotaOpen, setQuotaOpen] = useState(false);
  const [showPending, setShowPending] = useState(expandedTasks?.current.pending ?? false);
  useLayoutEffect(() => {
    if (expandedTasks) expandedTasks.current = { running: showRunning, pending: showPending };
  }, [expandedTasks, showPending, showRunning]);
  const [training, setTraining] = useState<Awaited<ReturnType<typeof loadTraining>>>();
  const [now, setNow] = useState(() => new Date());
  const day = localTodoDay(now);
  const [personalTodos, setPersonalTodos] = useState<PersonalTodo[]>([]);
  const scroll = useRef<HTMLDivElement>(null);
  const appearance = useAppearance();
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

  const quotaProviders = (Object.keys(assistants) as (keyof typeof assistants)[]).filter(key => quotas[key]);
  const stale = quotaProviders.filter(key => {
    const at = quotas[key]?.checkedAt;
    return at && now.getTime() - epochMs(at) > 300_000;
  });
  const checkedTimes = quotaProviders.map(key =>
    key === 'codex' && !codexReady ? undefined : quotas[key]?.checkedAt);
  const firstCheck = checkedTimes[0];
  // A single timestamp in the heading is unambiguous only if every provider
  // was checked in that minute. The sheet always shows the exact timestamp.
  const sharedCheck = phase === 'connected' && !stale.length && firstCheck && checkedTimes.every(at =>
    !!at && Math.floor(epochMs(at) / 60000) === Math.floor(epochMs(firstCheck) / 60000)) ? firstCheck : undefined;
  function checkedTime(at: number) {
    const date = new Date(epochMs(at));
    return date.toDateString() === now.toDateString()
      ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) + ' 更新'
      : elapsed(at, now.getTime()) + '前更新';
  }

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
      {!!quota.checkedAt && !unavailable && !sharedCheck && <time className="dock-checked">
        {checkedTime(quota.checkedAt)}
      </time>}
    </button>;
  }

  const alerts = useMemo(() => lastAlerts(events ?? []), [events]);
  const observe = useMemo(() => createTaskObservations(), [messageScope, phase]);
  function taskRow(thread: RemoteThread) {
    const target = attention[thread.id];
    const event = alerts.get(thread.id);
    const completion = event?.kind === 'completed' ? event.at : 0;
    const started = Math.max(epochMs(thread.updatedAt), epochMs(thread.currentTurnStartedAt ?? 0));
    const confirmed = thread.state === 'idle' && completion > 0 && completion >= started;
    const signal = !target && phase === 'connected' && (thread.state === 'running' || confirmed);
    const progress = thread.state === 'running' && !target ? runSummary(thread, now.getTime(), phase === 'connected') : undefined;
    const status = target?.kind === 'input' ? '待回复' : target?.kind === 'approval' ? '待审批' : target?.kind === 'queue' ? '队列待处理'
      : thread.state === 'error' ? '执行异常' : thread.state === 'quota_limited' ? '额度受限' : thread.state === 'waiting_input' ? '待回复'
      : thread.state === 'waiting_approval' ? '待审批' : progress?.control ?? '';
    const project = !thread.projectless && (thread.projectLabel || thread.cwd.split(/[/\\]/).filter(Boolean).at(-1));
    return <button key={thread.id} data-conversation-card={conversationCardKey(thread.assistant ?? 'codex', thread.id)}
      className="dock-list-row dock-task-row" type="button" data-issue={thread.state === 'error' || thread.state === 'quota_limited' || undefined} onClick={() => onThread(thread.id, target)}>
      <span className="dock-row-icon">{signal ? <TaskSignal observe={observe} id={thread.id} online started={started}
        completion={completion} kind={confirmed ? 'completed' : 'active'} /> :
        target?.kind === 'approval' || thread.state === 'waiting_approval' ? <ShieldIcon /> :
        target?.kind === 'input' || thread.state === 'waiting_input' ? <ChatIcon /> :
        target || thread.state === 'error' || thread.state === 'quota_limited' ? <AlertIcon /> : <ChatIcon />}</span>
      <span className="dock-row-copy"><span className="dock-unread-title"><strong>{taskTitle(thread)}</strong><UnreadBadge count={thread.unread} /></span>
        <small>{assistants[thread.assistant ?? 'codex']}{project ? ` · ${project}` : ''}{target?.handling === 'desktop' ? ' · 到电脑处理' : ''}</small>
        {signal && confirmed && <span className="visually-hidden">本轮已完成</span>}
        {progress?.label && <small>{progress.label}</small>}
      </span>
      {status ? <span key={thread.state} className="dock-task-status" data-attention={Boolean(target || thread.state === 'error' || thread.state === 'quota_limited')}>{status}</span> : <ChevronRightIcon />}
    </button>;
  }

  type CopilotItem = NonNullable<CopilotOverview['threads']>[number];
  function copilotRow(thread: CopilotItem) {
    return <button key={'copilot:' + thread.id} data-conversation-card={conversationCardKey('copilot', thread.id)}
      className="dock-list-row dock-task-row" type="button" onClick={() => onCopilot(thread.id)}>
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
  const compact = appearance.density === 'compact';
  const saved = useThreadMarks(messageScope);
  const github = useThreadMarks(providerScope);
  const pinned = (row: (typeof activity)[number]) => (row.copilot ? github : saved).has(row.item.id, 'pin');
  const important = activity.filter(pinned);
  const running = activity.filter(t => t.running && !pinned(t));
  const dueLater = saved.rows.some(row => row.until && row.until <= now.getTime() && threads.some(t => t.id === row.id)) ||
    github.rows.some(row => row.until && row.until <= now.getTime() && copilotThreads?.some(t => t.id === row.id));
  const pendingLimit = 2;
  const runningLimit = compact ? 1 : 2;
  const recentRows = activity.filter(t => !t.running && !pinned(t)).slice(0, compact ? 1 : 3).map(activityRow);

  const checked = quotas[quotaAssistant]?.checkedAt;
  const lastBackup = useMemo(() => backup ? undefined : readBackupReceipt('personal'), [backup]);
  const shortcuts: Record<ToolId, { icon: ReactNode; detail: string; open: () => void }> = {
    todos: { icon: <ClipboardIcon />, detail: todoSummary, open: () => onTodos() },
    training: { icon: <DumbbellIcon />, detail: trainingTitle === '健身' ? '' : trainingTitle, open: onTraining },
    mail: { icon: <MailIcon />, detail: mailLabel, open: () => onMail?.() },
    backup: { icon: <ArchiveIcon />, detail: lastBackup
      ? '上次导出 ' + new Date(lastBackup.at).toLocaleDateString('zh-CN') : '加密导出 · 换机导入', open: () => setBackup(true) },
    notes: { icon: <EditIcon />, detail: '笔记和密码箱', open: () => onNotes?.() },
  };
  const visibleTools = availableWorkbenchTools(layout, { mail: Boolean(onMail), notes: Boolean(onNotes) })
    .filter(id => !layout.hiddenTools.includes(id));
  const canJoinRunning = !recentRows.length && running.length > 0 && running.length <= runningLimit
    && layout.modules.some(m => m.id === 'running' && m.mode === 'open')
    && layout.modules.some(m => m.id === 'continue' && m.mode === 'open');
  const allConversations = <button className="dock-link" type="button" onClick={onAssistant}>全部对话 <ChevronRightIcon /></button>;
  const modules: Record<ModuleId, { title?: string; count?: number; action?: ReactNode; content: ReactNode }> = {
    running: {
      title: phase === 'connected' ? '正在运行' : '断线前运行',
      count: running.length,
      action: canJoinRunning ? allConversations : running.length > runningLimit && <button type="button" className="dock-link" aria-expanded={showRunning} aria-controls={runningId}
            onClick={() => setShowRunning(v => !v)}>{showRunning ? '收起' : '查看全部'} <ChevronRightIcon /></button>,
      content: <div className="dock-list">
          {running.slice(0, runningLimit).map(activityRow)}
          {running.length > runningLimit && <DisclosurePanel id={runningId} open={showRunning} className="dock-extra-tasks">
            {running.slice(runningLimit).map(activityRow)}
          </DisclosurePanel>}
        </div>,
    },
    continue: {
      action: allConversations,
      content: <div className="dock-list">{recentRows}</div>,
    },
    usage: {
      action: phase === 'connected' && stale.length > 0 ? <small className="dock-usage-age">
            {stale.length === 1 ? assistants[stale[0]!] : stale.length + ' 项'} 待刷新
          </small> : sharedCheck && <time className="dock-checked">{checkedTime(sharedCheck)}</time>,
      content: <div className="dock-quota-grid dock-list" data-layout={layout.quotaLayout}>
          {quotas.codex && <div className="dock-quota-card">
            {quotaButton('codex')}
            {quotaButton('codex', true)}
          </div>}
          {(quotas.antigravity || quotas.copilot) && <div className="dock-quota-card">
            {quotaButton('antigravity')}
            {quotaButton('copilot')}
          </div>}
        </div>,
    },
    shortcuts: {
      content: visibleTools.length ? <div className="dock-list">
        {visibleTools.map(id => {
          const tool = shortcuts[id];
          return <button key={id} type="button" className="dock-list-row" onClick={tool.open}>
            <span className="dock-row-icon">{tool.icon}</span>
            <span className="dock-row-copy"><strong>{toolNames[id]}</strong>
              {tool.detail && <small className="dock-tool-detail">{tool.detail}</small>}
            </span>
            <ChevronRightIcon />
          </button>;
        })}
      </div> : <button type="button" className="dock-link dock-empty-tools" onClick={openLayout}>选择常用工具 <ChevronRightIcon /></button>,
    },
  };
  return <main className="app-screen dock-screen">
    <header className="top-bar main-top-bar dock-top-bar">
      <div className="dock-identity"><img src="/logo.svg?v=5" alt="" className="top-logo" /><h1>工作台</h1></div>
      <div className="dock-header-actions">
        {dueLater && onTasks && <button type="button" className="dock-link dock-tasks" aria-haspopup="dialog" data-due={dueLater || undefined}
          onClick={() => onTasks()}>到期提醒</button>}
        <button type="button" className="nav-icon-button" aria-label="自定义工作台布局" aria-haspopup="dialog" onClick={openLayout}>
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
            <rect x="3" y="3" width="18" height="18" rx="3" /><path d="M3 10h18M11 10v11" />
          </svg>
        </button>
        <button className="nav-icon-button" type="button" aria-label="设置" onClick={onSettings}><SettingsIcon /></button>
      </div>
    </header>
    <div className="dock-scroll" ref={scroll} onScroll={event => { scrollPosition.current = event.currentTarget.scrollTop; }}>
      <div className="dock-overview" data-connected={phase === 'connected' || undefined}>
        <LivingHorizon scroll={scroll} connected={phase === 'connected'} />
        {phase === 'connected' && onRefresh && <PullToSync scroll={scroll} refresh={onRefresh} />}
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
        <button className="primary-button dock-new" type="button" aria-haspopup="dialog" onClick={onNew} disabled={!canCreate}>
          <PlusIcon />新对话
        </button>
      </div>

      {pendingRows.length > 0 && <section className="dock-group" aria-labelledby="dock-attention">
        <div className="dock-section-heading dock-pending-heading">
          <h2 id="dock-attention">待你处理 <small>{pendingRows.length}</small></h2>
          {pendingRows.length > pendingLimit && <button className="dock-link" type="button" aria-expanded={showPending} aria-controls={pendingId}
            onClick={() => setShowPending(current => !current)}>{showPending ? '收起' : '查看全部待处理'} <ChevronRightIcon /></button>}
        </div>
        <div className="dock-list">
          {pendingRows.slice(0, pendingLimit)}
          {pendingRows.length > pendingLimit && <DisclosurePanel id={pendingId} open={showPending} className="dock-extra-tasks">
            {pendingRows.slice(pendingLimit)}
          </DisclosurePanel>}
        </div>
      </section>}
      {important.length > 0 && <section className="dock-group" aria-labelledby="dock-pin">
        <div className="dock-section-heading"><h2 id="dock-pin">固定任务 <small>{important.length}</small></h2>
          {onTasks && <button type="button" className="dock-link" onClick={() => onTasks(true)}>管理固定 <ChevronRightIcon /></button>}
        </div>
        <div className="dock-list">{important.map(activityRow)}</div>
      </section>}
      {layout.modules.map(({ id, mode }) => {
        if (mode === 'hidden' || (id === 'running' && !running.length) || (id === 'usage' && !quotaProviders.length)) return null;
        // Keep the list shortcut even if every conversation is pinned, active
        // or awaiting approval. Do not leave a heading above an empty panel.
        if (id === 'continue' && !recentRows.length && mode === 'open') {
          if (canJoinRunning) return null;
          return <div key={id} id="dock-continue" className="dock-all-conversations">
            {!activity.length && <span>{phase === 'connected' ? '暂无近期对话' : '连接后查看对话'}</span>}
            {allConversations}
          </div>;
        }
        const { title, count, action, content } = modules[id];
        const expanded = mode === 'open';
        const heading = 'dock-' + id;
        const panel = heading + '-content';
        return <section key={id} className={'dock-group dock-module ' + (id === 'shortcuts' ? 'dock-shortcuts' : '')} aria-labelledby={heading} data-module={id}>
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
