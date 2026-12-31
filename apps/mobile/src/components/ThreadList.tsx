import { useContentSheet } from '../hooks/useContentSheet';
import { UnreadBadge } from './UnreadBadge';
import { ThreadWindow } from './ThreadWindow';
import { ConfirmationDialog } from './ConfirmationDialog';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { threadStateLabel } from '../hooks/remote-thread-state';
import type { ConnectionPhase, RemoteThread } from '../types/protocol';
import { AssistantSwitcher, type AssistantPage } from './AssistantSwitcher';
import { ConnectionStatus } from './ConnectionStatus';
import { ElapsedTime } from './ElapsedTime';
import { ArchiveIcon, ChatIcon, ChevronDownIcon, ChevronRightIcon, CloseIcon, EditIcon, EyeIcon, FolderIcon, MoreIcon, PlusIcon, SearchIcon, TrashIcon } from './Icons';
import { SearchField } from './SearchField';
import { SwipeActions } from './SwipeActions';
import { closeDialogForHandoff } from '../lib/dialogMotion';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { ProjectArt, ProjectMenu, useProjectArt } from './ProjectArt';
import { AssistantIllustration } from './AssistantIllustration';
import { useMenuSource } from './chatMotion';
import { useThreadPress } from '../hooks/useThreadPress';
import { useDraftKeys } from '../hooks/useDraftKeys';
import { composerDraftKey } from '../lib/composerDraft';
import { copilotDraftKey } from '../lib/copilotChat';
import { useThreadMarks } from '../lib/threadMarks';
import { FloatingNotice } from './HomeNoticeStack';
import { SheetGrip } from './SheetGrip';
import { projectPathKey, type useHiddenProjects } from '../lib/hiddenProjects';
import { projectCatalog } from '../lib/hostPath';
import type { AttentionTarget } from '../lib/attention';
import { clearFilters, matchesProjectFilters, periodStart, projectPeriods, readProjectPreferences, saveProjectPreferences,
  togglePin, type ProjectPeriod } from '../lib/projectPreferences';
import './projectFilters.css';

function PinIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    <path d="M7 3h10m-9 0v7l-3 4v1h14v-1l-3-4V3M12 15v7" />
  </svg>;
}

export const PROJECT_COLLAPSE_STORAGE_KEY = 'codex-mobile.project-collapse.v1';
export const PROJECT_AUTO_COLLAPSE_THRESHOLD = 6;

type ProjectCollapsePreferences = Record<string, boolean>;
export const NO_PROJECT = '无项目对话';
const emptyChildren = new Map<string, RemoteThread[]>();
type ProjectCollapseStorage = Pick<Storage, 'getItem' | 'setItem'>;

type HistoryVisibility = 'chats' | 'loaded' | 'all';
const historyVisibilityKey = 'codex-mobile.history-visibility.v1';

function readHistoryVisibility(key: string): HistoryVisibility {
  try {
    const value = browserStorage()?.getItem(key) ?? browserStorage()?.getItem(historyVisibilityKey);
    return value === 'loaded' || value === 'all' ? value : 'chats';
  } catch { return 'chats'; }
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
}

export function visibleInHistory(thread: RemoteThread, visibility: HistoryVisibility): boolean {
  if (visibility === 'all' || thread.unread > 0 || ['running', 'waiting_approval', 'waiting_input', 'error'].includes(thread.state)) return true;
  if (visibility === 'loaded' && thread.state === 'not_loaded') return false;
  const source = asObject(thread.source);
  return ![source, asObject(source?.original)].some(value => {
    const agent = asObject(value?.subAgent ?? value?.subagent ?? value?.sub_agent);
    return agent?.other === 'guardian';
  });
}

export interface ProjectThreadGroup {
  cwd: string;
  items: RemoteThread[];
}

function browserStorage(): ProjectCollapseStorage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readProjectCollapsePreferences(storage: ProjectCollapseStorage | null = browserStorage()): ProjectCollapsePreferences {
  if (!storage) return {};
  try {
    const parsed = JSON.parse(storage.getItem(PROJECT_COLLAPSE_STORAGE_KEY) ?? '{}') as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(([cwd, collapsed]) => cwd.length > 0 && typeof collapsed === 'boolean'),
    );
  } catch {
    return {};
  }
}

export function writeProjectCollapsePreferences(
  preferences: ProjectCollapsePreferences,
  storage: ProjectCollapseStorage | null = browserStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(PROJECT_COLLAPSE_STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    // Browsing storage can be unavailable or full; folding must remain usable in memory.
  }
}

function projectDirectory(thread: RemoteThread, isRemoved: (path: string) => boolean) {
  const root = thread.projectRoot || thread.cwd;
  return thread.projectless || !root || (thread.projectId && isRemoved('desktop:' + thread.projectId)) || isRemoved(root) || (thread.cwd && root !== thread.cwd && isRemoved(thread.cwd))
    ? NO_PROJECT : root;
}

function projectKey(cwd: string, thread?: RemoteThread) {
  return cwd !== NO_PROJECT && thread?.projectId ? `desktop:${thread.projectId}` : cwd;
}

export function groupThreadsByCwd(threads: RemoteThread[], isRemoved: (path: string) => boolean = () => false): ProjectThreadGroup[] {
  const groups = new Map<string, ProjectThreadGroup>();
  for (const thread of threads) {
    const cwd = projectDirectory(thread, isRemoved);
    const key = projectKey(cwd, thread);
    const group = groups.get(key) ?? { cwd, items: [] };
    group.items.push(thread);
    groups.set(key, group);
  }
  return [...groups.values()]
    .map(({ cwd, items }) => ({ cwd, items: items.sort((a, b) => b.updatedAt - a.updatedAt) }))
    .sort((a, b) => Number(a.cwd === NO_PROJECT) - Number(b.cwd === NO_PROJECT) || (b.items[0]?.updatedAt ?? 0) - (a.items[0]?.updatedAt ?? 0));
}

export function defaultProjectCollapsed(items: RemoteThread[]): boolean {
  if (items.length < PROJECT_AUTO_COLLAPSE_THRESHOLD) return false;
  const needsAttention = items.some((thread) =>
    thread.unread > 0
    || thread.state === 'running'
    || thread.state === 'waiting_approval'
    || thread.state === 'waiting_input',
  );
  return !needsAttention;
}

