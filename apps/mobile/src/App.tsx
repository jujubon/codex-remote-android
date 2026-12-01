import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MailTodo } from '@codex-mobile/protocol';
import { ArchiveDialog, type ArchiveTarget } from './components/ArchiveDialog';
import { AntigravityDeleteDialog, type AntigravityDeleteTarget } from './components/AntigravityDeleteDialog';
import { ConversationScreen } from './components/ConversationScreen';
import { ComputerScreen, type ComputerSection } from './components/ComputerScreen';
import { stopCrossNetworkReader } from './components/CrossNetworkReader';
import { DevicePowerDialog } from './components/DeviceTools';
import { HomeNav, type HomePage } from './components/HomeNav';
import { HomeNoticeStack } from './components/HomeNoticeStack';
import { ArrowLeftIcon, CloseIcon } from './components/Icons';
import { WorkbenchScreen } from './components/WorkbenchScreen';
import { UpdatePanel } from './components/ComputerUtilities';
import { NewThreadSheet } from './components/NewThreadSheet';
import { RenameThreadDialog, type RenameThreadTarget } from './components/RenameThreadDialog';
import { SetupScreen } from './components/SetupScreen';
import { ThreadList, type ThreadListPosition } from './components/ThreadList';
import { TrainingScreen } from './components/TrainingScreen';
import { TodoScreen } from './components/TodoScreen';
import { AccountUsagePanel } from './components/AccountUsagePanel';
import { useHiddenProjects, useHiddenThreads, useRemovedProjects } from './lib/hiddenProjects';
import { composerDraftKey, forgetComposerDrafts, saveComposerDraft } from './lib/composerDraft';
import { emptyAttachmentDraft, forgetAttachmentDrafts, saveAttachmentDraft } from './lib/attachmentDrafts';
import { loadAttachmentCleanupPreference, saveAttachmentCleanupPreference } from './lib/attachmentPreferences';
import { cacheScope } from './lib/remoteCache';
import { useRemote } from './hooks/useRemote';
import { clearRemoteConfig, loadRemoteConfig, type RemoteConfig } from './lib/configStore';
import { isPairedDeviceToken } from './lib/devicePairing';
import { initializeNotifications } from './lib/notifications';
import { deviceRequest, loadInboxImage, type InboxFile } from './lib/deviceTools';
import { useDeviceStatus } from './hooks/useDeviceStatus';
import { AssistantDesktopAction } from './components/AssistantDesktopAction';
import { StartupUpdateDialog } from './components/StartupUpdateDialog';
import { useAntigravityUsage } from './hooks/useAntigravityUsage';
import { useAntigravityModels } from './hooks/useAntigravityModels';
import { useStartupUpdate } from './hooks/useStartupUpdate';
import { parseAttentionAction, type AttentionTarget } from './lib/attention';
import { CodexBackground, resumeBackgroundRuntime, startBackgroundRuntime, updateBackgroundThread } from './lib/background';
import type { Assistant } from './types/protocol';
import { compareReleaseVersions, type StartupUpdate } from './lib/updates';
import { homeQuotaPercent } from './lib/usageDisplay';

