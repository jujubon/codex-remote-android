import { useInitialSceneReady } from './lib/appearance';
import { withUnread } from './lib/unread';
import { TransferContext, useTransferDesk } from './hooks/useTransferDesk';
import { clearReceipts } from './lib/fileCenter';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MailTodo } from '@codex-mobile/protocol';
import { ArchiveDialog, type ArchiveTarget } from './components/ArchiveDialog';
import { AntigravityDeleteDialog, type AntigravityDeleteTarget } from './components/AntigravityDeleteDialog';
import { stopCrossNetworkReader } from './lib/phoneReader';
import { HomeNav, type HomePage } from './components/HomeNav';
import { requestSheetClose } from './lib/sheetClose';
import { HomeNoticeStack } from './components/HomeNoticeStack';
import { CloseIcon } from './components/Icons';
import { chatDirectories, copilotProjectNames } from './lib/chatLocation';
import { projectCatalog } from './lib/hostPath';
import { clearProjectCovers } from './lib/projectCovers';
import { clearThreadMarks } from './lib/threadMarks';
import { emptyHub, type HubResult } from './lib/conversationHub';
import { forgetRouteHistory } from './lib/sessionTools';
import { useRouteJournal } from './hooks/useRouteJournal';
import { clearMessageBookmarks, copilotBookmarkScope } from './lib/messageBookmarks';
import type { TodoSource } from './lib/personalTodos';
import { WorkbenchScreen } from './components/WorkbenchScreen';
import { CardArrival, useConversationTransition } from './components/ConversationTransition';
import { conversationCardKey, type CardList } from './lib/conversationCard';
import type { TrainingPhotoEvidence } from '@codex-mobile/protocol';
import { RenameThreadDialog, type RenameThreadTarget } from './components/RenameThreadDialog';
import { AssistantSwitchOrigin, type AssistantPage } from './components/AssistantSwitcher';
import { CopilotUsage, copilotQuotaSummary } from './components/CopilotUsage';
import { projectOwners, copilotVisibilityScope, readThreadVisibility, useHiddenProjects, useHiddenThreads, useRemovedProjects } from './lib/hiddenProjects';
import { displayThreadProjects } from './lib/threadProjects';
import { composerDraftKey, forgetComposerDrafts, saveComposerDraft } from './lib/composerDraft';
import { emptyAttachmentDraft, forgetAttachmentDrafts, saveAttachmentDraft } from './lib/attachmentDrafts';
import { loadAttachmentCleanupPreference, saveAttachmentCleanupPreference } from './lib/attachmentPreferences';
import { cacheScope } from './lib/remoteCache';
import { useRemote } from './hooks/useRemote';
import { clearRemoteConfig, loadRemoteConfig, setRouteMode, type RemoteConfig } from './lib/configStore';
import { isPairedDeviceToken } from './lib/devicePairing';
import { initializeNotifications } from './lib/notifications';
import { loadInboxImage, type InboxFile } from './lib/deviceTools';
import { InboxDestination } from './components/InboxDestination';
import { StartupUpdateDialog } from './components/StartupUpdateDialog';
import { useAntigravityUsage } from './hooks/useAntigravityUsage';
import { useAntigravityModels } from './hooks/useAntigravityModels';
import { useStartupUpdate } from './hooks/useStartupUpdate';
import { useLocalWorkbench, useWorkbenchActivity, useWorkbenchStartup } from './hooks/useWorkbenchActivity';
import { useAndroidEntryNavigation } from './hooks/useAndroidEntryNavigation';
import { publishWidgetTraining } from './lib/todayWidget';
import { loadTraining } from './lib/trainingStore';
import type { AttentionTarget } from './lib/attention';
import { CodexBackground, resumeBackgroundRuntime, startBackgroundRuntime, updateBackgroundThread } from './lib/background';
import { compareReleaseVersions, type StartupUpdate } from './lib/updates';
import { assistantQuotaLabel, assistantQuotaPercent, codexWeeklyPercent, homeQuotaPercent, isCodexPro } from './lib/usageDisplay';
import { privateJournal, supportsPrivateNotes } from './lib/privateNotes';
import { openWorkbenchMail, selectHomePage, workbenchMailBackPage, type WorkbenchRoute } from './lib/workbenchNavigation';

// Keep the existing cascade: shared chrome, theme, then screen-specific styles.
// Primary routes mount on the first commit, without an interim Suspense layout.
import './styles.css';
import './mobile-theme.css';
import './workbench.css';
import './appearance.css';
import './interaction-feedback.css';
import './landscape.css';
import { SetupScreen } from './components/SetupScreen';
import { ThreadList, type ThreadListPosition } from './components/ThreadList';
import { CopilotScreen, type CopilotOverview } from './components/CopilotScreen';
import { TrainingScreen } from './components/TrainingScreen';
import { TodoScreen } from './components/TodoScreen';
import { ConversationScreen } from './components/ConversationScreen';
import { NotesScreen } from './components/NotesScreen';
import { ComputerScreen, type ComputerSection } from './components/ComputerScreen';
import { TaskCenter } from './components/TaskCenter';
import { CampusMailScreen } from './components/CampusMailScreen';
import { AccountUsagePanel } from './components/AccountUsagePanel';
import { AssistantDesktopAction } from './components/AssistantDesktopAction';
import { DevicePowerDialog } from './components/DeviceTools';

const assistantPageKey = 'codex-mobile.assistant-page.v1';
type HubPage = 'workbench' | AssistantPage;

const NewThreadSheet = lazy(() => import('./components/NewThreadSheet').then(module => ({ default: module.NewThreadSheet })));
const ConversationHub = lazy(() => import('./components/ConversationHub').then(m => ({ default: m.ConversationHub })));
const NotificationCenterSheet = lazy(() => import('./components/NotificationCenterSheet').then(m => ({ default: m.NotificationCenterSheet })));
function savedAssistantPage(): AssistantPage {
  try {
    const page = localStorage.getItem(assistantPageKey);
    return page === 'antigravity' || page === 'copilot' ? page : 'codex';
  }
  catch { return 'codex'; }
}

function emptyListPosition(): ThreadListPosition {
  return { query: '', filter: '全部项目', scrollTop: 0, expandedParents: new Set() };
}

export function popThreadBackStack(stack: string[]): { previousThreadId: string | null; remaining: string[] } {
  if (stack.length === 0) return { previousThreadId: null, remaining: [] };
  return { previousThreadId: stack.at(-1) ?? null, remaining: stack.slice(0, -1) };
}