export function projectCollapsed(
  cwd: string,
  items: RemoteThread[],
  preferences: ProjectCollapsePreferences,
): boolean {
  return Object.prototype.hasOwnProperty.call(preferences, cwd)
    ? preferences[cwd]
    : cwd === NO_PROJECT || defaultProjectCollapsed(items);
}

export function toggleProjectCollapsePreference(
  cwd: string,
  items: RemoteThread[],
  preferences: ProjectCollapsePreferences,
): ProjectCollapsePreferences {
  return {
    ...preferences,
    [cwd]: !projectCollapsed(cwd, items, preferences),
  };
}

export interface ThreadListPosition {
  rowHeights?: Map<string, number>;
  owner?: string;
  query: string;
  filter: string;
  scrollTop: number;
  compact?: boolean;
  expandedParents: Set<string>;
}

interface ThreadListProps {
  messageScope?: string;
  markScope?: string;
  assistant: AssistantPage;
  accountKey?: string;
  onChangeAssistant: (assistant: AssistantPage) => void;
  returningFromThread?: boolean;
  canCreate: boolean;
  projectSync?: { time: number; check: () => Promise<void> };
  desktopProjects?: import('../types/protocol').DesktopProject[];
  desktopAction?: React.ReactNode;
  position: RefObject<ThreadListPosition>;
  onArchives?: () => void;
  onConversationSearch?: () => void;
  quota?: React.ReactNode;
  quotaPercent?: number;
  quotaLabel?: string;
  quotaUnlimited?: boolean;
  quotaPending?: boolean;
  onOpenQuota?: () => void;
  listPending?: boolean;
  listEmpty?: React.ReactNode;
  listNotice?: React.ReactNode;
  onArchive?: (thread: RemoteThread) => void;
  onRename?: (thread: RemoteThread) => void;
  onDelete?: (thread: RemoteThread) => void;
  hidden: ReturnType<typeof useHiddenProjects>;
  hiddenThreads: ReturnType<typeof useHiddenProjects>;
  removed: ReturnType<typeof useHiddenProjects>;
  threads: RemoteThread[];
  attention: Record<string, AttentionTarget>;
  phase: ConnectionPhase;
  phaseDetail: string;
  onSelect: (threadId: string, target?: AttentionTarget) => void;
  onCreate: (cwd?: string) => void;
  onReconnect: () => void;
}

function relativeTime(timestamp: number): string {
  if (!Number.isFinite(timestamp)) return '';
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return '刚刚';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时`;
  return `${Math.floor(seconds / 86400)} 天`;
}

function compactPath(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 3) return path || '未指定目录';
  return `…/${parts.slice(-3).join('/')}`;
}

function directoryName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) || path || '未指定目录';
}

function formatDuration(durationMs: number): string {
  const seconds = Math.max(0, Math.floor(durationMs / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}m ${rest.toString().padStart(2, '0')}s`;
}

function ThreadRow({
  thread,
  attention,
  childrenByParent,
  depth,
  onSelect,
  expandedParents,
  onToggleChildren,
  onMenu, badges,
  wrap,
}: {
  thread: RemoteThread;
  attention?: AttentionTarget;
  childrenByParent: Map<string, RemoteThread[]>;
  depth: number;
  onSelect: (threadId: string, target?: AttentionTarget) => void;
  expandedParents: Set<string>;
  onToggleChildren: (threadId: string) => void;
  onMenu?: (id: string) => void;
  badges?: string[];
  wrap?: (thread: RemoteThread, card: React.ReactNode) => React.ReactNode;
}) {
  const children = childrenByParent.get(thread.id) ?? [];
  const isAgent = Boolean(thread.parentThreadId || thread.agentNickname || thread.agentRole);
  const titleId = useId();
  const unreadId = titleId + '-unread';
  const title = isAgent ? thread.agentNickname || thread.title || 'Subagent' : thread.title || '未命名任务';
  const childrenCollapsed = !expandedParents.has(thread.id);
  const completedDuration = thread.lastTurnDurationMs != null
    ? formatDuration(thread.lastTurnDurationMs)
    : '';
  const rowStyle = {
    '--thread-indent': `${Math.min(depth, 4) * 14}px`,
  } as React.CSSProperties;

  const card = <div
        className={`thread-card ${isAgent ? 'thread-card-agent' : ''}`}
        style={rowStyle}
      >
        <button className="thread-open-button" type="button" aria-labelledby={thread.unread ? titleId + ' ' + unreadId : titleId}
          data-thread-menu={!isAgent && onMenu ? thread.id : undefined}
          aria-keyshortcuts={wrap && !isAgent ? 'ArrowLeft' : undefined} onClick={() => onSelect(thread.id, attention)} />
        <span className={`thread-state state-${thread.state}`} aria-hidden={thread.state === 'not_loaded'} aria-label={threadStateLabel(thread.state)}><span /></span>
        <span className="thread-main">
          <span className="thread-title-row">
            <span className="thread-title-group">
              <strong id={titleId}>{title}</strong>
              <UnreadBadge count={thread.unread} id={unreadId} />
            </span>
            <span className="thread-time">{thread.state === 'running' && thread.currentTurnStartedAt
              ? <ElapsedTime startedAt={thread.currentTurnStartedAt} />
              : relativeTime(thread.updatedAt)}</span>
            {!isAgent && onMenu && <button className="nav-icon-button thread-rename" type="button"
              aria-label={`${title} 的对话菜单`} aria-haspopup="dialog" onClick={() => onMenu(thread.id)}><MoreIcon /></button>}
          </span>
          {isAgent && (
            <span className="agent-meta">
              <span>Subagent</span>
              {thread.agentRole && <span>{thread.agentRole}</span>}
            </span>
          )}
          {thread.preview && thread.preview.trim() !== thread.title?.trim() && <span className="thread-preview">{thread.preview}</span>}
          <span className="thread-meta">
            {badges?.map(label => <span key={label} className="thread-mark">{label}</span>)}
            {!['idle', 'not_loaded'].includes(thread.state) && <span className={`state-label state-label-${thread.state}`}>{threadStateLabel(thread.state)}</span>}
            {attention && <span className="duration-label">
              {attention.kind === 'queue' ? '队列待处理' : attention.kind === 'input' ? '等待回复' : '审批待处理'} · {attention.handling === 'phone' ? '手机可处理' : attention.handling === 'desktop' ? '到电脑处理' : '打开查看'}
            </span>}
            {completedDuration && thread.state !== 'running' && <span className="duration-label">用时 {completedDuration}</span>}
            {thread.tokenUsage && <span className="token-label">{thread.tokenUsage.totalTokens.toLocaleString()} tokens</span>}
            {children.length > 0 && <span className="agent-count">{children.length} 个 Subagent</span>}
          </span>
        </span>
      </div>;
  return (
    <>
      {wrap && !isAgent ? wrap(thread, card) : card}
      {children.length > 0 && (
        <button
          className="subagent-toggle"
          style={rowStyle}
          type="button"
          onClick={() => onToggleChildren(thread.id)}
          aria-expanded={!childrenCollapsed}
        >
          <span>{childrenCollapsed ? '展开' : '收起'} {children.length} 个 Subagent</span>
          <ChevronDownIcon className="subagent-chevron" />
        </button>
      )}
      {!childrenCollapsed && children.map((child) => (
        <ThreadRow
          key={child.id}
          thread={child}
          childrenByParent={childrenByParent}
          depth={depth + 1}
          onSelect={onSelect}
          expandedParents={expandedParents}
          onToggleChildren={onToggleChildren}
        />
      ))}
    </>
  );
}