const assistantPageKey = 'codex-mobile.assistant-page.v1';
const CampusMailScreen = lazy(() => import('./components/CampusMailScreen').then(module => ({ default: module.CampusMailScreen })));
function savedAssistantPage(): Assistant {
  try { return localStorage.getItem(assistantPageKey) === 'antigravity' ? 'antigravity' : 'codex'; }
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
  const [homePage, setHomePage] = useState<HomePage>('workbench');
  const updateReturnPage = useRef<'workbench' | 'computer'>('workbench');
  const [computerSection, setComputerSection] = useState<ComputerSection>();
  const [returningToComputer, setReturningToComputer] = useState(false);
  const [preview, setPreview] = useState(false);
  const [mailSummary, setMailSummary] = useState<{ configured: boolean; recent: number; pending: number }>();
  const returnToWorkbench = useRef(false);
  const [returningToList, setReturningToList] = useState(false);
  const [mailTarget, setMailTarget] = useState<string>();
  const mailReturnPage = useRef<'workbench' | 'todos'>('workbench');
  const [todoTarget, setTodoTarget] = useState<number>();
  const [todoFilter, setTodoFilter] = useState<MailTodo['state']>('pending');
  const [startupUpdateHandled, setStartupUpdateHandled] = useState(false);
  const [requestedUpdate, setRequestedUpdate] = useState<StartupUpdate>();
  const lastAssistantPage = useRef<Assistant>(savedAssistantPage());
  const [taskPowerThreadId, setTaskPowerThreadId] = useState<string | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<ArchiveTarget | null>(null);
  const [renameTarget, setRenameTarget] = useState<RenameThreadTarget>();
  const [deleteAntigravityTarget, setDeleteAntigravityTarget] = useState<AntigravityDeleteTarget>();
  const [showNewThread, setShowNewThread] = useState(false);
  const [newDirectory, setNewDirectory] = useState<string>();
  const [newAssistant, setNewAssistant] = useState<Assistant>('codex');
  const [backgroundError, setBackgroundError] = useState('');
  const [inboxSelection, setInboxSelection] = useState<{ file: InboxFile; threadId?: string }>();
  const [attention, setAttention] = useState<{ threadId: string; target: AttentionTarget }>();
  const [selectedAgentByThread, setSelectedAgentByThread] = useState<Record<string, string | null>>({});
  const threadBackStackRef = useRef<string[]>([]);
  const codexPosition = useRef<ThreadListPosition>(emptyListPosition());
  const antigravityPosition = useRef<ThreadListPosition>(emptyListPosition());
  const remote = useRemote(config ?? null, deleteAttachmentsAfterTurn === true);
  const pairedDevice = isPairedDeviceToken(config?.pairingToken);
  const grants = remote.deviceAccess?.permissions;
  const canWriteChat = !pairedDevice || grants?.includes('chat') === true;
  const canTransfer = !pairedDevice || grants?.includes('files') === true;
  const canControl = !pairedDevice || grants?.includes('control') === true;
  const deviceConfig = useMemo(() => config && remote.connectionUrl && config.serverUrl !== remote.connectionUrl
    ? { ...config, serverUrl: remote.connectionUrl } : config, [config, remote.connectionUrl]);
  useEffect(() => {
    if (!deviceConfig || pairedDevice || remote.phase !== 'connected' || homePage !== 'workbench') return;
    let current = true;
    void deviceRequest<NonNullable<typeof mailSummary>>(deviceConfig, 'mail/overview')
      .then(summary => { if (current) setMailSummary(summary); })
      .catch(() => { if (current) setMailSummary(undefined); });
    return () => { current = false; };
  }, [deviceConfig, pairedDevice, remote.phase, remote.mailRevision, homePage]);
  useEffect(() => { setMailSummary(undefined); }, [config]);
  const startupUpdate = useStartupUpdate(Boolean(config), remote.hostVersion);
  const antigravityUsage = useAntigravityUsage(config, remote.connectionUrl, remote.phase === 'connected');
  const antigravityModels = useAntigravityModels(config, remote.connectionUrl, remote.phase === 'connected');
  const needsAntigravityModels = remote.selectedThread?.assistant === 'antigravity' || (showNewThread && newAssistant === 'antigravity');
  useEffect(() => {
    if (needsAntigravityModels) void antigravityModels.refresh();
  }, [needsAntigravityModels, antigravityModels.refresh]);
  const pageThreads = useMemo(() => remote.threads.filter(thread => (thread.assistant ?? 'codex') === homePage), [remote.threads, homePage]);
  useEffect(() => {
    if (remote.phase !== 'connected') return;
    if ((homePage === 'workbench' || homePage === 'codex') && (!remote.usage || Date.now() - remote.usage.checkedAt >= 60_000)) remote.refreshUsage();
    if ((homePage === 'workbench' || homePage === 'antigravity') && remote.antigravityAvailable &&
        (!antigravityUsage.usage || Date.now() - antigravityUsage.usage.checkedAt >= 60_000)) void antigravityUsage.refresh();
  }, [config, homePage, remote.phase, remote.antigravityAvailable]);
  const listHost = remote.serverId ?? config?.serverUrl ?? '';
  const activeAssistant = homePage === 'codex' || homePage === 'antigravity' ? homePage : lastAssistantPage.current;
  const projectHost = activeAssistant === 'antigravity' ? `antigravity:${listHost}` : listHost;
  const hidden = useHiddenProjects(projectHost);
  const hiddenThreads = useHiddenThreads(listHost);
  const removed = useRemovedProjects(projectHost);
  const workbenchThreads = useMemo(() => remote.threads.filter(thread => {
    const scope = thread.assistant === 'antigravity' ? `antigravity:${listHost}` : listHost;
    return !hiddenThreads.isHidden(thread.id) && !hidden.isHiddenForHost(thread.cwd, scope) && !removed.isHiddenForHost(thread.cwd, scope);
  }), [remote.threads, listHost, hidden.isHiddenForHost, hiddenThreads.isHidden, removed.isHiddenForHost]);
  const showDirectory = (path: string) => Boolean(path) && !hidden.isHidden(path) && !removed.isHidden(path);

  const goToPage = useCallback((page: HomePage) => {
    setReturningToList(false);
    setReturningToComputer(false);
    setHomePage(page);
    setComputerSection(undefined);
    if (page !== 'mail') setMailTarget(undefined);
    if (page !== 'todos') setTodoTarget(undefined);
    if (page === 'codex' || page === 'antigravity') {
      lastAssistantPage.current = page;
      try { localStorage.setItem(assistantPageKey, page); } catch { /* Keep the preference in memory. */ }
    }
  }, []);

  const openMail = useCallback((id?: string, from: 'workbench' | 'todos' = 'workbench') => {
    mailReturnPage.current = from;
    setMailTarget(id);
    goToPage('mail');
  }, [goToPage]);

  const closeMail = useCallback(() => goToPage(mailReturnPage.current), [goToPage]);

  const openUpdates = useCallback((from: 'workbench' | 'computer') => {
    updateReturnPage.current = from;
    goToPage('updates');
  }, [goToPage]);

  const closeUpdates = useCallback(() => {
    goToPage(updateReturnPage.current);
    setReturningToComputer(updateReturnPage.current === 'computer');
  }, [goToPage]);

  const changeComputerSection = useCallback((section?: ComputerSection) => {
    setComputerSection(section);
    setReturningToComputer(section === undefined);
  }, []);

  const openRootThread = useCallback((threadId: string, target?: AttentionTarget, fromWorkbench = false) => {
    threadBackStackRef.current = [];
    returnToWorkbench.current = fromWorkbench;
    goToPage(threadId.startsWith('antigravity:') ? 'antigravity' : 'codex');
    setTaskPowerThreadId(null);
    setAttention(target ? { threadId, target } : undefined);
    setSelectedAgentByThread((current) => ({ ...current, [threadId]: null }));
    remote.selectThread(threadId);
  }, [goToPage, remote.selectThread]);

  useEffect(() => {
    const threadId = remote.selectedThread?.id;
    if (threadId && (remote.selectedThread?.assistant !== 'antigravity' || remote.antigravityAttachments))
      setInboxSelection(current => current && !current.threadId ? { ...current, threadId } : current);
  }, [remote.selectedThread?.id, remote.selectedThread?.assistant, remote.antigravityAttachments]);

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
      goToPage('workbench');
    } else setReturningToList(true);
    remote.selectThread(null);
  }, [goToPage, remote.selectThread, remote.selectedThreadId, selectedAgentByThread]);

  useEffect(() => {
    void loadRemoteConfig().then(setConfig).catch(() => setConfig(null));
    void loadAttachmentCleanupPreference().then(setDeleteAttachmentsAfterTurn).catch(() => setDeleteAttachmentsAfterTurn(false));
    void initializeNotifications();
    if (Capacitor.isNativePlatform()) {
      void SystemBars.setStyle({ style: SystemBarsStyle.Light });
    }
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
    if (!config || !Capacitor.isNativePlatform()) return;
    let listener: { remove: () => Promise<void> } | null = null;
    let disposed = false;
    const consumedNonces = new Set<string>();
    const openAction = (action: { threadId?: string; nonce?: string; action?: string }) => {
      if (disposed || clearingRemoteData.current) return;
      if (action.nonce && consumedNonces.has(action.nonce)) return;
      if (action.nonce) consumedNonces.add(action.nonce);
      const mailId = /^openMail:([a-f0-9]{64})$/.exec(action.action ?? '')?.[1];
      if (mailId) {
        if (pairedDevice) return;
        remote.selectThread(null);
        setShowNewThread(false);
        setShowSettings(false);
        openMail(mailId);
        return;
      }
      if (action.threadId && action.threadId !== 'global') openRootThread(action.threadId, parseAttentionAction(action.action));
    };
    void CodexBackground.addListener('notificationAction', openAction).then((handle) => {
      if (disposed) void handle.remove();
      else listener = handle;
    });
    void CodexBackground.consumePendingAction().then(({ action }) => { if (action) openAction(action); }).catch(() => undefined);
    return () => { disposed = true; void listener?.remove(); };
  }, [config, openMail, openRootThread, pairedDevice, remote.selectThread]);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let listener: { remove: () => Promise<void> } | null = null;
    let disposed = false;
    void CapacitorApp.addListener('backButton', () => {
      const dialog = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]')).at(-1);
      if (dialog) { if (!dialog.hasAttribute('data-confirming')) dialog.close(); }
      else if (showNewThread) setShowNewThread(false);
      else if (showSettings) setShowSettings(false);
      else if (remote.selectedThreadId) navigateBack();
      else if (preview) setPreview(false);
      else if (homePage === 'computer' && computerSection) changeComputerSection();
      else if (homePage === 'updates') closeUpdates();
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
  }, [changeComputerSection, closeMail, closeUpdates, computerSection, goToPage, homePage, navigateBack, preview, remote.selectedThreadId, showNewThread, showSettings]);


  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let listener: { remove: () => Promise<void> } | null = null;
    void LocalNotifications.addListener('localNotificationActionPerformed', ({ notification }) => {
      if (clearingRemoteData.current) return;
      const extra = notification.extra as { threadId?: unknown; action?: unknown; trainingRest?: unknown; personalTodoId?: number } | undefined;
      if (typeof extra?.personalTodoId === 'number') {
        remote.selectThread(null);
        setShowNewThread(false);
        setShowSettings(false);
        setPreview(false);
        setTodoTarget(extra.personalTodoId);
        setTodoFilter('pending');
        goToPage('todos');
        return;
      }
      if (extra?.trainingRest === true) {
        remote.selectThread(null);
        setShowNewThread(false);
        setShowSettings(false);
        goToPage('training');
        return;
      }
      if (typeof extra?.threadId === 'string') openRootThread(extra.threadId, parseAttentionAction(extra.action));
    }).then((handle) => {
      listener = handle;
    });
    return () => void listener?.remove();
  }, [goToPage, openRootThread, remote.selectThread]);

  function resetConnectionView() {
    codexPosition.current = emptyListPosition();
    antigravityPosition.current = emptyListPosition();
    setShowSettings(false);
    setConfig(null);
    setInboxSelection(undefined);
    setAttention(undefined);
    setMailTarget(undefined);
    goToPage('workbench');
  }

  async function forgetConnection() {
    await stopCrossNetworkReader();
    if (Capacitor.isNativePlatform()) await CodexBackground.stop().catch(() => undefined);
    await clearRemoteConfig();
    await saveAttachmentCleanupPreference(false);
    setDeleteAttachmentsAfterTurn(false);
    if (config) {
      const scope = cacheScope(config.serverUrl, config.pairingToken);
      forgetComposerDrafts(scope);
      await forgetAttachmentDrafts(composerDraftKey(scope, '')).catch(() => undefined);
    }
    resetConnectionView();
  }

  async function clearLocalRemoteData() {
    clearingRemoteData.current = true;
    try {
      const [credentialResult, ...cleanup] = await Promise.allSettled([
        clearRemoteConfig(),
        remote.discardLocalRemoteData(),
        stopCrossNetworkReader(),
        forgetAttachmentDrafts(),
        Promise.resolve().then(() => forgetComposerDrafts()),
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

  if (config === undefined) {
    return (
      <main className="loading-screen">
        <img src="/logo.svg?v=5" alt="" className="brand-mark" />
        <p>正在读取安全配置…</p>
      </main>
    );
  }

  const codexUsage = { usage: remote.usage, status: remote.usageStatus, refresh: () => remote.refreshUsage(),
      resetConfig: config && !pairedDevice ? { ...config, serverUrl: remote.connectionUrl || config.serverUrl } : undefined,
      onReset: () => remote.refreshUsage(true) };
  const activeUsage = activeAssistant === 'antigravity' ? antigravityUsage : codexUsage;
  const accountPanel = <AccountUsagePanel {...activeUsage} />;
  const quotaPercent = homeQuotaPercent(activeUsage.usage, activeAssistant);

  if (!config && homePage === 'training' && !showSettings) {
    return <div className="home-shell training-offline-shell">
      <TrainingScreen onBack={() => goToPage('workbench')} />
    </div>;
  }

  if (!config && homePage === 'todos' && !showSettings) {
    return <div className="home-shell training-offline-shell">
      <TodoScreen canLoadMail={false} mailRevision={0} target={todoTarget} filter={todoFilter} onFilter={setTodoFilter}
        onBack={() => goToPage('workbench')} onOpenMail={openMail} />
    </div>;
  }

  if (!config && preview) return <WorkbenchPreview onClose={() => setPreview(false)} />;

  if (!config || showSettings) {
    return (
      <SetupScreen
        initialConfig={config}
        onSaved={(saved) => {
          if (config?.serverUrl !== saved.serverUrl || config?.pairingToken !== saved.pairingToken) {
            void stopCrossNetworkReader();
            setInboxSelection(undefined);
            setAttention(undefined);
          }
          setConfig(saved);
          if (!config || (homePage === 'mail' && isPairedDeviceToken(saved.pairingToken))) goToPage('workbench');
          setShowSettings(false);
        }}
        onCancel={config ? () => setShowSettings(false) : undefined}
        onOpenTraining={!config ? () => { setShowSettings(false); goToPage('training'); } : undefined}
        onPreview={!config ? () => setPreview(true) : undefined}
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
      {!remote.selectedThread && inboxSelection && (
        <div className="error-toast" role="status">
          <span>已选 {inboxSelection.file.fileName} · {inboxSelection.threadId ? '已添加到所选对话的输入框' : '打开对话后发送'}</span>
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

  const phaseDetail = remote.phaseDetail || (homePage === 'codex' && remote.phase === 'connected'
    ? !remote.codexReady ? '已连接电脑，Codex App Server 尚未就绪'
      : remote.compatibility?.desktopIpc === 'incompatible'
        ? `桌面协议版本 ${remote.compatibility.streamVersion ?? '未知'} 尚未适配，部分桌面操作不可用`
        : ''
    : '');
  const draftKey = composerDraftKey(cacheScope(config.serverUrl, config.pairingToken), remote.selectedThread?.id ?? '');
  const connected = remote.phase === 'connected';
  const canCreate = canWriteChat && connected;
  function openNewThread(assistant: Assistant, directory?: string) {
    setNewDirectory(directory);
    setNewAssistant(assistant);
    setShowNewThread(true);
    if (assistant === 'codex' && remote.desktopProjectMenus) remote.refreshProjects();
  }

  return (
    <>
      {remote.selectedThread ? (
        <ConversationScreen
          key={draftKey}
          draftKey={draftKey}
          readOnly={!canWriteChat}
          canTransfer={canTransfer}
          canChangePermissionMode={!pairedDevice}
          inboxFile={inboxSelection?.threadId === remote.selectedThread.id ? inboxSelection.file : undefined}
          loadInboxPreview={(id, signal) => loadInboxImage(config, id, false, signal)}
          onClearInboxFile={id => setInboxSelection(current => current?.file.id === id ? undefined : current)}
          attention={attention?.threadId === remote.selectedThread.id ? attention.target : undefined}
          attentionStatus={remote.threadAttention[remote.selectedThread.id]}
          onTaskPower={canControl ? () => setTaskPowerThreadId(remote.selectedThreadId) : undefined}
          onArchive={canWriteChat && remote.archiveSupported && remote.selectedThread.assistant !== 'antigravity' ? () => setArchiveTarget({ id: remote.selectedThread!.id, title: remote.selectedThread!.title }) : undefined}
          accountPanel={accountPanel}
          onRefreshUsage={activeUsage.refresh}
          notice={notice}
          thread={remote.selectedThread}
          messages={remote.selectedMessages}
          subagents={remote.selectedSubagents}
          approvals={remote.selectedApprovals}
          compaction={remote.selectedCompaction}
          promptQueue={remote.selectedPromptQueue}
          gitDiff={remote.selectedGitDiff}
          models={remote.models}
          skills={remote.skills}
          selectedModel={remote.selectedThread.assistant === 'antigravity' ? remote.selectedThread.model ?? '' : remote.selectedModel}
          modelPending={remote.modelPending}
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
          onCancelQueuedPrompt={remote.cancelQueuedPrompt}
          onPromoteQueuedPrompt={remote.promoteQueuedPrompt}
          onResumePromptQueue={remote.resumePromptQueue}
          onRefreshGitDiff={remote.refreshGitDiff}
          onInterrupt={remote.interrupt}
          onSelectModel={remote.selectModel}
          onSelectEffort={remote.selectEffort}
          onSelectPermissionMode={remote.selectPermissionMode}
          onResolveApproval={remote.resolveApproval}
          onDismissCompaction={() => remote.dismissCompaction(remote.selectedThread!.id)}
          onOpenThread={openNestedThread}
          onLoadAttachment={canTransfer ? remote.loadHostAttachment : undefined}
          onDownloadAttachment={canTransfer ? remote.downloadHostAttachment : undefined}
          onDiscardLocalMessage={remote.discardLocalMessage}
        />
      ) : <div className="home-shell">
        <HomeNoticeStack notice={notice}>
        {homePage === 'workbench' ? (
          <WorkbenchScreen phase={remote.phase} detail={remote.phaseDetail} threads={workbenchThreads} attention={remote.threadAttention}
            quotas={{
              codex: { percent: homeQuotaPercent(codexUsage.usage, 'codex'), panel: <AccountUsagePanel {...codexUsage} />, refresh: codexUsage.refresh },
              antigravity: { percent: homeQuotaPercent(antigravityUsage.usage, 'antigravity'),
                panel: <AccountUsagePanel {...antigravityUsage} />, refresh: antigravityUsage.refresh },
            }}
            canCreate={canCreate} mail={connected ? mailSummary : undefined} onSettings={() => setShowSettings(true)}
            onNew={() => openNewThread(activeAssistant === 'antigravity' && !remote.antigravityAvailable ? 'codex' : activeAssistant)}
            onThread={(id, target) => openRootThread(id, target, true)} onReconnect={remote.reconnect}
            onAssistant={() => goToPage(lastAssistantPage.current)} onTraining={() => goToPage('training')}
            onMail={pairedDevice ? undefined : () => openMail()}
            onTodos={() => { setTodoFilter('pending'); goToPage('todos'); }}
            onConnection={() => { goToPage('computer'); setComputerSection('connection'); }} />
        ) : homePage === 'training' ? (
          <TrainingScreen reviewConfig={deviceConfig ?? undefined} reviewScope={cacheScope(config.serverUrl, config.pairingToken)} reviewUnavailable={
            !connected ? '等待电脑连接，恢复后自动分析。' : !canWriteChat ? '此设备需要聊天权限才能使用 Antigravity 分析。' : undefined
          } />
        ) : homePage === 'todos' ? (
          <TodoScreen mailConfig={pairedDevice ? undefined : deviceConfig ?? undefined} canLoadMail={connected && !pairedDevice}
            mailRevision={remote.mailRevision} target={todoTarget} filter={todoFilter} onFilter={setTodoFilter}
            onBack={() => goToPage('workbench')}
            onOpenMail={id => openMail(id, 'todos')} />
        ) : homePage === 'mail' ? (
          <Suspense fallback={<main className="app-screen computer-screen"><div className="computer-scroll">
            <p className="computer-feedback" role="status">正在打开邮件…</p></div></main>}>
            <CampusMailScreen config={config} connectionUrl={remote.connectionUrl} connected={remote.phase === 'connected'}
              revision={remote.mailRevision} target={mailTarget} onTargetClosed={() => {
                if (mailTarget && mailReturnPage.current === 'todos') closeMail();
                else setMailTarget(undefined);
              }} onBack={closeMail} />
          </Suspense>
        ) : homePage === 'updates' ? (
          <UpdatesScreen config={deviceConfig ?? config} hostVersion={remote.hostVersion} connected={connected}
            requestedUpdate={requestedUpdate} onUpdateStarted={() => setRequestedUpdate(undefined)} onBack={closeUpdates} />
        ) : homePage === 'computer' ? (
          <ComputerScreen config={config}
            codexCompatibility={remote.compatibility}
            deviceAccess={remote.deviceAccess}
            canControl={canControl}
            canTransfer={canTransfer}
            section={computerSection}
            onSection={changeComputerSection}
            returningToOverview={returningToComputer}
            deleteAttachmentsAfterTurn={deleteAttachmentsAfterTurn}
            onChangeAttachmentCleanup={async (enabled) => {
              await saveAttachmentCleanupPreference(enabled);
              setDeleteAttachmentsAfterTurn(enabled);
            }}
            checkSync={remote.checkConversationSync}
            onUseInbox={file => {
              setInboxSelection({ file });
              goToPage(lastAssistantPage.current);
            }}
            connectionUrl={remote.connectionUrl}
            phase={remote.phase}
            detail={phaseDetail}
            onReconnect={remote.reconnect}
            onSettings={() => setShowSettings(true)}
            onUpdates={() => openUpdates('computer')} />
        ) : (
          <ThreadList
            assistant={homePage}
            onChangeAssistant={assistant => { if (assistant !== homePage) goToPage(assistant); }}
            returningFromThread={returningToList}
            canCreate={canWriteChat && remote.phase === 'connected' && (homePage === 'codex' || remote.antigravityAvailable)}
            desktopAction={config && canControl && <AssistantDesktopAction assistant={homePage} config={config}
              connectionUrl={remote.connectionUrl} connected={remote.phase === 'connected'} />}
            attention={remote.threadAttention}
            position={homePage === 'codex' ? codexPosition : antigravityPosition}
            onArchives={homePage === 'codex' && remote.archiveSupported ? () => setArchiveTarget('list') : undefined}
            quota={accountPanel}
            quotaPercent={quotaPercent}
            onOpenQuota={activeUsage.refresh}
            onArchive={canWriteChat && homePage === 'codex' && remote.archiveSupported ? thread => setArchiveTarget({ id: thread.id, title: thread.title }) : undefined}
            onRename={canWriteChat && (compareReleaseVersions(remote.hostVersion, '1.0.8') ?? -1) >= 0 ? setRenameTarget : undefined}
            onDelete={canWriteChat && homePage === 'antigravity' ? thread => setDeleteAntigravityTarget({ id: thread.id, title: thread.title }) : undefined}
            hidden={hidden}
            hiddenThreads={hiddenThreads}
            removed={removed}
            threads={pageThreads}
            phase={remote.phase}
            phaseDetail={phaseDetail}
            onSelect={openRootThread}
            onCreate={cwd => openNewThread(homePage, cwd)}
            onReconnect={remote.reconnect}
          />
        )}
        </HomeNoticeStack>
        <HomeNav page={homePage === 'updates' ? updateReturnPage.current : homePage}
          onNavigate={tab => goToPage(tab === 'assistant' ? lastAssistantPage.current : tab)} />
      </div>}

      {startupUpdate && !startupUpdateHandled && !remote.selectedThreadId && !showNewThread && !archiveTarget && !renameTarget && !deleteAntigravityTarget &&
        <StartupUpdateDialog update={startupUpdate} onLater={() => setStartupUpdateHandled(true)} onUpdate={update => {
          setStartupUpdateHandled(true);
          setRequestedUpdate(update);
          openUpdates('workbench');
        }} />}
      {taskPowerThreadId && taskPowerThreadId === remote.selectedThreadId &&
        <DevicePowerDialog config={config} phase={remote.phase} threadId={taskPowerThreadId} onClose={() => setTaskPowerThreadId(null)} />}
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
        <NewThreadSheet initialDirectory={newDirectory} desktopOnly={remote.desktopOnly}
          assistant={newAssistant}
          canUseAntigravity={remote.antigravityAvailable}
          onChangeAssistant={assistant => { setNewAssistant(assistant); if (assistant === 'codex' && remote.desktopProjectMenus) remote.refreshProjects(); }}
          antigravityAttachments={canTransfer && remote.antigravityAttachments}
          antigravityModels={antigravityModels}
          codexProjectMenus={remote.desktopProjectMenus} projectStatus={remote.projectStatus}
          directories={[...new Set([
            ...remote.desktopProjects.map(project => project.path),
            ...(newAssistant === 'antigravity' || !remote.desktopProjectMenus
              ? remote.threads.filter(thread => !thread.projectless && (thread.assistant ?? 'codex') === newAssistant).map(thread => thread.cwd) : []),
          ].filter(showDirectory))]}
          models={remote.models} defaultModel={remote.selectedModel} onClose={() => setShowNewThread(false)} onStart={async (...args) => {
            const fromWorkbench = homePage === 'workbench';
            const started = await remote.startThread(...args);
            if (started) { returnToWorkbench.current = fromWorkbench; goToPage(newAssistant); }
            return started;
          }} />
      )}

    </>
  );
}

function UpdatesScreen({ config, hostVersion, connected, requestedUpdate, onUpdateStarted, onBack }: {
  config: RemoteConfig; hostVersion: string; connected: boolean; requestedUpdate?: StartupUpdate;
  onUpdateStarted: () => void; onBack: () => void;
}) {
  const { status } = useDeviceStatus(config, connected);
  return <main className="app-screen computer-screen" data-computer-transition="push">
    <header className="top-bar computer-top-bar">
      <button className="nav-icon-button" type="button" aria-label="返回上一页" onClick={onBack}><ArrowLeftIcon /></button>
      <h1>版本与更新</h1>
    </header>
    <div className="computer-scroll"><UpdatePanel config={config} hostVersion={hostVersion} connected={connected}
      hostUpdateSupported={status?.hostUpdateSupported} requestedUpdate={requestedUpdate} onUpdateStarted={onUpdateStarted} /></div>
  </main>;
}

function WorkbenchPreview({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState<'home' | 'approval' | 'continued'>('home');
  return <main className="app-screen dock-screen">
    <header className="top-bar dock-top-bar">
      <div className="dock-identity"><img src="/logo.svg?v=5" alt="" className="top-logo" /><h1>体验工作台</h1></div>
      <button type="button" className="nav-icon-button" aria-label="结束体验" onClick={onClose}><CloseIcon /></button>
    </header>
    <div className="dock-scroll">
      <section className="dock-group" aria-label="审批演示">
        <p className="dock-empty">演示数据 · 体验操作只影响此页面</p>
        <h2>{step === 'home' ? '待你处理' : '整理项目报告'}</h2>
        {step === 'home' ? <div className="dock-list">
          <button type="button" className="dock-list-row" onClick={() => setStep('approval')}>
            <span className="dock-row-copy"><strong>整理项目报告</strong><small>Codex · 智能焊接项目</small></span>
            <span className="dock-task-status" data-attention="true">待审批</span>
          </button>
        </div> : step === 'approval' ? <div className="dock-preview-detail">
          <strong>请求读取项目的 README.md</strong><p>工作目录 · D:/Projects/demo</p>
          <div className="balanced-sheet-actions">
            <button type="button" className="secondary-button" onClick={() => setStep('home')}>返回</button>
            <button type="button" className="primary-button" onClick={() => setStep('continued')}>允许（演示）</button>
          </div>
        </div> : <div className="dock-preview-detail"><strong role="status">任务继续运行</strong>
          <button type="button" className="primary-button" onClick={onClose}>返回连接电脑</button>
        </div>}
      </section>
    </div>
  </main>;
}