export function App() {
  const [config, setConfig] = useState<RemoteConfig | null | undefined>(undefined);
  const [showSettings, setShowSettings] = useState(false);
  const clearingRemoteData = useRef(false);
  const [deleteAttachmentsAfterTurn, setDeleteAttachmentsAfterTurn] = useState<boolean>();
  const [homeRoute, setHomeRoute] = useState<WorkbenchRoute>({ page: 'workbench' });
  const { page: homePage, computerSection, mail: mailRoute, todoId: todoTarget } = homeRoute;
  const workbenchScroll = useRef(0);
  const expandedTasks = useRef({ running: false, pending: false });
  const hubPosition = useRef(emptyHub());
  const returnToHub = useRef<HubPage | undefined>(undefined);
  const [hubPage, setHubPage] = useState<HubPage>();
  const [messageFocus, setMessageFocus] = useState<TodoSource>();
  const [notificationTarget, setNotificationTarget] = useState<{ id?: string }>();
  const [notePhoto, setNotePhoto] = useState<File>();
  const [initialNote, setInitialNote] = useState<string>();
  const [reviewPrompt, setReviewPrompt] = useState<string>();
  const [copilotReview, setCopilotReview] = useState<{ login: string; text: string; id: string }>();
  const notesOrigin = useRef<'workbench' | 'training' | 'todos'>('workbench');
  const [startTrainingInAnalysis, setStartTrainingInAnalysis] = useState(false);
  const [trainingPhotoEvidence, setTrainingPhotoEvidence] = useState<{ scope: string; evidence: TrainingPhotoEvidence }>();
  const [updatesExpanded, setUpdatesExpanded] = useState(false);
  const visiblePage = computerSection ? 'computer' : homePage;
  const [returningToComputer, setReturningToComputer] = useState(false);
  const returnToWorkbench = useRef(false);
  const [returningToList, setReturningToList] = useState(false);
  const [tabDestination, setTabDestination] = useState<HomePage>();
  useEffect(() => {
    const root = document.documentElement;
    const keyboard = (event: KeyboardEvent) => {
      if (!event.isComposing && /^(Arrow\w+|Enter|Escape|Tab| )$/.test(event.key)) root.dataset.keyNavigation = '';
    };
    const pointer = () => { delete root.dataset.keyNavigation; };
    document.addEventListener('keydown', keyboard, true);
    document.addEventListener('pointerdown', pointer, true);
    return () => {
      document.removeEventListener('keydown', keyboard, true);
      document.removeEventListener('pointerdown', pointer, true);
      pointer();
    };
  }, []);
  const [todoFilter, setTodoFilter] = useState<MailTodo['state']>('pending');
  const [startupUpdateHandled, setStartupUpdateHandled] = useState(false);
  const [requestedUpdate, setRequestedUpdate] = useState<StartupUpdate>();
  const lastAssistantPage = useRef<AssistantPage>(savedAssistantPage());
  const switchOrigin = useRef<string | null>(null);
  const [copilotConversation, setCopilotConversation] = useState<string>();
  const [copilotProject, setCopilotProject] = useState<{ scope: string; login: string; name: string }>();
  const [copilotOverview, setCopilotOverview] = useState<CopilotOverview>();
  const copilotFromWorkbench = useRef(false);
  const [taskPowerThreadId, setTaskPowerThreadId] = useState<string | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<ArchiveTarget | null>(null);
  const [renameTarget, setRenameTarget] = useState<RenameThreadTarget>();
  const [deleteAntigravityTarget, setDeleteAntigravityTarget] = useState<AntigravityDeleteTarget>();
  const [showNewThread, setShowNewThread] = useState(false);
  const [newDirectory, setNewDirectory] = useState<string>();
  const [newAssistant, setNewAssistant] = useState<AssistantPage>('codex');
  const [backgroundError, setBackgroundError] = useState('');
  const [inboxSelection, setInboxSelection] = useState<{ files: InboxFile[]; threadId?: string; scope: string }>();
  const [attention, setAttention] = useState<{ threadId: string; target: AttentionTarget }>();
  const [selectedAgentByThread, setSelectedAgentByThread] = useState<Record<string, string | null>>({});
  const threadBackStackRef = useRef<string[]>([]);
  const codexPosition = useRef<ThreadListPosition>(emptyListPosition());
  const copilotPosition = useRef<ThreadListPosition>(emptyListPosition());
  const antigravityPosition = useRef<ThreadListPosition>(emptyListPosition());
  const remote = useRemote(config ?? null, deleteAttachmentsAfterTurn === true);
  const pairedDevice = isPairedDeviceToken(config?.pairingToken);
  const grants = remote.deviceAccess?.permissions;
  const canWriteChat = !pairedDevice || grants?.includes('chat') === true;
  const canTransfer = !pairedDevice || grants?.includes('files') === true;
  const canControl = !pairedDevice || grants?.includes('control') === true;
  const deviceConfig = useMemo(() => config && remote.connectionUrl && config.serverUrl !== remote.connectionUrl
    ? { ...config, serverUrl: remote.connectionUrl } : config, [config, remote.connectionUrl]);
  const activityConfig = !pairedDevice && remote.phase === 'connected' && visiblePage === 'workbench' && !remote.selectedThreadId ? deviceConfig : undefined;
  const copilotSupported = !pairedDevice && (compareReleaseVersions(remote.hostVersion, '1.19.0') ?? -1) >= 0;
  const needsCopilotThreads = visiblePage === 'todos' || (hubPage !== undefined && hubPage !== 'workbench');
  const workbenchActivity = useWorkbenchActivity(activityConfig, config ? cacheScope(config.serverUrl, config.pairingToken) : '',
    remote.mailRevision, copilotSupported, !pairedDevice && remote.phase === 'connected'
      && (needsCopilotThreads || remote.selectedThreadId) ? deviceConfig : undefined, needsCopilotThreads);
  const { copilotUsage, refreshCopilot, copilotLogin } = workbenchActivity;
  const messageScope = config ? cacheScope(config.serverUrl, config.pairingToken) : '';
  const transfers = useTransferDesk(canTransfer ? messageScope : '', deviceConfig,
    canTransfer && remote.phase === 'connected' ? JSON.stringify([deviceConfig?.serverUrl, remote.usingEmqx, remote.lastConnectedAt]) : '',
    (compareReleaseVersions(remote.hostVersion, '1.38.0') ?? -1) >= 0);
  const cards = useConversationTransition(messageScope);
  const providerScope = copilotBookmarkScope(messageScope, copilotLogin);
  const routeName = remote.usingEmqx ? 'EMQX'
    : remote.routeStats.active === 'local' || (config?.localUrl && remote.connectionUrl === config.localUrl) ? '局域网'
    : config?.backupUrl && remote.connectionUrl === config.backupUrl ? '备用线路' : '主线路';
  const routeLog = useRouteJournal(messageScope, remote.ready, routeName, remote.phase === 'connected', remote.routeStats);

  const startupUpdate = useStartupUpdate(Boolean(config), remote.hostVersion);
  const antigravityUsage = useAntigravityUsage(config, remote.connectionUrl, remote.phase === 'connected');
  const antigravityModels = useAntigravityModels(config, remote.connectionUrl, remote.phase === 'connected');
  const needsAntigravityModels = remote.selectedThread?.assistant === 'antigravity' || (showNewThread && newAssistant === 'antigravity');
  useEffect(() => {
    if (needsAntigravityModels) void antigravityModels.refresh();
  }, [needsAntigravityModels, antigravityModels.refresh]);
  const projectLabels = useMemo(() => projectCatalog(remote.desktopProjects), [remote.desktopProjects]);
  // Older desktop companions only send names through the project picker.
  const needsCatalog = remote.desktopProjectMenus && !remote.desktopProjects.length
    && remote.threads.some(thread => !thread.projectLabel && !thread.parentThreadId && !thread.projectless && thread.assistant !== 'antigravity');
  useEffect(() => {
    if (needsCatalog && remote.phase === 'connected' && (homePage === 'codex' || homePage === 'workbench') && !showNewThread) remote.refreshProjects();
  }, [needsCatalog, remote.phase, homePage, remote.refreshProjects, showNewThread]);
  useEffect(() => {
    if (showNewThread && remote.desktopProjectMenus && remote.phase === 'connected' && remote.projectListState === 'idle') {
      remote.refreshProjects();
    }
  }, [showNewThread, remote.desktopProjectMenus, remote.phase, remote.projectListState, remote.refreshProjects]);
  const projects = useMemo(() => displayThreadProjects(remote.threads, projectLabels, remote.desktopProjectMap),
    [remote.threads, projectLabels, remote.desktopProjectMap]);
  const displayThreads = useMemo(() => withUnread(projects, remote.notificationCenter.events),
    [projects, remote.notificationCenter.events]);
  const pageThreads = useMemo(() => displayThreads.filter(thread => (thread.assistant ?? 'codex') === homePage), [displayThreads, homePage]);
  useEffect(() => {
    if (remote.phase !== 'connected') return;
    if ((homePage === 'workbench' || homePage === 'codex') && (!remote.usage || Date.now() - remote.usage.checkedAt >= 60_000)) remote.refreshUsage();
    if ((homePage === 'workbench' || homePage === 'antigravity') && remote.antigravityAvailable &&
        (!antigravityUsage.usage || Date.now() - antigravityUsage.usage.checkedAt >= 60_000)) void antigravityUsage.refresh();
  }, [config, homePage, remote.phase, remote.antigravityAvailable]);
  const listHost = remote.serverId ?? config?.serverUrl ?? '';
  const activeAssistant = homePage === 'codex' || homePage === 'antigravity' ? homePage
    : lastAssistantPage.current === 'antigravity' ? 'antigravity' : 'codex';
  const projectHost = activeAssistant === 'antigravity' ? `antigravity:${listHost}` : listHost;
  const identifyProject = useMemo(() => projectOwners(remote.desktopProjectMap), [remote.desktopProjectMap]);
  const hidden = useHiddenProjects(projectHost, remote.desktopProjectMap, listHost);
  const hiddenThreads = useHiddenThreads(listHost);
  const removed = useRemovedProjects(projectHost, remote.desktopProjectMap, listHost);
  const workbenchThreads = useMemo(() => displayThreads.filter(thread => {
    const scope = thread.assistant === 'antigravity' ? `antigravity:${listHost}` : listHost;
    const excluded = (path: string) => hidden.isHiddenForHost(path, scope) || removed.isHiddenForHost(path, scope);
    if (!thread.projectless && thread.projectId && excluded('desktop:' + thread.projectId)) return false;
    return !hiddenThreads.isHidden(thread.id) && !excluded(thread.cwd) && !(thread.projectRoot && excluded(thread.projectRoot));
  }), [displayThreads, listHost, hidden.isHiddenForHost, hiddenThreads.isHidden, removed.isHiddenForHost]);
  const showDirectory = (path: string, scope: string) => Boolean(path) && !hidden.isHiddenForHost(path, scope) && !removed.isHiddenForHost(path, scope)
    && (scope !== listHost || (!hidden.isHiddenForHost(identifyProject(path), scope) && !removed.isHiddenForHost(identifyProject(path), scope)));

  const goToPage = useCallback((page: HomePage, keepCard = false) => {
    if (!keepCard) cards.reset();
    setTabDestination(undefined);
    setReturningToList(false);
    setReturningToComputer(false);
    setHubPage(undefined);
    setMessageFocus(undefined);
    setNotificationTarget(undefined);
    setCopilotReview(undefined);
    setCopilotProject(undefined);
    setHomeRoute(route => selectHomePage(route, page));
    setUpdatesExpanded(false);
    setStartTrainingInAnalysis(false);
    if (page !== 'copilot') {
      setCopilotConversation(undefined);
      copilotFromWorkbench.current = false;
    }
    if (page === 'codex' || page === 'antigravity' || page === 'copilot') {
      lastAssistantPage.current = page;
      try { localStorage.setItem(assistantPageKey, page); } catch { /* Keep the preference in memory. */ }
    }
  }, [cards]);

  const openNotes = useCallback((from: 'workbench' | 'training' | 'todos', noteId?: string) => {
    setInitialNote(from === 'todos' ? noteId : undefined);
    if (from === 'training') setTrainingPhotoEvidence(undefined);
    notesOrigin.current = from;
    goToPage('notes');
  }, [goToPage]);

  const closeNotes = useCallback(() => {
    goToPage(notesOrigin.current);
    if (notesOrigin.current === 'training') setStartTrainingInAnalysis(true);
  }, [goToPage]);

  const openMail = useCallback((id?: string, from: 'workbench' | 'todos' = 'workbench') => {
    goToPage('mail');
    setHomeRoute(route => openWorkbenchMail(route, { id, from }));
  }, [goToPage]);

  const mailBackPage = workbenchMailBackPage({ mail: mailRoute });
  const closeMail = useCallback(() => goToPage(mailBackPage), [goToPage, mailBackPage]);

  const openPersonalTodo = useCallback((id?: number) => {
    setTodoFilter('pending');
    goToPage('todos');
    setHomeRoute(route => ({ ...route, todoId: id }));
  }, [goToPage]);

  // A search result can belong to a different assistant than the one that opened search.
  const returnFromResult = useCallback(() => {
    const origin = returnToHub.current;
    returnToHub.current = undefined;
    goToPage(origin ?? 'workbench', true);
    setHubPage(origin);
  }, [goToPage]);

  const closeCopilot = useCallback(() => {
    setCopilotConversation(undefined);
    if (copilotFromWorkbench.current) {
      copilotFromWorkbench.current = false;
      cards.back('copilot', copilotConversation);
      returnFromResult();
    } else setReturningToList(true);
  }, [returnFromResult, cards, copilotConversation]);

  const changeComputerSection = useCallback((section?: ComputerSection) => {
    setHomeRoute(route => ({ ...route, computerSection: section }));
    setReturningToComputer(homePage === 'computer' && section === undefined);
  }, [homePage]);

  const openRootThread = useCallback((threadId: string, target?: AttentionTarget, fromWorkbench = false, cardList?: CardList) => {
    threadBackStackRef.current = [];
    returnToHub.current = undefined;
    returnToWorkbench.current = fromWorkbench;
    const assistant = threadId.startsWith('antigravity:') ? 'antigravity' : 'codex';
    if (cardList) cards.capture(cardList, assistant, threadId);
    goToPage(assistant, !!cardList);
    setTaskPowerThreadId(null);
    setAttention(target ? { threadId, target } : undefined);
    setSelectedAgentByThread((current) => ({ ...current, [threadId]: null }));
    remote.selectThread(threadId);
  }, [goToPage, cards, remote.selectThread]);

  const openNestedThread = useCallback((threadId: string) => {
    const currentThreadId = remote.selectedThreadId;
    if (currentThreadId && currentThreadId !== threadId) threadBackStackRef.current.push(currentThreadId);
    setSelectedAgentByThread((current) => ({ ...current, [threadId]: null }));
    remote.selectThread(threadId);
  }, [remote.selectThread, remote.selectedThreadId]);

  const navigateBack = useCallback(() => {
    const currentThreadId = remote.selectedThreadId;
    if (currentThreadId && selectedAgentByThread[currentThreadId]) {
      setSelectedAgentByThread((current) => ({ ...current, [currentThreadId]: null }));
      return;
    }
    const { previousThreadId, remaining } = popThreadBackStack(threadBackStackRef.current);
    threadBackStackRef.current = remaining;
    if (previousThreadId) {
      remote.selectThread(previousThreadId);
      return;
    }
    if (returnToWorkbench.current) {
      returnToWorkbench.current = false;
      cards.back(currentThreadId?.startsWith('antigravity:') ? 'antigravity' : 'codex', currentThreadId);
      returnFromResult();
    } else setReturningToList(true);
    remote.selectThread(null);
  }, [returnFromResult, cards, remote.selectThread, remote.selectedThreadId, selectedAgentByThread]);

  useEffect(() => {
    void loadRemoteConfig().then(setConfig).catch(() => setConfig(null));
    void loadAttachmentCleanupPreference().then(setDeleteAttachmentsAfterTurn).catch(() => setDeleteAttachmentsAfterTurn(false));
    void initializeNotifications();
  }, []);

  useEffect(() => {
    if (config === undefined || !Capacitor.isNativePlatform()) return;
    if (config === null) {
      void CodexBackground.stop();
      return;
    }
    void startBackgroundRuntime(config, remote.selectedThreadId ?? undefined).then((running) => {
      setBackgroundError(running ? '' : 'Android 后台通知服务未启动；请检查通知权限后重新回到 App。');
    });
  }, [config]);

  useEffect(() => {
    if (!config || !Capacitor.isNativePlatform()) return;
    let listener: { remove: () => Promise<void> } | null = null;
    void CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (!isActive || clearingRemoteData.current) return;
      void resumeBackgroundRuntime(config, remote.selectedThreadId ?? undefined).then((running) => {
        setBackgroundError(running ? '' : 'Android 后台通知服务仍未启动；请确认通知权限和系统后台运行限制。');
      });
    }).then((handle) => { listener = handle; });
    return () => void listener?.remove();
  }, [config, remote.selectedThreadId]);

  useEffect(() => {
    if (!config || !Capacitor.isNativePlatform()) return;
    void updateBackgroundThread(remote.selectedThreadId ?? undefined, remote.selectedThread?.title);
  }, [config, remote.selectedThread?.title, remote.selectedThreadId]);


  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let listener: { remove: () => Promise<void> } | null = null;
    let disposed = false;
    void CapacitorApp.addListener('backButton', () => {
      const dialog = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]')).at(-1);
      if (dialog) { if (!dialog.hasAttribute('data-confirming')) requestSheetClose(dialog); }
      else if (showNewThread) setShowNewThread(false);
      else if (showSettings) setShowSettings(false);
      else if (remote.selectedThreadId) navigateBack();
      else if (computerSection) changeComputerSection();
      else if (homePage === 'computer' && updatesExpanded) setUpdatesExpanded(false);
      else if (homePage === 'copilot' && copilotConversation !== undefined) closeCopilot();
      else if (homePage === 'notes') closeNotes();
      else if (homePage === 'mail') closeMail();
      else if (homePage !== 'workbench') goToPage('workbench');
      else void CapacitorApp.exitApp();
    }).then((handle) => {
      if (disposed) void handle.remove();
      else listener = handle;
    });
    return () => {
      disposed = true;
      void listener?.remove();
    };
  }, [changeComputerSection, closeCopilot, closeMail, closeNotes, computerSection, copilotConversation, goToPage, homePage, navigateBack, remote.selectedThreadId, showNewThread, showSettings, updatesExpanded]);


  useAndroidEntryNavigation(Boolean(config && remote.ready), entry => {
    if (clearingRemoteData.current) return;
    if (entry.kind === 'thread') {
      if (config) openRootThread(entry.id, entry.target);
      return;
    }
    if (entry.kind === 'mail' && (!config || pairedDevice)) return;
    remote.selectThread(null);
    setShowNewThread(false);
    setShowSettings(false);
    if (entry.kind === 'todos') openPersonalTodo(entry.id);
    else if (entry.kind === 'training') goToPage('training');
    else openMail(entry.id);
  }, config === null ? null : messageScope);

  useEffect(() => {
    if (Capacitor.getPlatform() !== 'android') return;
    let active = true;
    void loadTraining().then(data => {
      if (active) publishWidgetTraining(data.history, data.active);
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  function resetConnectionView() {
    setTrainingPhotoEvidence(undefined);
    codexPosition.current = emptyListPosition();
    copilotPosition.current = emptyListPosition();
    antigravityPosition.current = emptyListPosition();
    setShowSettings(false);
    setConfig(null);
    setCopilotOverview(undefined);
    setInboxSelection(undefined);
    setAttention(undefined);
    workbenchScroll.current = 0;
    expandedTasks.current = { running: false, pending: false };
    hubPosition.current = emptyHub();
    returnToHub.current = undefined;
    setReviewPrompt(undefined); setNotePhoto(undefined);
    goToPage('workbench');
  }

  async function forgetConnection() {
    if (trainingScope && localNotes) await privateJournal.mailDraft({ scope: trainingScope, operation: 'clear' });
    if (trainingScope && localNotes) await privateJournal.trainingObservation({ scope: trainingScope, clear: true })
      .catch(() => setBackgroundError('未能清除手机上的照片观察。'));
    await stopCrossNetworkReader();
    if (Capacitor.isNativePlatform()) await CodexBackground.stop().catch(() => undefined);
    if (config) {
      const scope = cacheScope(config.serverUrl, config.pairingToken);
      try {
        await forgetAttachmentDrafts(composerDraftKey(scope, ''));
        forgetComposerDrafts(scope);
      } catch {
        throw new Error('草稿未完全清除，请重试。连接配置仍在本机。');
      }
    }
    await clearRemoteConfig();
    await saveAttachmentCleanupPreference(false);
    setDeleteAttachmentsAfterTurn(false);
    if (config) {
      const scope = cacheScope(config.serverUrl, config.pairingToken);
      clearMessageBookmarks(scope);
      clearThreadMarks(scope);
      clearReceipts(scope);
      forgetRouteHistory(scope);
      await clearProjectCovers(scope).catch(() => setBackgroundError('此设备的项目封面未能清除，请在本机清理缓存。'));
    }
    resetConnectionView();
  }

  async function clearLocalRemoteData() {
    clearingRemoteData.current = true;
    try {
      const [credentialResult, ...cleanup] = await Promise.allSettled([
        clearRemoteConfig(),
        localNotes ? privateJournal.mailDraft({ scope: '', operation: 'clearAll' }) : Promise.resolve(),
        trainingScope && localNotes ? privateJournal.trainingObservation({ scope: trainingScope, clear: true }) : Promise.resolve(),
        remote.discardLocalRemoteData(),
        stopCrossNetworkReader(),
        forgetAttachmentDrafts(),
        clearProjectCovers(),
        Promise.resolve().then(() => forgetComposerDrafts()),
        Promise.resolve().then(() => clearMessageBookmarks()),
        Promise.resolve().then(() => clearThreadMarks()),
        Promise.resolve().then(() => clearReceipts()),
        Promise.resolve().then(() => forgetRouteHistory()),
        saveAttachmentCleanupPreference(false),
      ]);
      if (credentialResult.status === 'rejected') throw new Error('无法移除连接配置，请重试。');
      setDeleteAttachmentsAfterTurn(false);
      resetConnectionView();
      if (Capacitor.isNativePlatform()) await CodexBackground.clearRemoteData();
      if (cleanup.some(result => result.status === 'rejected')) {
        throw new Error('部分远程缓存或草稿未能清除，请重试。');
      }
    } finally {
      clearingRemoteData.current = false;
    }
  }

  const localNotes = supportsPrivateNotes();
  const showBodyRecords = () => openNotes('training');
  const trainingScope = config ? cacheScope(config.serverUrl, config.pairingToken) : undefined;
  useEffect(() => {
    if (!localNotes || !trainingScope || pairedDevice || homePage !== 'training') return;
    let current = true;
    void privateJournal.trainingObservation({ scope: trainingScope }).then(({ evidence }) => {
      if (current) setTrainingPhotoEvidence(evidence ? { scope: trainingScope, evidence } : undefined);
    }).catch(() => { if (current) setTrainingPhotoEvidence(undefined); });
    return () => { current = false; };
  }, [trainingScope, localNotes, homePage, pairedDevice]);

  const sceneReady = useInitialSceneReady();
  const localWorkbench = useLocalWorkbench(!!config && visiblePage === 'workbench' &&
    !remote.selectedThreadId && !showSettings);
  const awaitingMail = !pairedDevice && !workbenchActivity.mail && remote.phase === 'connected';
  const openingWorkbench = useWorkbenchStartup(remote.ready ? messageScope : '',
    visiblePage === 'workbench' && !showSettings && !remote.selectedThreadId && !hubPage && !notificationTarget &&
    (remote.phase === 'idle' || remote.phase === 'connecting' || remote.phase === 'connected') &&
    (localWorkbench.todos === undefined || remote.phase !== 'connected' || awaitingMail ||
      (!remote.threadIndexReady && !remote.threads.length) || (copilotSupported && workbenchActivity.copilotThreads === undefined)),
    remote.threads.length > 0 && remote.phase !== 'connected');
  if (openingWorkbench || !sceneReady || config === undefined || (config && !remote.ready && !showSettings)) {
    return (
      <main className="loading-screen">
        <img src="/logo.svg?v=5" alt="" className="brand-mark" />
        <p role="status">正在打开随行台…</p>
      </main>
    );
  }

  const canVerifyTasks = remote.phase === 'connected' && remote.codexReady && !pairedDevice;
  const codexUsage = { switchThreads: canVerifyTasks ? workbenchThreads : undefined,
      switchAttention: canVerifyTasks ? remote.threadAttention : undefined, usage: remote.usage, status: remote.usageStatus, refresh: () => remote.refreshUsage(),
      resetConfig: config && !pairedDevice ? { ...config, serverUrl: remote.connectionUrl || config.serverUrl } : undefined,
      onReset: () => remote.refreshUsage(true) };
  const activeUsage = activeAssistant === 'antigravity' ? antigravityUsage : codexUsage;
  const accountPanel = <AccountUsagePanel {...activeUsage} assistant={activeAssistant} />;
  const quotaPercent = assistantQuotaPercent(activeUsage.usage, activeAssistant);
  const photoEvidence = trainingPhotoEvidence?.scope === trainingScope ? trainingPhotoEvidence?.evidence : undefined;
  const notesScreen = <NotesScreen key={notesOrigin.current} body={notesOrigin.current === 'training'} onBack={closeNotes}
    initialNote={initialNote}
    canCodex={remote.desktopOnly && remote.codexReady}
    canPhoto={canTransfer && remote.antigravityAvailable && remote.antigravityAttachments}
    onDraft={config && canWriteChat && remote.phase === 'connected' ? (assistant, prompt, file) => {
      openNewThread(assistant);
      setReviewPrompt(prompt);
      setNotePhoto(file);
    } : undefined}
    backLabel={notesOrigin.current === 'training' ? '返回健身' : notesOrigin.current === 'todos' ? '返回待办' : config ? '返回工作台' : '返回连接设置'}
    onUseForTraining={trainingScope && !pairedDevice && notesOrigin.current === 'training' ? async (evidence, noteIds) => {
      await privateJournal.trainingObservation({ scope: trainingScope, evidence, noteIds });
      setTrainingPhotoEvidence({ scope: trainingScope, evidence });
    } : undefined}
    reviewConfig={config && !pairedDevice && remote.phase === 'connected' && config.serverUrl.startsWith('https://')
      ? (deviceConfig?.serverUrl.startsWith('https://') ? deviceConfig : config) : undefined} />;

  if (!config && homePage === 'notes' && !showSettings) {
    return <div className="home-shell training-offline-shell">{notesScreen}</div>;
  }

  if (!config && homePage === 'training' && !showSettings) {
    return <div className="home-shell training-offline-shell">
      <TrainingScreen onBack={() => goToPage('workbench')} onBodyRecords={showBodyRecords} startInAnalysis={startTrainingInAnalysis} />
    </div>;
  }

  if (!config && homePage === 'todos' && !showSettings) {
    return <div className="home-shell training-offline-shell">
      <TodoScreen onOpenNote={localNotes ? id => openNotes('todos', id) : undefined} canLoadMail={false} mailRevision={0} target={todoTarget} filter={todoFilter} onFilter={setTodoFilter}
        onBack={() => goToPage('workbench')} onOpenMail={openMail} />
    </div>;
  }


  if (!config || showSettings) {
    return (
      <SetupScreen
        initialConfig={config}
        onSaved={(saved) => {
          if (config?.serverUrl !== saved.serverUrl || config?.pairingToken !== saved.pairingToken) {
            setTrainingPhotoEvidence(undefined);
            void stopCrossNetworkReader();
            setCopilotOverview(undefined);
            setCopilotProject(undefined);
            setCopilotConversation(undefined);
            setShowNewThread(false);
            setNewDirectory(undefined);
            threadBackStackRef.current = [];
            setSelectedAgentByThread({});
            setInboxSelection(undefined);
            workbenchScroll.current = 0;
            expandedTasks.current = { running: false, pending: false };
            hubPosition.current = emptyHub();
            returnToHub.current = undefined;
            setHubPage(undefined);
            setNotificationTarget(undefined);
            setMessageFocus(undefined);
            setReviewPrompt(undefined); setNotePhoto(undefined);
            setCopilotReview(undefined);
            setAttention(undefined);
          }
          setConfig(saved);
          if (!config || (homePage === 'mail' && isPairedDeviceToken(saved.pairingToken))) goToPage('workbench');
          setShowSettings(false);
        }}
        onCancel={config ? () => setShowSettings(false) : undefined}
        onOpenTraining={!config ? () => { setShowSettings(false); goToPage('training'); } : undefined}
        onOpenNotes={!config && localNotes ? () => openNotes('workbench') : undefined}
        onFullRefresh={config ? async () => {
          await remote.fullRefresh();
          setShowSettings(false);
        } : undefined}
        onForget={config ? forgetConnection : undefined}
        onClearRemoteData={clearLocalRemoteData}
      />
    );
  }

  const notice = <>
      {!remote.selectedThread && inboxSelection?.threadId && inboxSelection.scope === messageScope && (
        <div className="error-toast" role="status">
          <span>已选 {inboxSelection.files.length} 个文件 · 正在等待目标对话</span>
          <button className="nav-icon-button" aria-label="取消附件选择" type="button" onClick={() => setInboxSelection(undefined)}><CloseIcon /></button>
        </div>
      )}
      {!remote.lastError && !backgroundError && remote.queueReceipt && (
        <div className="error-toast receipt-toast" role="status"><span>{remote.queueReceipt}</span><button type="button" aria-label="关闭回执" className="nav-icon-button" onClick={remote.dismissReceipt}><CloseIcon /></button></div>
      )}
      {(remote.lastError || backgroundError) && (
        <div className="error-toast" role="alert">
          <span>{remote.lastError || backgroundError}</span>
          <button type="button" onClick={() => { remote.dismissError(); setBackgroundError(''); }} className="nav-icon-button" aria-label="关闭错误提示"><CloseIcon /></button>
        </div>
      )}
  </>;

  const indexPending = !remote.threadIndexReady && !remote.threads.length &&
    (remote.phase === 'connecting' || remote.phase === 'connected');
  const copilotPending = copilotSupported && workbenchActivity.copilotThreads === undefined;
  const phaseDetail = remote.phaseDetail || (homePage === 'codex' && remote.phase === 'connected'
    ? !remote.codexReady ? '已连接电脑，Codex App Server 尚未就绪'
      : remote.compatibility?.desktopIpc === 'incompatible'
        ? `桌面协议版本 ${remote.compatibility.streamVersion ?? '未知'} 尚未适配，部分桌面操作不可用`
        : ''
    : '');
  const draftKey = composerDraftKey(cacheScope(config.serverUrl, config.pairingToken), remote.selectedThread?.id ?? '');
  const connected = remote.phase === 'connected';
  const canCreate = canWriteChat && connected;
  const choices: AssistantPage[] = ['codex'];
  if (remote.antigravityAvailable) choices.push('antigravity');
  if (copilotSupported) choices.push('copilot');
  const reviewTargets = canCreate ? choices.filter(a => a === 'copilot' ? !!copilotLogin : a !== 'codex' || remote.desktopOnly) : [];

  function openAssistantList() {
    if (remote.selectedThreadId) remote.selectThread(null);
    setCopilotConversation(undefined);
    copilotFromWorkbench.current = false;
    goToPage(lastAssistantPage.current);
  }
  function openConversationSearch() {
    hubPosition.current = emptyHub();
    setHubPage(lastAssistantPage.current);
  }
  function openTasks(pinnedOnly = false) {
    goToPage('workbench');
    hubPosition.current = { ...emptyHub(), pinnedOnly };
    setHubPage('workbench');
  }
  function openCopilot(id: string, origin?: HubPage, cardList?: CardList) {
    if (cardList) cards.capture(cardList, 'copilot', id, providerScope);
    goToPage('copilot', !!cardList);
    copilotFromWorkbench.current = true;
    returnToHub.current = origin;
    setCopilotConversation(id);
  }

  function openResult({ id, assistant, messageId }: Pick<HubResult, 'id' | 'assistant' | 'messageId'>, origin?: HubPage) {
    const cardList = origin === 'workbench' ? 'tasks' : undefined;
    if (assistant === 'copilot') openCopilot(id, origin, cardList);
    else {
      openRootThread(id, cardList ? remote.threadAttention[id] : undefined, true, cardList);
      returnToHub.current = origin;
    }
    if (messageId) setMessageFocus({ threadId: id, assistant, messageId, scope: assistant === 'copilot' ? providerScope : messageScope });
  }

  function canOpenSource(source: TodoSource) {
    if (source.assistant === 'copilot') return Boolean(connected && providerScope && source.scope === providerScope &&
      workbenchActivity.copilotThreads?.some(t => t.id === source.threadId));
    return source.scope === messageScope && workbenchThreads.some(t => t.id === source.threadId && (t.assistant ?? 'codex') === source.assistant);
  }

  function beginReview(assistant: AssistantPage, text: string) {
    if (!reviewTargets.includes(assistant) || !text.trim()) return;
    if (assistant === 'copilot') {
      if (!copilotLogin) return;
      remote.selectThread(null);
      openCopilot('new');
      setCopilotReview({ text, login: copilotLogin, id: crypto.randomUUID() });
    } else {
      openNewThread(assistant);
      setReviewPrompt(text);
    }
  }

  function openNewThread(assistant: AssistantPage, directory?: string) {
    setReviewPrompt(undefined); setNotePhoto(undefined);
    setNewDirectory(directory);
    setNewAssistant(assistant);
    setShowNewThread(true);
    if (remote.desktopProjectMenus) remote.refreshProjects();
  }

  const visibleDesktopProjects = (showNewThread || visiblePage === 'copilot')
    ? remote.desktopProjects.filter(row => showDirectory(row.path, listHost)) : [];
  const copilotProjects = visiblePage === 'copilot' || (showNewThread && newAssistant === 'copilot')
    ? copilotProjectNames([...visibleDesktopProjects.map(row => row.path),
      ...workbenchThreads.filter(thread => !thread.projectless && !thread.parentThreadId).map(thread => thread.cwd)]) : [];
  const copilotPicker = showNewThread && homePage === 'workbench' && copilotSupported && !reviewPrompt && !notePhoto;
  const visibleForCopilot = copilotPicker && copilotLogin && newAssistant === 'copilot'
    ? readThreadVisibility(copilotVisibilityScope(messageScope, cacheScope((deviceConfig ?? config).serverUrl, config.pairingToken), copilotLogin))
    : undefined;

  function newThreadDirectories() {
    const isDesktop = newAssistant === 'codex' && remote.desktopProjectMenus;
    const scope = newAssistant === 'antigravity' ? 'antigravity:' + listHost : listHost;
    const otherPaths = isDesktop ? [] : workbenchThreads.filter(thread => !thread.projectless
      && !thread.parentThreadId && (thread.assistant ?? 'codex') === newAssistant).map(thread => thread.cwd);
    return chatDirectories(visibleDesktopProjects.filter(row => showDirectory(row.path, scope)), otherPaths, isDesktop);
  }

  return (
    <>
      {remote.selectedThread ? (
        <><ConversationScreen
          key={draftKey}
          draftKey={draftKey}
          messageScope={messageScope}
          focusMessageId={messageFocus?.scope === messageScope && messageFocus.threadId === remote.selectedThread.id ? messageFocus.messageId : undefined}
          reviewTargets={reviewTargets} onReviewDraft={beginReview}
          onNotificationSettings={id => setNotificationTarget({ id })}
          notificationView={remote.notificationView}
          loginPending={remote.compatibility?.diagnostics?.loginPending}
          controlUnavailable={(!remote.codexReady && (remote.selectedThread.mobileManaged || !remote.desktopOnly
            || remote.compatibility?.desktopReadMode === 'unavailable')) || (!remote.running && remote.desktopOnly
            && !remote.selectedThread.mobileManaged && remote.compatibility?.desktopIpc !== 'ready'
            && remote.compatibility?.diagnostics?.nativeTools?.send === false)}
          readOnly={!canWriteChat}
          canTransfer={canTransfer}
          canChangePermissionMode={!pairedDevice}
          inboxFile={inboxSelection?.scope === messageScope && inboxSelection.threadId === remote.selectedThread.id ? inboxSelection.files : undefined}
          loadInboxPreview={(id, signal) => loadInboxImage(config, id, false, signal)}
          onClearInboxFile={id => setInboxSelection(current => current?.files[0]?.id === id && current?.threadId === remote.selectedThreadId ? undefined : current)}
          attention={attention?.threadId === remote.selectedThread.id ? attention.target : undefined}
          attentionStatus={remote.threadAttention[remote.selectedThread.id]}
          onTaskPower={canControl ? () => setTaskPowerThreadId(remote.selectedThreadId) : undefined}
          onArchive={canWriteChat && remote.archiveSupported && remote.selectedThread.assistant !== 'antigravity' ? () => setArchiveTarget({ id: remote.selectedThread!.id, title: remote.selectedThread!.title }) : undefined}
          accountPanel={accountPanel}
          onRefreshUsage={activeUsage.refresh}
          notice={notice}
          thread={displayThreads.find(thread => thread.id === remote.selectedThreadId) ?? remote.selectedThread}
          messages={remote.selectedMessages}
          subagents={remote.selectedSubagents}
          approvals={remote.selectedApprovals}
          compaction={remote.selectedCompaction}
          promptQueue={remote.selectedPromptQueue}
          gitDiff={remote.selectedGitDiff}
          models={remote.models}
          skills={remote.skills}
          selectedModel={remote.selectedThread.assistant === 'antigravity' ? remote.selectedThread.model ?? '' : remote.selectedModel}
          modelPending={remote.modelPending} modelProblem={remote.modelProblem}
          selectedEffort={remote.selectedEffort}
          selectedPermissionMode={remote.selectedPermissionMode}
          permissionModeStatus={remote.permissionModeStatus}
          phase={remote.phase}
          phaseDetail={remote.phaseDetail}
          running={remote.running}
          canInterrupt={remote.canInterrupt}
          canSteer={remote.canSteer}
          antigravityAttachments={remote.antigravityAttachments}
          antigravityModels={antigravityModels}
          currentTurnId={remote.selectedTurnId}
          historyHasMore={Boolean(remote.selectedHistory?.hasMore)}
          historyLoading={remote.historyLoading}
          selectedAgentId={selectedAgentByThread[remote.selectedThread.id] ?? null}
          onSelectAgent={(agentId) => setSelectedAgentByThread((current) => ({ ...current, [remote.selectedThread!.id]: agentId }))}
          onLoadOlderHistory={remote.loadOlderHistory}
          onBack={navigateBack}
          onReconnect={remote.reconnect}
          onSend={remote.sendMessage}
          onAnswerQuestions={remote.answerQuestions}
          questionOutcomes={remote.questionOutcomes}
          onCancelQueuedPrompt={remote.cancelQueuedPrompt}
          onPromoteQueuedPrompt={remote.promoteQueuedPrompt}
          onResumePromptQueue={remote.resumePromptQueue}
          onRefreshGitDiff={remote.refreshGitDiff}
          onInterrupt={remote.interrupt}
          onSelectModel={remote.selectModel}
          onHandoff={remote.handoffThread}
          handoffStatus={remote.handoffStatus}
          onSelectEffort={remote.selectEffort}
          onSelectPermissionMode={remote.selectPermissionMode}
          onResolveApproval={remote.resolveApproval}
          onDismissCompaction={() => remote.dismissCompaction(remote.selectedThread!.id)}
          onOpenThread={openNestedThread}
          onLoadAttachment={canTransfer ? remote.loadHostAttachment : undefined}
          onDownloadAttachment={canTransfer ? remote.downloadHostAttachment : undefined}
          onDiscardLocalMessage={remote.discardLocalMessage}
        />
        <CardArrival journey={cards} thread={conversationCardKey(remote.selectedThread.assistant ?? 'codex', remote.selectedThread.id)} />
        </>
      ) : <div className="home-shell" data-page={visiblePage} data-from-tab={tabDestination === visiblePage || undefined}>
        <HomeNoticeStack notice={notice}>
        <AssistantSwitchOrigin.Provider value={switchOrigin}>
        {visiblePage === 'workbench' ? (
          <WorkbenchScreen local={localWorkbench} awaitingMail={awaitingMail} messageScope={messageScope} providerScope={providerScope} phase={remote.phase} codexReady={remote.codexReady} detail={remote.phaseDetail} threads={workbenchThreads} attention={remote.threadAttention}
            quotas={{
              copilot: copilotSupported ? {
                ...copilotQuotaSummary(copilotUsage?.quotas), checkedAt: copilotUsage?.checkedAt,
                pending: !copilotUsage || copilotUsage.status.startsWith('正在'),
                refresh: refreshCopilot,
                panel: <CopilotUsage login={copilotUsage?.login} quotas={copilotUsage?.quotas} canChat={connected}
                  status={connected ? copilotUsage?.status ?? '正在读取额度…' : '请先连接电脑。'} refresh={refreshCopilot} />,
              } : !pairedDevice && !remote.hostVersion ? { panel: null, disabled: true } : undefined,
              codex: { pro: isCodexPro(codexUsage.usage?.plan), checkedAt: codexUsage.usage?.checkedAt, percent: homeQuotaPercent(codexUsage.usage, 'codex'), weeklyPercent: codexWeeklyPercent(codexUsage.usage),
                panel: <AccountUsagePanel {...codexUsage} assistant="codex" />, refresh: codexUsage.refresh },
              antigravity: { pending: remote.antigravityAvailable && !antigravityUsage.usage &&
                  (!antigravityUsage.status || antigravityUsage.status.startsWith('正在')),
                checkedAt: antigravityUsage.usage?.checkedAt, percent: homeQuotaPercent(antigravityUsage.usage, 'antigravity'),
                panel: <AccountUsagePanel {...antigravityUsage} assistant="antigravity" />, refresh: antigravityUsage.refresh },
            }}
            canCreate={canCreate} mail={connected ? workbenchActivity.mail?.summary : undefined}
            mailTasks={connected && !pairedDevice ? workbenchActivity.mail?.tasks : undefined}
            copilotThreads={connected && !pairedDevice ? workbenchActivity.copilotThreads : undefined}
            scrollPosition={workbenchScroll} expandedTasks={expandedTasks} onRefresh={remote.checkConversationSync}
            events={remote.notificationCenter.events}
            onSettings={() => setShowSettings(true)}
            onNew={() => openNewThread(choices.includes(lastAssistantPage.current) ? lastAssistantPage.current : 'codex')}
            onThread={(id, target) => openRootThread(id, target, true, 'workbench')} onReconnect={remote.reconnect}
            onCopilot={id => openCopilot(id, undefined, 'workbench')}
            onTasks={openTasks}
            onAssistant={openAssistantList} onTraining={() => goToPage('training')}
            onMail={pairedDevice ? undefined : id => openMail(id)}
            onTodos={openPersonalTodo}
            onNotes={localNotes ? () => openNotes('workbench') : undefined}
            onConnection={() => changeComputerSection('connection')} />
        ) : visiblePage === 'notes' ? notesScreen : visiblePage === 'training' ? (
          <TrainingScreen onBodyRecords={showBodyRecords} startInAnalysis={startTrainingInAnalysis}
            photoEvidence={photoEvidence} onRemovePhotoEvidence={() => {
              setTrainingPhotoEvidence(undefined);
              if (trainingScope) void privateJournal.trainingObservation({ scope: trainingScope, clear: true })
                .catch(() => setBackgroundError('未能清除手机上的照片观察，请重试。'));
            }}
            backupComputer={connected && !pairedDevice && (compareReleaseVersions(remote.hostVersion, '1.27.0') ?? -1) >= 0 ? deviceConfig ?? undefined : undefined}
            copilotAvailable={!pairedDevice && (compareReleaseVersions(remote.hostVersion, '1.20.0') ?? -1) >= 0}
            reviewConfig={deviceConfig ?? undefined} reviewScope={trainingScope} reviewUnavailable={
            !connected ? '等待电脑连接，恢复后自动分析。' : !canWriteChat ? '此设备需要聊天权限才能生成训练分析。' : undefined
          } />
        ) : visiblePage === 'todos' ? (
          <TodoScreen onOpenNote={localNotes ? id => openNotes('todos', id) : undefined} mailConfig={pairedDevice ? undefined : deviceConfig ?? undefined} canLoadMail={connected && !pairedDevice}
            mailRevision={remote.mailRevision} target={todoTarget} filter={todoFilter} onFilter={setTodoFilter}
            onBack={() => goToPage('workbench')}
            canOpenSource={canOpenSource}
            onOpenSource={source => { if (canOpenSource(source)) openResult({ id: source.threadId, assistant: source.assistant, messageId: source.messageId }); }}
            onOpenMail={id => openMail(id, 'todos')} />
        ) : visiblePage === 'mail' ? (
          <CampusMailScreen config={config} connectionUrl={remote.connectionUrl} connected={remote.phase === 'connected'}
              revision={remote.mailRevision} target={mailRoute?.id} onTargetClosed={() => {
                if (mailRoute?.id) closeMail();
              }} onBack={closeMail} />
        ) : visiblePage === 'computer' ? (
          <TransferContext.Provider value={transfers}><ComputerScreen config={config}
            codexCompatibility={remote.compatibility}
            deviceAccess={remote.deviceAccess}
            canControl={canControl}
            canTransfer={canTransfer}
            section={computerSection}
            onSection={changeComputerSection}
            backLabel={homePage === 'workbench' ? '返回工作台' : '返回电脑'}
            returningToOverview={returningToComputer}
            deleteAttachmentsAfterTurn={deleteAttachmentsAfterTurn}
            onChangeAttachmentCleanup={async (enabled) => {
              await saveAttachmentCleanupPreference(enabled);
              setDeleteAttachmentsAfterTurn(enabled);
            }}
            checkSync={remote.checkConversationSync}
            onUseInbox={canTransfer && canWriteChat ? files => setInboxSelection({ files, scope: messageScope }) : undefined}
            connectionUrl={remote.connectionUrl}
            usingEmqx={remote.usingEmqx}
            routeStats={remote.routeStats} routeLog={routeLog}
            onOptimize={remote.optimize}
            onMode={async routeMode => {
              await setRouteMode(routeMode);
              setConfig(current => current === config ? { ...config, routeMode } : current);
            }}
            lastConnectedAt={remote.lastConnectedAt}
            phase={remote.phase}
            detail={phaseDetail}
            onReconnect={remote.reconnect}
            onSettings={() => setShowSettings(true)}
            hostVersion={remote.hostVersion} updatesExpanded={updatesExpanded}
            onToggleUpdates={() => setUpdatesExpanded(value => !value)} requestedUpdate={requestedUpdate}
            onUpdateStarted={() => setRequestedUpdate(undefined)} /></TransferContext.Provider>
        ) : visiblePage === 'copilot' ? (
          <CopilotScreen listPosition={copilotPosition} key={cacheScope(config.serverUrl, config.pairingToken)} draftScope={cacheScope(config.serverUrl, config.pairingToken)} config={deviceConfig ?? config}
            phase={remote.phase} phaseDetail={phaseDetail} pairedDevice={pairedDevice} onChangeAssistant={goToPage} onReconnect={remote.reconnect}
            onConversationSearch={openConversationSearch}
            allowAttachments={!pairedDevice && (compareReleaseVersions(remote.hostVersion, '1.30.0') ?? -1) >= 0}
            manageConversations={(compareReleaseVersions(remote.hostVersion, '1.20.2') ?? -1) >= 0}
            focusScope={messageFocus?.scope}
            focusMessageId={messageFocus?.assistant === 'copilot' && messageFocus.threadId === copilotConversation
              ? messageFocus.messageId : undefined}
            reviewTargets={reviewTargets} onReviewDraft={beginReview} reviewDraft={copilotReview}
            initialOverview={copilotOverview} onOverviewChange={setCopilotOverview}
            projects={copilotProjects} initialProject={copilotProject}
            returningFromThread={returningToList} conversationId={copilotConversation} onConversation={id => {
              setCopilotProject(undefined);
              if (id === undefined) closeCopilot();
              else { setReturningToList(false); setCopilotConversation(id); }
            }} />
        ) : (
          <ThreadList projectSync={visiblePage === 'codex' && remote.desktopProjectMenus
            ? { time: remote.projectMapTime, check: remote.checkConversationSync } : undefined} desktopProjects={visiblePage === 'codex' ? remote.desktopProjectMap : undefined} messageScope={messageScope} markScope={messageScope}
            listPending={indexPending}
            accountKey={visiblePage === 'codex' ? 'codex:' + cacheScope(config.serverUrl, config.pairingToken) : undefined}
            assistant={visiblePage}
            onChangeAssistant={assistant => { if (assistant !== visiblePage) goToPage(assistant); }}
            onConversationSearch={openConversationSearch}
            returningFromThread={returningToList}
            canCreate={canWriteChat && remote.phase === 'connected' && (visiblePage === 'codex' || remote.antigravityAvailable)}
            desktopAction={config && canControl && <AssistantDesktopAction assistant={visiblePage} config={config}
              connectionUrl={remote.connectionUrl} connected={remote.phase === 'connected'} />}
            attention={remote.threadAttention}
            position={visiblePage === 'codex' ? codexPosition : antigravityPosition}
            onArchives={visiblePage === 'codex' && remote.archiveSupported ? () => setArchiveTarget('list') : undefined}
            quota={accountPanel}
            quotaPending={visiblePage === 'antigravity' && !activeUsage.usage && activeUsage.status.startsWith('正在')}
            quotaPercent={quotaPercent}
            quotaLabel={assistantQuotaLabel(activeUsage.usage, activeAssistant)}
            onOpenQuota={activeUsage.refresh}
            onArchive={canWriteChat && visiblePage === 'codex' && remote.archiveSupported ? thread => setArchiveTarget({ id: thread.id, title: thread.title }) : undefined}
            onRename={canWriteChat && (compareReleaseVersions(remote.hostVersion, '1.0.8') ?? -1) >= 0 ? setRenameTarget : undefined}
            onDelete={canWriteChat && visiblePage === 'antigravity' ? thread => setDeleteAntigravityTarget({ id: thread.id, title: thread.title }) : undefined}
            hidden={hidden}
            hiddenThreads={hiddenThreads}
            removed={removed}
            threads={pageThreads}
            phase={remote.phase}
            phaseDetail={phaseDetail}
            onSelect={openRootThread}
            onCreate={cwd => openNewThread(visiblePage, cwd)}
            onReconnect={remote.reconnect}
          />
        )}
        {visiblePage === 'workbench' && !hubPage && <CardArrival journey={cards} list="workbench" account={providerScope}
          awaitingAccount={connected && !pairedDevice && !workbenchActivity.copilotThreads} />}
        {visiblePage === 'copilot' && copilotConversation !== undefined && <CardArrival journey={cards}
          thread={conversationCardKey('copilot', copilotConversation)} />}
        </AssistantSwitchOrigin.Provider>
        </HomeNoticeStack>
        {!(homePage === 'copilot' && copilotConversation !== undefined) && <HomeNav canMail={!pairedDevice} canNotes={localNotes}
          page={homePage === 'notes' && notesOrigin.current !== 'workbench' ? notesOrigin.current : homePage}
          onNavigate={tab => {
            if (tab === 'tasks') return openTasks();
            if (tab === 'assistant') return openAssistantList();
            if (tab === 'notes') openNotes('workbench');
            else if (tab === 'todos') openPersonalTodo();
            else if (tab === 'mail') openMail();
            else goToPage(tab);
            if (tab === 'notes' || tab === 'todos' || tab === 'mail') setTabDestination(tab);
          }} />}
      </div>}

      {hubPage && visiblePage === hubPage && !remote.selectedThreadId && <Suspense fallback={null}>
        {hubPage === 'workbench' ? <>
          <TaskCenter indexPending={indexPending} copilotPending={copilotPending} scope={messageScope} providerScope={providerScope} threads={workbenchThreads} attention={remote.threadAttention}
          messages={remote.messagesByThread} connected={connected} position={hubPosition} events={remote.notificationCenter.events}
          copilot={connected && !pairedDevice ? workbenchActivity.copilotThreads : undefined}
          onOpen={row => openResult(row, hubPage)} onClose={() => setHubPage(undefined)} />
          <CardArrival journey={cards} list="tasks" account={providerScope}
            awaitingAccount={connected && !pairedDevice && !workbenchActivity.copilotThreads} />
        </>
        : <ConversationHub indexPending={indexPending} copilotPending={copilotPending} scope={messageScope} threads={workbenchThreads} attention={remote.threadAttention}
          messages={remote.messagesByThread} connected={connected} position={hubPosition}
          login={copilotLogin} copilot={connected && !pairedDevice ? workbenchActivity.copilotThreads : undefined}
          onOpen={row => openResult(row, hubPage)} onClose={() => setHubPage(undefined)} />}
      </Suspense>}
      {notificationTarget && <Suspense fallback={null}>
        <NotificationCenterSheet key={messageScope} scope={messageScope} center={remote.notificationCenter} threads={workbenchThreads} attention={remote.threadAttention}
          initialThreadId={notificationTarget.id} onClose={() => setNotificationTarget(undefined)}
          onOpenThread={(id, target) => openRootThread(id, target, true)} />
      </Suspense>}
      {startupUpdate && !hubPage && !notificationTarget && !startupUpdateHandled && !remote.selectedThreadId && !showNewThread && !archiveTarget && !renameTarget && !deleteAntigravityTarget &&
        <StartupUpdateDialog update={startupUpdate} onLater={() => setStartupUpdateHandled(true)} onUpdate={update => {
          setStartupUpdateHandled(true);
          setRequestedUpdate(update);
          goToPage('computer');
          setUpdatesExpanded(true);
        }} />}
      {taskPowerThreadId && taskPowerThreadId === remote.selectedThreadId &&
        <DevicePowerDialog config={config} phase={remote.phase} threadId={taskPowerThreadId} onClose={() => setTaskPowerThreadId(null)} />}
      {inboxSelection && !inboxSelection.threadId && inboxSelection.scope === messageScope && canTransfer && canWriteChat &&
        <InboxDestination files={inboxSelection.files} threads={workbenchThreads} connected={connected}
          allowAntigravity={remote.antigravityAttachments} onClose={() => setInboxSelection(current => current?.threadId ? current : undefined)}
          onSelect={threadId => {
            setInboxSelection({ ...inboxSelection, threadId });
            openRootThread(threadId);
          }} />}
      {archiveTarget && <ArchiveDialog target={archiveTarget} connected={remote.phase === 'connected'} request={remote.archiveRequest} onClose={() => setArchiveTarget(null)} readOnly={!canWriteChat} />}
      {renameTarget && <RenameThreadDialog target={renameTarget} connected={remote.phase === 'connected'}
        onRename={remote.renameThread} onClose={() => setRenameTarget(undefined)} />}
      {deleteAntigravityTarget && <AntigravityDeleteDialog target={deleteAntigravityTarget}
        disabled={remote.phase !== 'connected' || remote.threads.some(thread => thread.id === deleteAntigravityTarget.id &&
          ['running', 'waiting_approval', 'waiting_input'].includes(thread.state))}
        onDelete={async id => {
          await remote.deleteAntigravityThread(id);
          const key = composerDraftKey(cacheScope(config.serverUrl, config.pairingToken), id);
          saveComposerDraft(key, '');
          void saveAttachmentDraft(key, emptyAttachmentDraft).catch(() => undefined);
        }}
        onClose={() => setDeleteAntigravityTarget(undefined)} />}
      {showNewThread && (
        <Suspense fallback={null}><NewThreadSheet messageScope={messageScope} initialPhoto={notePhoto} initialPrompt={reviewPrompt} initialDirectory={newDirectory} desktopOnly={remote.desktopOnly}
          assistant={newAssistant} canCreate={canCreate} recentThreads={workbenchThreads}
          copilot={copilotPicker ? {
            login: copilotLogin,
            projects: copilotProjects.filter(name => visibleForCopilot?.('', name)),
            onOpen: name => {
              setShowNewThread(false);
              if (!copilotLogin) { goToPage('copilot'); return; }
              openCopilot('new');
              if (name) setCopilotProject({ name, login: copilotLogin, scope: messageScope });
            },
          } : undefined}
          canUseAntigravity={remote.antigravityAvailable}
          onChangeAssistant={assistant => { setNewAssistant(assistant); if (assistant === 'codex' && remote.desktopProjectMenus) remote.refreshProjects(); }}
          antigravityAttachments={canTransfer && remote.antigravityAttachments}
          mobileManagedSupported={remote.mobileManagedSupported}
          antigravityModels={antigravityModels}
          codexProjectMenus={remote.desktopProjectMenus} projectStatus={remote.projectStatus}
          projectListState={remote.projectListState} onRefresh={remote.refreshProjects}
          directories={newThreadDirectories()}
          models={remote.models} defaultModel={remote.selectedModel} onClose={() => { setShowNewThread(false); setReviewPrompt(undefined); setNotePhoto(undefined); }} onStart={async (...args) => {
            const fromWorkbench = homePage === 'workbench';
            const started = await remote.startThread(...args);
            if (started) { returnToWorkbench.current = fromWorkbench; goToPage(newAssistant); }
            return started;
          }} /></Suspense>
      )}

    </>
  );
}