function ProjectThreads({ collapsed, items, children }: {
  collapsed: boolean; items: RemoteThread[];
  children: (roots: RemoteThread[], childrenByParent: Map<string, RemoteThread[]>) => React.ReactNode;
}) {
  // Large groups settle at their final height immediately to avoid laying out the whole list per frame.
  const compact = items.length <= 8;
  const [opened, setOpened] = useState(!collapsed);
  if (!collapsed && !opened) setOpened(true);
  const mounted = !collapsed || (compact && opened);
  // Don't allocate thread trees or thousands of React elements behind collapsed headings.
  const family = useMemo(() => {
    if (!mounted) return;
    const ids = new Set(items.map(thread => thread.id));
    const childrenByParent = new Map<string, RemoteThread[]>();
    const roots: RemoteThread[] = [];
    for (const thread of items) {
      if (!thread.parentThreadId || !ids.has(thread.parentThreadId)) roots.push(thread);
      else {
        const list = childrenByParent.get(thread.parentThreadId) ?? [];
        list.push(thread);
        childrenByParent.set(thread.parentThreadId, list);
      }
    }
    return { roots, childrenByParent };
  }, [items, mounted]);
  return <div className={compact ? 'project-disclosure disclosure-motion' : 'project-disclosure'} data-compact={compact}
    inert={collapsed} aria-hidden={collapsed}>
    <div className="project-threads">{family && children(family.roots, family.childrenByParent)}</div>
  </div>;
}

function RestoreGroup({ label, items, icon, isProject, onRestore }: {
  label: string; items: { id: string; title: string; detail?: string }[]; icon: React.ReactNode;
  isProject?: boolean; onRestore: (id: string) => void;
}) {
  if (!items.length) return null;
  return <section className="management-group">
    <h3>{label}<span>{items.length}</span></h3>
    <ul className="management-card">
      {items.map(item => <li key={item.id} className="management-item">
        <span className="management-icon" aria-hidden="true">{icon}</span>
        <div className="management-item-copy">
          <strong title={item.title}>{item.title}</strong>
          {item.detail && <small title={item.id}>{item.detail}</small>}
        </div>
        <button className="management-restore" type="button" aria-label={`恢复 ${item.title}`} onClick={() => onRestore(item.id)}>
          {isProject ? '恢复项目' : '恢复'}
        </button>
      </li>)}
    </ul>
  </section>;
}

const historyFilters: { value: HistoryVisibility; label: string; hint: string }[] = [
  { value: 'chats', label: '普通', hint: '隐藏闲置的审阅记录。' },
  { value: 'loaded', label: '已载入', hint: '同时隐藏未载入的历史对话。' },
  { value: 'all', label: '全部', hint: '显示所有对话，包括审阅记录。' },
];
const projectFilters = ['全部项目', '最近', '进行中', '待处理'];

// The expanded and compact thresholds must stay farther apart than the header
// height change. Otherwise a short list clamped to its new end toggles forever.
export function compactThreadTools(compact: boolean, top: number, range: number, searching: boolean) {
  if (searching || top <= 16) return false;
  return compact || (top >= 112 && range >= 192);
}

export function anchoredListScroll(top: number, before: number, after: number, range: number) {
  return Math.min(Math.max(0, range), Math.max(0, top + after - before));
}

export function ThreadList(props: ThreadListProps) {
  const { assistant, onChangeAssistant, returningFromThread, canCreate, onCreate, phase, phaseDetail, onReconnect } = props;
  const [swipe, setSwipe] = useState<string | null>(null);
  // Reset the list on account verification, but don't replay the page entrance
  // when the user has stayed on the same assistant throughout that check.
  const inlineConnection = phase === 'connecting' || (phase === 'connected' && !phaseDetail);
  const screen = useRef<HTMLElement>(null);
  const contentKey = JSON.stringify([assistant, props.markScope, props.accountKey, props.messageScope]);
  const previous = useRef({ assistant, contentKey });
  useLayoutEffect(() => {
    const last = previous.current;
    if (screen.current && last.contentKey !== contentKey) {
      screen.current.toggleAttribute('data-account-refresh', last.assistant === assistant);
    }
    previous.current = { assistant, contentKey };
  }, [assistant, contentKey]);
  return <main ref={screen} className="app-screen thread-screen" data-returning-from-thread={returningFromThread || undefined} onPointerDownCapture={event => {
    if (swipe && (!(event.target instanceof Element) || event.target.closest<HTMLElement>('[data-swipe-id]')?.dataset.swipeId !== swipe)) setSwipe(null);
  }}>
    <header className="top-bar main-top-bar thread-top-bar">
      <div className="app-identity">
        <span className="project-symbol" aria-hidden="true"><ChatIcon /></span>
        <div className="home-title"><h1>助手</h1>
          {inlineConnection && <ConnectionStatus phase={phase} detail={phaseDetail} compact onReconnect={onReconnect} />}
        </div>
      </div>
      <div className="top-actions">
        <button className="new-thread-button" type="button" onClick={() => onCreate()} disabled={!canCreate}>
          <PlusIcon /> <span>新聊天</span>
        </button>
      </div>
    </header>
    {!inlineConnection && <div className="status-row">
      <ConnectionStatus phase={phase} detail={phaseDetail} onReconnect={onReconnect} />
    </div>}
    <AssistantSwitcher assistant={assistant} onChange={provider => { setSwipe(null); onChangeAssistant(provider); }} />
    <ThreadListContent key={contentKey} {...props} swipe={swipe} setSwipe={setSwipe} />
  </main>;
}

function ThreadListContent({ projectSync, desktopProjects, assistant, accountKey, messageScope, markScope, canCreate, desktopAction, position, onConversationSearch, onArchives, onArchive, onRename, onDelete, quota, quotaPercent,
  quotaLabel, quotaUnlimited, quotaPending, onOpenQuota, listPending, listEmpty, listNotice, threads, attention, phase, onSelect, onCreate, hidden, hiddenThreads, removed, swipe, setSwipe }: ThreadListProps & {
  swipe: string | null;
  setSwipe: (id: string | null) => void;
}) {
  const owner = markScope || messageScope || accountKey;
  const rowHeights = position.current.rowHeights ??= new Map<string, number>();
  const visibilityKey = owner ? historyVisibilityKey + '.' + assistant + ':' + owner : historyVisibilityKey;
  const [visibility, setVisibility] = useState(() => readHistoryVisibility(visibilityKey));
  const marks = useThreadMarks(markScope);
  const art = useProjectArt(messageScope, assistant, markScope);
  const [menuKey, setMenuKey] = useState<string>();
  const draftPrefix = !messageScope ? '' : assistant === 'copilot'
    ? markScope && accountKey ? copilotDraftKey(messageScope, accountKey, '', '') : ''
    : composerDraftKey(messageScope, '');
  const draftKeys = useDraftKeys(draftPrefix);
  const rawId = (id: string) => assistant === 'copilot' ? id.slice('copilot:'.length) : id;
  const starred = new Set(marks.rows.filter(row => row.kind === 'star').map(row => row.id));
  const later = new Set(marks.rows.filter(row => row.kind === 'later').map(row => row.id));
  const badges = (id: string) => [
    draftKeys?.has(draftPrefix + rawId(id)) && '草稿', starred.has(rawId(id)) && '收藏', later.has(rawId(id)) && '稍后',
  ].filter((label): label is string => !!label);
  const actions = useRef<HTMLDialogElement>(null);
  const [target, setTarget] = useState<string>();
  const openMenu = (id: string) => { setSwipe(null); setTarget(id); };
  const press = useThreadPress(openMenu);
  const listRef = useRef<HTMLElement>(null);
  const searchTools = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(() => !!position.current.compact && !position.current.query);
  const anchor = useRef<{ y: number; scroll: number } | undefined>(undefined);
  const adjusted = useRef<number | undefined>(undefined);
  function resizeTools(next: boolean, preserve: boolean) {
    const list = listRef.current;
    if (next === compact) return;
    anchor.current = list && preserve ? { y: list.offsetTop, scroll: list.scrollTop } : undefined;
    position.current.compact = next;
    setCompact(next);
  }
  useLayoutEffect(() => {
    const list = listRef.current;
    const saved = anchor.current;
    anchor.current = undefined;
    if (!list || !saved) return;
    const delta = saved.y - list.offsetTop;
    list.scrollTop = anchoredListScroll(saved.scroll, saved.y, list.offsetTop, list.scrollHeight - list.clientHeight);
    adjusted.current = position.current.scrollTop = list.scrollTop;
    if (!delta || document.documentElement.dataset.motion === 'off' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const toolbar = searchTools.current?.parentElement;
    if (!toolbar?.animate) return;
    const duration = 175;
    const easing = 'cubic-bezier(.2,.7,.2,1)';
    const move = toolbar.animate([{ translate: '0 ' + delta + 'px' }, { translate: '0 0' }], { duration, easing });
    const reveal = compact ? list.animate([{ clipPath: 'inset(' + delta + 'px 0 0)' }, { clipPath: 'inset(0)' }], { duration, easing })
      : searchTools.current?.animate([{ opacity: 0 }, { opacity: 1 }], { duration, easing });
    return () => { move.cancel(); reveal?.cancel(); };
  }, [compact, position]);
  const revealTools = (focus = false) => {
    resizeTools(false, focus);
    if (focus) requestAnimationFrame(() => searchTools.current?.querySelector('input')?.focus({ preventScroll: true }));
  };
  const manageRef = useRef<HTMLDialogElement>(null);
  const filtersRef = useRef<HTMLDialogElement>(null);
  const scope = assistant === 'codex' ? accountKey : undefined;
  const [preferences, setPreferences] = useState(() => readProjectPreferences(scope));
  const { project, period, failed, pinned } = preferences;
  const narrowed = Boolean(project || failed || period !== 'all');
  const start = periodStart(period);
  useEffect(() => { saveProjectPreferences(scope, preferences); }, [scope, preferences]);
  const quotaSheet = useContentSheet(!!quotaPending);
  const [query, setQuery] = useState(position.current.query);
  const [removeTarget, setRemoveTarget] = useState<string | null>(null);
  const [hiddenAction, setHiddenAction] = useState<{ kind: 'project' | 'thread'; id: string }>();
  useEffect(() => {
    if (!hiddenAction) return;
    const timer = window.setTimeout(() => setHiddenAction(undefined), 6500);
    return () => window.clearTimeout(timer);
  }, [hiddenAction]);
  const [filter, setFilter] = useState(position.current.filter);
  const special = ['收藏', '稍后', '草稿'].includes(filter);
  const assistantName = assistant === 'copilot' ? 'Copilot' : assistant === 'antigravity' ? 'Antigravity' : 'Codex';
  const filters = assistant === 'copilot' ? projectFilters.slice(0, 3) : projectFilters;
  const quotaTitle = `${assistantName} 额度`;
  const emptyHint = phase !== 'connected' ? '连接就绪后会同步历史对话。'
    : canCreate ? '点「新聊天」开始任务。'
    : assistant === 'antigravity' ? '请在电脑上安装并登录 Antigravity CLI。'
    : undefined;

  const loaded = threads.length > 0;
  useLayoutEffect(() => {
    if (loaded && listRef.current) listRef.current.scrollTop = position.current.scrollTop;
  }, [position, loaded]);

  const updateQuery = (next: string) => {
    revealTools();
    setSwipe(null);
    position.current.query = next;
    setQuery(next);
    position.current.scrollTop = 0;
    if (listRef.current) listRef.current.scrollTop = 0;
  };

  const updateFilter = (next: string) => {
    revealTools();
    setSwipe(null);
    if (failed && (next === '进行中' || next === '待处理')) setPreferences(prev => ({ ...prev, failed: false }));
    position.current.filter = next;
    setFilter(next);
    position.current.scrollTop = 0;
    if (listRef.current) listRef.current.scrollTop = 0;
  };
  const [expandedParents, setExpandedParents] = useState(position.current.expandedParents);
  const [projectCollapsePreferences, setProjectCollapsePreferences] = useState<ProjectCollapsePreferences>(
    () => readProjectCollapsePreferences(),
  );
  useEffect(() => {
    writeProjectCollapsePreferences(projectCollapsePreferences);
  }, [projectCollapsePreferences]);

  const toggleChildren = (threadId: string) => {
    const next = new Set(position.current.expandedParents);
    if (next.has(threadId)) next.delete(threadId);
    else next.add(threadId);
    position.current.expandedParents = next;
    setExpandedParents(next);
  };

  const labels = useMemo(() => projectCatalog(threads.flatMap(thread => !thread.projectless && thread.projectLabel
    ? [{ path: thread.projectRoot || thread.cwd, name: thread.projectLabel }] : [])), [threads]);
  const projectName = (path: string) => labels.get(projectPathKey(path)) || directoryName(path);
  const visible = useMemo(() => threads.filter(thread => {
    if (!visibleInHistory(thread, visibility)) return false;
    if (hiddenThreads.isHidden(thread.id)) return false;
    if (!thread.projectless && ((thread.projectId && hidden.isHidden('desktop:' + thread.projectId)) || hidden.isHidden(thread.cwd) || (thread.projectRoot && hidden.isHidden(thread.projectRoot)))) return false;
    return true;
  }), [threads, hidden, hiddenThreads, visibility]);
  const active = target && visible.find(item => item.id === target);
  const activeId = active ? active.id : undefined;
  useMenuSource(listRef, activeId, 'thread');
  useLayoutEffect(() => {
    if (activeId && !actions.current?.open) actions.current?.showModal();
    if (target && !activeId) setTarget(undefined);
  }, [activeId, target]);
  const handoff = (operation: () => void) => {
    closeDialogForHandoff(actions.current);
    setTarget(undefined);
    operation();
  };
  const groups = useMemo(() => {
    const list = groupThreadsByCwd(visible, removed.isHidden);
    if (!pinned.length) return list;
    const order = new Map(pinned.map((id, index) => [id, index]));
    const rank = (group: ProjectThreadGroup) => order.get(projectKey(group.cwd, group.items[0])) ?? pinned.length;
    return list.sort((a, b) => rank(a) - rank(b));
  }, [visible, removed, pinned]);
  const filtered = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return visible.filter(thread => {
      if (narrowed && !matchesProjectFilters(thread, projectKey(projectDirectory(thread, removed.isHidden), thread), preferences, start)) return false;
      if (filter === '进行中' && thread.state !== 'running') return false;
      if (filter === '待处理' && !attention[thread.id]) return false;
      if (special && !badges(thread.id).includes(filter)) return false;
      return !term || [thread.title, thread.projectLabel, thread.projectRoot, thread.cwd, thread.preview, thread.agentNickname].some(value => value?.toLocaleLowerCase().includes(term));
    });
  }, [visible, query, filter, attention, narrowed, preferences, start, removed, special, draftKeys, marks.rows]);
  const titles = useMemo(() => new Map(threads.map(thread => [thread.id, thread.title])), [threads]);
  const flatList = narrowed || filter !== '全部项目' || Boolean(query.trim());
  const recent = useMemo(() => flatList ? [...filtered].sort((a, b) => b.updatedAt - a.updatedAt) : [], [filtered, flatList]);
  const options = assistant === 'codex' ? groups.map(({ cwd, items }) => ({
    id: projectKey(cwd, items[0]), title: cwd === NO_PROJECT ? NO_PROJECT : items[0].projectLabel || projectName(cwd), cwd,
  })) : [];
  const titleCounts = new Map<string, number>();
  for (const option of options) titleCounts.set(option.title, (titleCounts.get(option.title) ?? 0) + 1);
  const selected = options.find(option => option.id === project);
  const summary = [special && filter, project && (selected?.title || '项目暂无对话'), period !== 'all' && projectPeriods[period], failed && '失败'].filter(Boolean).join(' · ');
  const changePreferences = (values: Partial<typeof preferences>) => {
    setPreferences(prev => ({ ...prev, ...values }));
    updateFilter(values.failed && (filter === '进行中' || filter === '待处理') ? '全部项目' : filter);
  };

  const collapseKey = (cwd: string) => scope ? `${scope}:${cwd}` : owner ? `${assistant}:${owner}:${cwd}` : `${assistant}:${cwd}`;
  const collapsedFor = (cwd: string, items: RemoteThread[], preferences: ProjectCollapsePreferences) => {
    const value = preferences[collapseKey(cwd)] ?? preferences[assistant === 'copilot' ? `copilot:${cwd}` : cwd];
    return typeof value === 'boolean' ? value : projectCollapsed(cwd, items, {});
  };
  const toggleProject = (cwd: string, items: RemoteThread[]) => {
    setProjectCollapsePreferences(current => ({ ...current, [collapseKey(cwd)]: !collapsedFor(cwd, items, current) }));
  };

  const catalogRow = (key: string) => desktopProjects?.find(row => 'desktop:' + row.id === key);
  function restoreInfo(id: string) {
    const row = catalogRow(id);
    return { id, title: row?.name || (id.startsWith('desktop:') ? '未同步的项目' : projectName(id)),
      detail: row ? row.rootPaths.join(' · ') : id.startsWith('desktop:') ? '项目编号 ' + id.slice(8) : compactPath(id) };
  }
  const menuGroup = menuKey && groups.find(({ cwd, items }) => projectKey(cwd, items[0]) === menuKey);
  useEffect(() => {
    if (menuKey && !menuGroup) setMenuKey(undefined);
  }, [menuGroup, menuKey]);
  const projectActions = (_cwd: string, key: string, isPinned = pinned.includes(key)) => [
    ...(assistant === 'codex' ? [{ label: isPinned ? '取消置顶' : '置顶', tone: 'pin' as const, icon: <PinIcon />,
      onSelect: () => changePreferences({ pinned: togglePin(pinned, key) }) }] : []),
    { label: '隐藏', tone: 'hide' as const, icon: <EyeIcon off />, onSelect: () => { hidden.setHidden(key, true); setHiddenAction({ kind: 'project', id: key }); } },
    { label: '移除', tone: 'archive' as const, icon: <ArchiveIcon />, onSelect: () => setRemoveTarget(key) },
  ];
  const wrapThread = (thread: RemoteThread, card: React.ReactNode) => {
    const id = `thread:${thread.id}`;
    return <SwipeActions id={id} open={swipe === id} onChange={setSwipe} actions={[
      { label: '隐藏', tone: 'hide', icon: <EyeIcon off />, onSelect: () => { hiddenThreads.setHidden(thread.id, true); setHiddenAction({ kind: 'thread', id: thread.id }); } },
      ...(onArchive && thread.assistant !== 'antigravity' ? [{ label: '归档', tone: 'archive' as const, icon: <ArchiveIcon />, onSelect: () => onArchive(thread) }] : []),
      ...(onDelete && (assistant === 'copilot' || thread.assistant === 'antigravity') ? [{ label: '删除', tone: 'delete' as const, icon: <TrashIcon />, onSelect: () => onDelete(thread) }] : []),
    ]}>{card}</SwipeActions>;
  };

  return (
    <>
      {active && <AssistantSettingsSheet className="thread-actions-sheet" dialogRef={actions} titleId="thread-action-title"
        title="对话操作" closeLabel="关闭对话操作" onClosed={() => setTarget(undefined)}>
        <strong className="thread-action-title">{active.title || '未命名任务'}</strong>
        <div className="thread-actions-list">
          {markScope && <><button type="button" aria-pressed={marks.has(rawId(active.id), 'star')}
            onClick={() => marks.toggle(rawId(active.id), 'star')}>{marks.has(rawId(active.id), 'star') ? '取消收藏' : '收藏对话'}</button>
            <button type="button" aria-pressed={marks.has(rawId(active.id), 'pin')}
              onClick={() => marks.toggle(rawId(active.id), 'pin')}>{marks.has(rawId(active.id), 'pin') ? '取消工作台固定' : '固定到工作台'}</button>
            <button type="button" aria-pressed={marks.has(rawId(active.id), 'later')}
              onClick={() => marks.toggle(rawId(active.id), 'later')}>{marks.has(rawId(active.id), 'later') ? '从稍后移除' : '稍后处理'}</button></>}
          {onRename && <button type="button" onClick={() => handoff(() => onRename(active))}><EditIcon />重命名</button>}
          <button type="button" onClick={() => handoff(() => {
            hiddenThreads.setHidden(active.id, true);
            setHiddenAction({ kind: 'thread', id: active.id });
          })}><EyeIcon off />隐藏</button>
          {onArchive && active.assistant !== 'antigravity' && <button type="button"
            onClick={() => handoff(() => onArchive(active))}><ArchiveIcon />归档</button>}
          {onDelete && (assistant === 'copilot' || active.assistant === 'antigravity') &&
            <button type="button" className="thread-delete" onClick={() => handoff(() => onDelete(active))}><TrashIcon />删除</button>}
        </div>
        {marks.error && <p role="alert">{marks.error}</p>}
      </AssistantSettingsSheet>}
      <div className="thread-browser" data-compact={compact || undefined}>
        <div className="project-search-row" ref={searchTools} hidden={compact}>
          <SearchField label="搜索项目或对话" placeholder="搜索项目、对话或消息" value={query} onChange={updateQuery} />
          {assistant === 'codex' && <button type="button" className="nav-icon-button project-management-button codex-filter-open"
            data-active={narrowed} aria-label={narrowed ? `筛选对话，${summary}` : '筛选对话'} aria-haspopup="dialog"
            onClick={() => filtersRef.current?.showModal()}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="M3 7h4m5 0h9M3 17h9m5 0h4" /><circle cx="9.5" cy="7" r="2.5" /><circle cx="14.5" cy="17" r="2.5" />
            </svg>
          </button>}
          <button type="button" className="nav-icon-button project-management-button" title="管理项目与对话"
            aria-label="管理项目与对话" aria-haspopup="dialog" onClick={() => manageRef.current?.showModal()}><MoreIcon /></button>
        </div>
        <nav className="segmented-controls project-filters" style={{ '--segments': filters.length } as CSSProperties}
          data-selected={Math.max(0, filters.indexOf(filter))} data-special={special || undefined} aria-label="对话筛选">{filters.map(label =>
          <button key={label} type="button" aria-pressed={label === filter} onClick={() => { if (label !== filter) updateFilter(label); }}>{label}</button>
        )}</nav>
        <div className="project-list-toolbar">
          {narrowed || special ? <button type="button" className="codex-clear-filter" aria-label={`清除筛选，${summary}，${filtered.length} 个对话`}
            onClick={() => { changePreferences(clearFilters); if (special) updateFilter('全部项目'); }}>
            <span>{summary}</span> · {filtered.length} <CloseIcon />
          </button> : listPending ? <div className="project-counts" aria-busy="true"><span role="status">{assistant === 'copilot' ? '正在读取 Copilot 状态…' : '正在读取对话…'}</span></div>
            : <div className="project-counts">
            {!flatList && <span>{groups.filter(group => group.cwd !== NO_PROJECT).length} 个项目</span>}
            <span>{filtered.length} 个对话</span>
          </div>}
          <div className="project-list-actions">
            {compact && <button type="button" className="nav-icon-button show-thread-tools" aria-label="展开搜索与管理"
              onClick={() => revealTools(true)}><SearchIcon /></button>}
            {desktopAction}
            {!quota && listPending && assistant === 'copilot' && <span className="nav-icon-button quota-button" aria-hidden="true">
              <span className="quota-ring" data-known="false"><span>–</span></span>
            </span>}
            {quota && <button type="button" className="nav-icon-button quota-button" title={quotaLabel ?? quotaTitle} aria-label={`查看 ${quotaTitle}，${quotaLabel ?? (assistant === 'copilot' ? '' : assistant === 'antigravity' ? 'Gemini 周额度' : '5 小时额度')}${quotaUnlimited ? '不限额' : quotaPercent === undefined ? '暂不可用' : `剩余 ${quotaPercent}%`}`}
              aria-haspopup="dialog" aria-busy={quotaSheet.waiting || undefined}
              onClick={() => { quotaSheet.request(); if (!quotaPending) onOpenQuota?.(); }}>
              <span className="quota-ring" data-known={quotaPercent !== undefined} aria-hidden="true" style={{ '--quota-fill': `${quotaPercent ?? 0}%` } as CSSProperties}>
                <span>{quotaSheet.waiting ? '…' : quotaUnlimited ? '∞' : quotaPercent === undefined ? '–' : `${quotaPercent}%`}</span>
              </span>
            </button>}
          </div>
        </div>
        {listNotice}
      </div>

      {assistant === 'codex' && <AssistantSettingsSheet dialogRef={filtersRef} titleId="project-filters-title"
        title="筛选对话" closeLabel="关闭筛选" onClosed={() => {}}>
        <div className="codex-filter-fields">
          <label>项目
            <select value={project} onChange={event => changePreferences({ project: event.target.value })}>
              <option value="">全部项目</option>
              {project && !selected && <option value={project}>所选项目暂无对话</option>}
              {options.map(({ id, title, cwd }) => <option key={id} value={id}>{title}
                {cwd !== NO_PROJECT && (titleCounts.get(title) ?? 0) > 1 ? ' · ' + compactPath(cwd) : ''}
              </option>)}
            </select>
          </label>
          <label>最后更新
            <select value={period} onChange={event => changePreferences({ period: event.target.value as ProjectPeriod })}>
              {Object.entries(projectPeriods).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label>仅看失败的对话
            <input type="checkbox" checked={failed} onChange={event => changePreferences({ failed: event.target.checked })} />
          </label>
          <div>
            <button type="button" className="secondary-button" disabled={!narrowed} onClick={() => changePreferences(clearFilters)}>重置</button>
            <button type="button" className="primary-button" onClick={() => filtersRef.current?.close()}>查看 {filtered.length} 个对话</button>
          </div>
        </div>
      </AssistantSettingsSheet>}
      {quota && <AssistantSettingsSheet dialogRef={quotaSheet.dialog} titleId="project-quota-title" title={quotaTitle} closeLabel="关闭额度"
        onClosed={quotaSheet.close}>{quotaSheet.visible && quota}</AssistantSettingsSheet>}
      <dialog className="session-dialog management-dialog" ref={manageRef} data-draggable-sheet aria-labelledby="project-management-title"
        onClick={event => { if (event.target === event.currentTarget) manageRef.current?.close(); }}>
        <SheetGrip dialogRef={manageRef} />
        <div className="session-sheet list-management">
          <header className="sheet-title-row">
            <h2 id="project-management-title">管理项目与对话</h2>
            <button className="icon-button nav-icon-button" type="button" aria-label="关闭管理" onClick={() => manageRef.current?.close()}><CloseIcon /></button>
          </header>
          <div className="management-body">
            <div className="thread-actions-list thread-view-options" role="group" aria-label="个人对话筛选">
              {[...(markScope ? ['收藏', '稍后'] : []), '草稿'].map(label =>
                <button type="button" key={label} aria-pressed={filter === label} onClick={() => {
                  manageRef.current?.close();
                  updateQuery('');
                  setPreferences(prev => ({ ...prev, ...clearFilters }));
                  updateFilter(filter === label ? '全部项目' : label);
                }}>{label}</button>)}
            </div>
            {(onConversationSearch || onArchives) && <div className="management-card management-links">
              {onConversationSearch && <button type="button" className="management-row" aria-haspopup="dialog" onClick={() => {
                closeDialogForHandoff(manageRef.current);
                onConversationSearch();
              }}><span className="management-icon"><SearchIcon /></span><strong>跨助手搜索与收藏</strong><ChevronRightIcon /></button>}
              {onArchives && <button type="button" className="management-row" onClick={() => {
                closeDialogForHandoff(manageRef.current);
                onArchives();
              }}><span className="management-icon"><ArchiveIcon /></span><strong>已归档对话</strong><ChevronRightIcon /></button>}
            </div>}
            <fieldset className="management-filter">
              <legend>对话显示</legend>
              <div className="management-segments"
                data-selected={historyFilters.findIndex(item => item.value === visibility)}>
                {historyFilters.map(({ value, label }) => <label key={value}>
                  <input type="radio" name="history-visibility" value={value} checked={visibility === value}
                    onChange={() => {
                      setVisibility(value);
                      try { browserStorage()?.setItem(visibilityKey, value); } catch { /* Keep the in-memory choice. */ }
                    }} />
                  <span>{label}</span>
                </label>)}
              </div>
              <p>{historyFilters.find(filter => filter.value === visibility)?.hint}</p>
            </fieldset>
            <RestoreGroup label="已隐藏项目" items={hidden.paths.map(restoreInfo)}
              icon={<FolderIcon />} onRestore={path => hidden.setHidden(path, false)} />
            <RestoreGroup label="已隐藏对话" items={hiddenThreads.paths.filter(id => (id.startsWith('copilot:') ? 'copilot' : id.startsWith('antigravity:') ? 'antigravity' : 'codex') === assistant)
              .map(id => ({ id, title: titles.get(id) || '隐藏的对话' }))}
              icon={<ChatIcon />} onRestore={id => hiddenThreads.setHidden(id, false)} />
            <RestoreGroup label="已移除项目卡片" items={removed.paths.map(restoreInfo)}
              icon={<FolderIcon />} isProject onRestore={path => removed.setHidden(path, false)} />
          </div>
        </div>
      </dialog>
      {menuKey && menuGroup && <ProjectMenu key={menuKey} sync={projectSync} roots={catalogRow(menuKey)?.rootPaths} online={phase === 'connected'} project={menuKey} art={art}
        title={menuGroup.items[0]?.projectLabel || projectName(menuGroup.cwd)}
        actions={projectActions(menuGroup.cwd, menuKey)} onClosed={() => setMenuKey(undefined)} />}
      {removeTarget && <ConfirmationDialog title="移除项目卡片？" icon={<ArchiveIcon />} confirmLabel="移除项目卡片"
        onConfirm={() => removed.setHidden(removeTarget, true)} onClose={() => setRemoveTarget(null)}>
        <p><strong>{restoreInfo(removeTarget).title}</strong> 的项目卡片将从手机列表移除。对话会显示在「无项目对话」，电脑目录会保留。</p>
        <p>可在「管理 → 已移除项目卡片」恢复。</p>
      </ConfirmationDialog>}

      <section ref={listRef} className="thread-list" aria-label="任务列表" {...press}
        onScroll={event => {
          const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
          if (!loaded) return;
          position.current.scrollTop = scrollTop;
          const correcting = adjusted.current === scrollTop;
          adjusted.current = undefined;
          if (correcting) return;
          const next = compactThreadTools(compact, scrollTop, scrollHeight - clientHeight,
            Boolean(query || searchTools.current?.contains(document.activeElement)));
          resizeTools(next, true);
        }}>
        {threads.length === 0 && listPending ? null : threads.length === 0 ? listEmpty ?? (
          <div className="empty-state">
            <AssistantIllustration assistant={assistant} />
            <h2>{phase === 'connected' ? '暂无对话' : `正在连接 ${assistantName}`}</h2>
            {emptyHint && <p>{emptyHint}</p>}
          </div>
        ) : !filtered.length ? (
          <div className="empty-state"><AssistantIllustration assistant={assistant} search /><h2>没有匹配的对话</h2>{visibility !== 'all' && <p>可在「管理 → 对话显示」中查看隐藏的记录。</p>}<button className="secondary-button" onClick={() => { updateQuery(''); updateFilter('全部项目'); setPreferences(prev => ({ ...prev, ...clearFilters })); }}>查看全部项目</button></div>
        ) : flatList ? <ThreadWindow rows={recent} scroll={listRef} heights={rowHeights} estimate={92}>{thread => (
          <div key={thread.id} className="recent-thread"><small>{projectDirectory(thread, removed.isHidden) === NO_PROJECT ? NO_PROJECT : thread.projectLabel || projectName(thread.projectRoot || thread.cwd)}</small>
            <ThreadRow thread={thread} attention={filter === '待处理' ? attention[thread.id] : undefined}
              childrenByParent={emptyChildren} depth={0} onSelect={onSelect} expandedParents={expandedParents} onToggleChildren={toggleChildren} onMenu={openMenu} badges={badges(thread.id)} wrap={wrapThread} />
          </div>
        )}</ThreadWindow> : groups.map(({ cwd, items }) => {
          const key = projectKey(cwd, items[0]);
          const isPinned = pinned.includes(key);
          const title = cwd === NO_PROJECT ? NO_PROJECT : items[0]?.projectLabel || projectName(cwd);
          const collapsed = collapsedFor(key, items, projectCollapsePreferences);
          const unread = collapsed ? items.reduce((sum, thread) => sum + thread.unread, 0) : 0;
          const id = `project:${key}`;
          const group = (
            <section className={`project-group ${collapsed ? 'project-group-collapsed' : ''}`}>
              <header className="project-heading">
                <button
                  className="project-heading-button"
                  type="button"
                  onClick={() => toggleProject(key, items)}
                  aria-expanded={!collapsed}
                  aria-keyshortcuts={cwd !== NO_PROJECT ? 'ArrowLeft' : undefined}
                  aria-label={`${title}，${isPinned ? '已置顶，' : ''}${items.length} 个任务，${unread ? unread + ' 条未读，' : ''}${collapsed ? '展开目录' : '折叠目录'}`}
                >
                  {cwd === NO_PROJECT ? <span className="project-symbol"><ChatIcon /></span> :
                    <ProjectArt id={art.id(key)} cover={art.get(key)} pin={isPinned && <PinIcon />} />}
                  <span className="project-heading-copy">
                    <strong>{title}</strong>
                    {assistant !== 'copilot' && cwd !== NO_PROJECT && <code title={cwd}>{compactPath(cwd)}</code>}
                  </span>
                  <span className="project-heading-meta">
                    {unread ? <UnreadBadge count={unread} /> : <span className="project-task-count">{items.length}</span>}
                    <ChevronDownIcon className="project-chevron" />
                  </span>
                </button>
                <button className="project-new nav-icon-button" type="button" aria-label={`在 ${title} 新建对话`} disabled={!canCreate} onClick={() => onCreate(cwd === NO_PROJECT ? undefined : cwd)}><PlusIcon /></button>
                {cwd !== NO_PROJECT && <button className="project-hide nav-icon-button" type="button" data-swipe-toggle aria-label={`${title} 的项目菜单`}
                  aria-haspopup="dialog" aria-expanded={menuKey === key} onClick={() => { setSwipe(null); setMenuKey(key); }}><MoreIcon /></button>}
              </header>
              <ProjectThreads collapsed={collapsed} items={items}>
                {(roots, childrenByParent) => <ThreadWindow rows={roots} scroll={listRef} heights={rowHeights} estimate={67}>{thread => (
                  <ThreadRow key={thread.id} thread={thread} childrenByParent={childrenByParent} depth={0} onSelect={onSelect} expandedParents={expandedParents} onToggleChildren={toggleChildren} onMenu={openMenu} badges={badges(thread.id)} wrap={wrapThread} />
                )}</ThreadWindow>}
              </ProjectThreads>
            </section>
          );
          return cwd === NO_PROJECT ? <div key={cwd}>{group}</div> :
            <SwipeActions key={id} id={id} open={swipe === id} onChange={setSwipe} project actions={projectActions(cwd, key, isPinned)}>{group}</SwipeActions>;
        })}
      </section>
      {hiddenAction && <FloatingNotice><div className="hidden-undo-toast">
        <span role="status">{hiddenAction.kind === 'project' ? '已隐藏项目' : '已隐藏对话'}</span>
        <button type="button" onClick={() => {
          (hiddenAction.kind === 'project' ? hidden : hiddenThreads).setHidden(hiddenAction.id, false);
          setHiddenAction(undefined);
        }}>撤销</button>
      </div></FloatingNotice>}
    </>
  );
}
