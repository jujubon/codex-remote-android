import { Capacitor, registerPlugin } from '@capacitor/core';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AssistantSelect } from './AssistantSelect';
import type { AssistantPage } from './AssistantSwitcher';
import { ArrowLeftIcon, ChevronDownIcon, ChevronRightIcon, CloseIcon, EditIcon, GaugeIcon, MoreIcon, TrashIcon, UpdateIcon } from './Icons';
import { Composer } from './Composer';
import { ConfirmationDialog } from './ConfirmationDialog';
import { ConnectionStatus } from './ConnectionStatus';
import { Markdown } from './Markdown';
import { MessageCopyButton } from './MessageCopyButton';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { RenameThreadDialog } from './RenameThreadDialog';
import { closeDialogForHandoff } from '../lib/dialogMotion';
import { ThreadList, type ThreadListPosition } from './ThreadList';
import { deviceRequest, writePhoneClipboard } from '../lib/deviceTools';
import { cacheScope } from '../lib/remoteCache';
import { encodeCopilotFiles } from '../lib/copilotAttachments';
import { copilotDraftKey, copilotSubmission, mergeLatestPage, prependPage } from '../lib/copilotChat';
import { useHiddenProjects, useHiddenThreads, useRemovedProjects } from '../lib/hiddenProjects';
import { formatQuotaTime } from '../lib/usageDisplay';
import type { RemoteConfig } from '../lib/configStore';
import type { ConnectionPhase, RemoteThread } from '../types/protocol';
import './copilot.css';

const githubDevice = 'https://github.com/login/device';
const nativeBrowser = registerPlugin<{ openGitHubAuthorization(): Promise<void> }>('AntigravityRemote');
interface Authorization { code: string; expiresAt: number }
interface Account { state: 'connected' | 'pending' | 'signedOut' | 'unconfigured'; login?: string; message?: string; authorization?: Authorization; supportsReceipts?: boolean }
interface Quota { id: string; remaining?: number; reset?: string; unlimited: boolean; entitlement?: number }
interface Thread { id: string; title: string; project?: string; updatedAt: number; state?: Turn['state'] }
type Model = { id: string; name: string };
const autoModel: Model = { id: 'auto', name: '自动' };
export interface CopilotOverview { account: Account; threads?: Thread[]; quotas?: Quota[]; models?: Model[] }
interface Turn { id: string; text: string; files?: string[]; response: string; state: 'running' | 'completed' | 'stopped' | 'failed'; error?: string; saveFailed?: boolean }
interface Conversation extends Thread { model?: string; turns: Turn[]; beforeTurnId?: string | null }
const quotaLabels: Record<string, string> = { chat: '聊天', completions: '代码补全', premium_interactions: '高级请求', ai_credits: 'AI 积分' };
const quotaHelp: Record<string, string> = {
  chat: '在 Copilot Chat 中提问、解释代码或排查问题。',
  completions: '在 VS Code 等编辑器里输入代码时出现的行内建议。',
  premium_interactions: '采用按请求计费的套餐，用于高级模型或功能。不同模型的请求倍率可能不同。',
  ai_credits: '采用按用量计费的套餐，用于聊天、CLI 等功能，消耗取决于模型和处理量。',
};
const emptyAttention = {};

function quotaPercent(quota?: Quota) {
  if (!quota || quota.unlimited || typeof quota.remaining !== 'number' || !Number.isFinite(quota.remaining)) return undefined;
  return Math.round(Math.min(100, Math.max(0, quota.remaining)));
}

export function copilotQuotaSummary(quotas?: Quota[]) {
  const choices = ['ai_credits', 'premium_interactions', 'chat', 'completions']
    .map(id => quotas?.find(quota => quota.id === id));
  const quota = choices.find(item => quotaPercent(item) !== undefined) ?? choices.find(item => item?.unlimited);
  return { percent: quotaPercent(quota), label: quota && quotaLabels[quota.id], unlimited: quota?.unlimited };
}

function listThread(thread: Thread): RemoteThread {
  return { id: 'copilot:' + thread.id, title: thread.title, preview: '', updatedAt: thread.updatedAt,
    cwd: thread.project ?? '', projectless: !thread.project, state: thread.state === 'running' ? 'running' : thread.state === 'failed' ? 'error' : 'idle',
    unread: 0, modelProvider: 'github-copilot', source: null, parentThreadId: null, agentNickname: null, agentRole: null };
}

function failure(error: unknown) { return error instanceof Error ? error.message : '操作失败，请稍后重试。'; }

export function CopilotScreen({ config, phase, phaseDetail, pairedDevice, projects, onChangeAssistant, onReconnect, conversationId, onConversation,
  initialOverview, onOverviewChange, manageConversations, allowAttachments, draftScope }: {
  config: RemoteConfig;
  draftScope?: string;
  phase: ConnectionPhase;
  phaseDetail: string;
  pairedDevice: boolean;
  projects: string[];
  onChangeAssistant: (assistant: AssistantPage) => void;
  onReconnect: () => void;
  conversationId?: string;
  onConversation: (id?: string) => void;
  initialOverview?: CopilotOverview;
  onOverviewChange: (overview: CopilotOverview) => void;
  manageConversations: boolean;
  allowAttachments: boolean;
}) {
  const [overview, setOverview] = useState(() => initialOverview);
  const { account, threads, quotas, models } = overview ?? {};
  const [conversation, setConversation] = useState<Conversation>();
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [statusError, setStatusError] = useState('');
  const [error, setError] = useState('');
  const [accountBusy, setAccountBusy] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [quotaStatus, setQuotaStatus] = useState('');
  const [project, setProject] = useState('');
  const [draftModel, setDraftModel] = useState('auto');
  const [modelsBusy, setModelsBusy] = useState(false);
  const [modelSaving, setModelSaving] = useState(false);
  const [modelError, setModelError] = useState('');
  const [renameTarget, setRenameTarget] = useState<Pick<Thread, 'id' | 'title'>>();
  const [deleteTarget, setDeleteTarget] = useState<Pick<Thread, 'id' | 'title'>>();
  const [copied, setCopied] = useState(false);
  const feed = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ thread: string; before: string; height: number } | undefined>(undefined);
  const follow = useRef(true);
  const modelSheet = useRef<HTMLDialogElement>(null);
  const actionSheet = useRef<HTMLDialogElement>(null);
  const listRevision = useRef(0);
  const deletedConversation = useRef<string>(undefined);
  const position = useRef<ThreadListPosition>({ query: '', filter: '全部项目', scrollTop: 0, expandedParents: new Set() });
  const listScope = `copilot:${cacheScope(config.serverUrl, config.pairingToken)}:${account?.login ?? ''}`;
  const hidden = useHiddenProjects(listScope);
  const hiddenThreads = useHiddenThreads(listScope);
  const removed = useRemovedProjects(listScope);
  const online = phase === 'connected' && !pairedDevice;
  // A delayed status reply from a previous connection must not unlock a new
  // one, even when the app reconnects to exactly the same URL.
  const connection = useMemo(() => ({ online, config }), [online, config]);
  const activeConnection = useRef(connection);
  useLayoutEffect(() => { activeConnection.current = connection; }, [connection]);
  const [verifiedConnection, setVerifiedConnection] = useState<typeof connection>();
  const statusChecked = online && verifiedConnection === connection;
  const draftKey = copilotDraftKey(draftScope ?? cacheScope(config.serverUrl, config.pairingToken),
    account?.login ?? '', conversationId ?? '', project);
  const activeDraft = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    activeDraft.current = draftKey;
    return () => { activeDraft.current = undefined; anchor.current = undefined; };
  }, [draftKey]);
  const request = useCallback(<T,>(action: string, body?: object) =>
    deviceRequest<T>(config, 'copilot/' + action, body), [config]);
  const selected = conversation?.id === conversationId ? conversation : undefined;
  const running = selected?.turns.at(-1)?.state === 'running';
  const hasAccount = account?.state === 'connected' && Boolean(account.login);
  const canOpenChat = online && hasAccount;
  const canChat = canOpenChat && statusChecked;
  const model = conversationId === 'new' ? draftModel : selected?.model ?? 'auto';
  const modelLabel = models?.find(option => option.id === model)?.name ?? (model === 'auto' ? '自动' : model);

  const setAccount = useCallback((next: Account) => {
    if (activeConnection.current !== connection) return;
    setOverview(current => next.state === 'connected' && current?.account.state === 'connected' && next.login === current.account.login
      ? { ...current, account: next } : { account: next });
    setVerifiedConnection(connection);
    setStatusError('');
  }, [connection]);

  useEffect(() => {
    setConversation(undefined);
    setError('');
    setModelError('');
  }, [account?.login]);

  useEffect(() => {
    if (overview && overview.account.state !== 'pending') onOverviewChange(overview);
  }, [overview, onOverviewChange]);

  const refreshStatus = useCallback(async () => {
    const current = await request<Account>('status');
    setAccount(current);
    return current;
  }, [request, setAccount]);

  const retryStatus = statusError && online && <button className="secondary-button" type="button" onClick={() => {
    setStatusError('');
    void refreshStatus().catch(error => setStatusError(failure(error)));
  }}>重试</button>;

  useEffect(() => {
    if (!online) return;
    let live = true;
    async function load() {
      try {
        const current = await request<Account>('status');
        if (live) setAccount(current);
      } catch (error) {
        if (live) setStatusError(failure(error));
      }
    }
    void load();
    return () => { live = false; };
  }, [online, request, setAccount]);

  useEffect(() => {
    if (!online || account?.state !== 'pending') return;
    let timer: number;
    let live = true;
    async function check() {
      try {
        const current = await request<Account>('status');
        if (!live) return;
        setAccount(current);
        setError('');
        if (current.state !== 'pending') return;
      } catch (error) { if (live) setError(failure(error)); }
      if (live) timer = window.setTimeout(check, 1900);
    }
    timer = window.setTimeout(check, 1900);
    return () => { live = false; clearTimeout(timer); };
  }, [online, request, account?.state, setAccount]);

  useEffect(() => {
    if (!canChat || conversationId !== undefined) return;
    let live = true;
    const login = account?.login;
    const revision = listRevision.current;
    void request<{ threads: Thread[] }>('threads').then(data => {
      if (live && revision === listRevision.current) setOverview(current => current?.account.state === 'connected' && current.account.login === login
        ? { ...current, threads: data.threads } : current);
    }).catch(error => { if (live) setError(failure(error)); });
    return () => { live = false; };
  }, [canChat, request, conversationId, account?.login]);

  useEffect(() => {
    if (!canChat || !conversationId || conversationId === 'new') return;
    let live = true;
    let timer: number;
    async function read(initial: boolean) {
      try {
        if (initial) {
          const result = await request<Conversation>('thread', { threadId: conversationId, paged: true });
          if (!live) return;
          setConversation(current => mergeLatestPage(current, result));
          if (result.turns.at(-1)?.state !== 'running') return;
        } else {
          const progress = await request<{ updatedAt: number; turn: Turn }>('progress', { threadId: conversationId });
          if (!live) return;
          const turn = progress.turn;
          setConversation(current => current && current.id === conversationId ? { ...current, updatedAt: progress.updatedAt,
            turns: [...current.turns.filter(item => item.id !== turn.id), turn] } : current);
          if (turn.state !== 'running') return;
        }
      } catch (error) {
        if (!live) return;
        setError(failure(error));
        timer = window.setTimeout(() => void read(initial), 3000);
        return;
      }
      timer = window.setTimeout(() => void read(false), 820);
    }
    void read(true);
    return () => { live = false; clearTimeout(timer); };
  }, [canChat, conversationId, running, request, account?.login]);

  const quotaRequest = useRef(0);
  const refreshQuotas = useCallback(async () => {
    if (!canChat) return;
    const sequence = ++quotaRequest.current;
    const login = account?.login;
    setQuotaStatus('正在读取额度…');
    try {
      const { quotas } = await request<{ quotas: Quota[] }>('usage');
      if (sequence !== quotaRequest.current) return;
      setOverview(current => current?.account.state === 'connected' && current.account.login === login
        ? { ...current, quotas } : current);
      setQuotaStatus(quotas.length ? '' : 'GitHub 暂未提供额度数据。');
    } catch {
      if (sequence === quotaRequest.current) setQuotaStatus('额度暂不可用，可点击刷新重试。');
    }
  }, [account?.login, canChat, request]);

  useEffect(() => {
    if (conversationId !== undefined) return;
    void refreshQuotas();
    return () => { quotaRequest.current++; };
  }, [conversationId, refreshQuotas]);

  useLayoutEffect(() => {
    const element = feed.current;
    const pending = anchor.current;
    if (element && pending && pending.thread === selected?.id && selected.beforeTurnId !== pending.before) {
      element.scrollTop += element.scrollHeight - pending.height;
      anchor.current = undefined;
    } else if (element && follow.current) element.scrollTop = element.scrollHeight;
  }, [selected]);

  async function loadEarlier() {
    const before = selected?.beforeTurnId;
    if (!before || !selected || !canChat || loadingEarlier) return;
    setLoadingEarlier(true);
    try {
      const page = await request<Conversation>('thread', { threadId: selected.id, beforeTurnId: before, paged: true });
      if (activeDraft.current !== draftKey || !feed.current || page.id !== selected.id) return;
      follow.current = false;
      anchor.current = { thread: selected.id, before, height: feed.current.scrollHeight };
      setConversation(current => current?.id === page.id ? prependPage(current, before, page) : current);
      setError('');
    } catch (error) { if (activeDraft.current === draftKey) setError(failure(error)); }
    finally { setLoadingEarlier(false); }
  }

  async function connect() {
    if (accountBusy) return;
    setAccountBusy(true);
    setError('');
    try {
      const authorization = await request<Authorization>('connect', {});
      setCopied(false);
      setAccount({ state: 'pending', authorization });
    } catch (error) { setError(failure(error)); }
    finally { setAccountBusy(false); }
  }

  async function cancel() {
    setAccountBusy(true);
    try {
      await request('cancel', {});
      await refreshStatus();
    } catch (error) { setError(failure(error)); }
    finally { setAccountBusy(false); }
  }

  async function openGitHub() {
    try {
      if (Capacitor.getPlatform() === 'android') await nativeBrowser.openGitHubAuthorization();
      else window.open(githubDevice, '_blank', 'noopener,noreferrer');
    } catch {
      setError('暂时无法打开浏览器，可以在浏览器手动访问 github.com/login/device。');
    }
  }

  function openChat(id: string, project = '') {
    if (id === 'new') { setProject(project); setDraftModel('auto'); }
    setError('');
    follow.current = true;
    onConversation(id);
  }

  async function loadModels(refresh = false) {
    if (!canChat || !manageConversations || modelsBusy) return;
    setModelsBusy(true);
    setModelError('');
    const login = account?.login;
    try {
      const result = await request<{ models: Model[] }>('models', { refresh });
      setOverview(current => current?.account.state === 'connected' && current.account.login === login
        ? { ...current, models: result.models } : current);
    } catch (error) { setModelError(failure(error)); }
    finally { setModelsBusy(false); }
  }

  async function changeModel(value: string) {
    if (!canChat || !manageConversations || running || modelSaving || value === model) return;
    if (conversationId === 'new') { setDraftModel(value); return; }
    if (!selected) return;
    setModelSaving(true);
    setModelError('');
    try {
      const result = await request<Conversation>('model', { threadId: selected.id, model: value, paged: true });
      setConversation(current => current?.id === result.id ? { ...current, model: result.model } : current);
    } catch (error) { setModelError(failure(error)); }
    finally { setModelSaving(false); }
  }

  async function renameChat(id: string, title: string) {
    const updated = await request<Conversation>('rename', { threadId: id, title, paged: true });
    listRevision.current++;
    setConversation(current => current?.id === id ? { ...current, title: updated.title } : current);
    setOverview(current => current && { ...current, threads: current.threads?.map(thread =>
      thread.id === id ? { ...thread, title: updated.title } : thread) });
  }

  async function deleteChat(id: string) {
    await request('delete', { threadId: id, confirm: true });
    listRevision.current++;
    setOverview(current => current && { ...current, threads: current.threads?.filter(thread => thread.id !== id) });
    setConversation(current => current?.id === id ? undefined : current);
    if (conversationId === id) deletedConversation.current = id;
  }

  const conversationDialogs = <>
    {renameTarget && <RenameThreadDialog key={renameTarget.id} target={renameTarget} connected={canChat}
      storageNote="标题将保存到电脑配套服务" onClose={() => setRenameTarget(undefined)} onRename={renameChat} />}
    {deleteTarget && <ConfirmationDialog title="删除 Copilot 对话？" icon={<TrashIcon />} tone="danger"
      confirmLabel="删除对话" pendingLabel="正在删除…" disabled={!canChat} onClose={() => {
        setDeleteTarget(undefined);
        if (deletedConversation.current) {
          const deleted = deletedConversation.current;
          deletedConversation.current = undefined;
          if (conversationId === deleted) onConversation();
        }
      }}
      onConfirm={() => deleteChat(deleteTarget.id)}>
      <p>将从配套服务和 Copilot 会话记录中删除「<strong>{deleteTarget.title}</strong>」。</p>
    </ConfirmationDialog>}
  </>;

  async function send(text: string, files: File[] = []) {
    if (!canChat || running || modelSaving || !conversationId || !account.login) return false;
    try {
      if (files.length && !allowAttachments) throw new Error('请先更新电脑端到 1.30.0 或更高版本。');
      const attachments = files.length ? await encodeCopilotFiles(files) : undefined;
      const submission = await copilotSubmission(draftKey, text, attachments);
      if (activeDraft.current !== draftKey || activeConnection.current !== connection) return false;
      const threadId = conversationId === 'new' ? undefined : conversationId;
      if (!account.supportsReceipts && (await request<Account>('status')).login !== account.login)
        throw new Error('Copilot 账号已变化，请核对后再发送。');
      // Only a deliberate retry may submit again. A failed receipt check never
      // creates a second turn, and a recovered receipt skips file re-upload.
      let found: Conversation | null = null;
      if (submission.retry && account.supportsReceipts) {
        const reply = await request<{ receipt: Conversation | null }>('thread', { login: account.login, threadId, receiptId: submission.id });
        if (reply.receipt !== null && !Array.isArray(reply.receipt?.turns)) throw new Error('电脑未能核实回执，请稍后再试。');
        found = reply.receipt;
      }
      if (activeDraft.current !== draftKey || activeConnection.current !== connection) return false;
      const result = found ?? await request<Conversation>('send', {
        id: submission.id, text, attachments, login: account.login, paged: true,
        ...(conversationId === 'new' ? { project, model } : { threadId: conversationId }),
      });
      if (result.id !== (threadId ?? submission.id) || !Array.isArray(result.turns)) throw new Error('对话回执不匹配，请重新核对。');
      submission.acknowledge();
      if (activeDraft.current !== draftKey || activeConnection.current !== connection) return true;
      setError('');
      setConversation(current => mergeLatestPage(current, result));
      if (conversationId === 'new') onConversation(result.id);
      follow.current = true;
      return true;
    } catch (error) {
      if (activeDraft.current !== draftKey || activeConnection.current !== connection) return false;
      setError(failure(error));
      void refreshStatus().catch(() => {});
      return false;
    }
  }

  async function stop() {
    const turn = selected?.turns.at(-1);
    if (!selected || !turn || turn.state !== 'running') return;
    try {
      const page = await request<Conversation>('stop', { threadId: selected.id, turnId: turn.id, paged: true });
      if (activeDraft.current === draftKey) setConversation(current => mergeLatestPage(current, page));
    }
    catch (error) { setError(failure(error)); }
  }

  if (conversationId !== undefined) {
    return <main className="app-screen conversation-screen copilot-conversation">
      <header className="top-bar conversation-top-bar copilot-top">
        <button type="button" className="back-button nav-icon-button" aria-label="返回 Copilot 对话列表"
          onClick={() => { setError(''); onConversation(); }}><ArrowLeftIcon /></button>
        <div className="conversation-title"><h1>{selected?.title ?? '新建 Copilot 对话'}</h1>
          <div className="session-controls"><span className="session-project">{selected?.project || 'GitHub Copilot'}</span>
            <button type="button" className="session-summary" aria-label="Copilot 模型与额度" aria-haspopup="dialog"
              onClick={() => { modelSheet.current?.showModal(); void loadModels(); if (!quotas) void refreshQuotas(); }}>
              <b>{modelLabel}</b><ChevronDownIcon className="session-chevron" /></button></div></div>
        <div className="conversation-actions">
          <ConnectionStatus phase={phase} compact onReconnect={onReconnect} />
          {manageConversations && selected && <button type="button" className="nav-icon-button conversation-more" aria-label="对话操作"
            aria-haspopup="dialog" onClick={() => actionSheet.current?.showModal()}><MoreIcon /></button>}
        </div>
      </header>
      <div className="message-stream copilot-feed" ref={feed} onScroll={() => {
        const element = feed.current;
        if (element) follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 100;
      }}>
        {conversationId === 'new' && <section className="copilot-card">
          <label htmlFor="copilot-project">归属项目</label>
          <AssistantSelect id="copilot-project" aria-label="归属项目" value={project} onValueChange={setProject}>
            <option value="">无项目</option>
            {projects.map(name => <option value={name} key={name}>{name}</option>)}
          </AssistantSelect>
          <p>项目用于整理对话。消息和所选附件会发送给 GitHub Copilot。</p>
          {online && statusChecked && !hasAccount && <p role="status">请返回助手页连接 GitHub Copilot 后再发送。</p>}
        </section>}
        {conversationId !== 'new' && !selected && <p role="status">{online ? '正在读取对话…' : '电脑离线，连接恢复后读取对话。'}</p>}
        {selected?.beforeTurnId && <button type="button" className="secondary-button copilot-earlier"
          disabled={!canChat || loadingEarlier} onClick={() => void loadEarlier()}>
          {loadingEarlier ? '正在加载…' : '加载更早的对话'}</button>}
        {selected?.turns.map(turn => <div className="copilot-turn" key={turn.id}>
          <article className="message-row role-user"><div className="message-column">
            <div className="message-bubble copilot-user-message">{turn.text}
              {turn.files?.map((name, index) => <div key={index}>附件 · {name}</div>)}
            </div>
            {turn.text && <MessageCopyButton text={turn.text} />}
          </div></article>
          {turn.response && <article className="message-row role-assistant"><div className="message-column">
            <div className="message-bubble"><Markdown content={turn.response} /></div>
            <MessageCopyButton text={turn.response} />
          </div></article>}
          {turn.state === 'running' && <small role="status">Copilot 正在回复…</small>}
          {turn.state === 'stopped' && <small>{turn.error || '已停止回复'}</small>}
          {turn.state === 'failed' && <small role="alert">{turn.error}</small>}
          {(turn.saveFailed || (turn.state === 'completed' && turn.error)) && <small className="copilot-save-warning" role="alert">
            {turn.saveFailed ? '电脑未能保存本轮回复，请先复制需要保留的内容。' : turn.error}</small>}
        </div>)}
      </div>
      {(error || statusError) && <p className="copilot-inline-error" role="alert">{error || statusError}</p>}
      {retryStatus}
      <Composer key={draftKey} draftKey={draftKey}
        assistantName="Copilot" connected={Boolean(canChat && (selected || conversationId === 'new'))}
        allowDisconnectedDraft={conversationId === 'new' && hasAccount}
        modelSwitchPending={modelSaving}
        running={Boolean(running)} waitForIdle canInterrupt={Boolean(running && online)} canSteer={false} models={[]} skills={[]}
        allowAttachments={allowAttachments} loadInboxPreview={async () => { throw new Error('请从手机选择附件。'); }} onClearInboxFile={() => {}}
        onSend={send} onInterrupt={() => void stop()} />
      <AssistantSettingsSheet dialogRef={modelSheet} titleId="copilot-model-title" title="模型与额度" closeLabel="关闭模型设置" onClosed={() => {}}>
        <section className="assistant-model-fields" aria-label="Copilot 模型">
          <div className="agy-model-controls">
            <label className="assistant-model-field"><span>Copilot 模型</span>
              <AssistantSelect aria-label="Copilot 模型" value={model} disabled={!canChat || !manageConversations || !models || running || modelSaving ||
                (conversationId !== 'new' && !selected)} onValueChange={value => void changeModel(value)}>
                {model !== 'auto' && !models?.some(option => option.id === model) && <option value={model} disabled>{modelLabel}</option>}
                {(models ?? [autoModel]).map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
              </AssistantSelect>
            </label>
            <button type="button" className="nav-icon-button agy-model-refresh" aria-label="刷新 Copilot 模型"
              disabled={!canChat || !manageConversations || modelsBusy || modelSaving} onClick={() => void loadModels(true)}>
              <UpdateIcon aria-hidden="true" /></button>
          </div>
          <small className="agy-model-note" role="status">
            {!manageConversations ? '更新电脑配套服务后可更换模型。' : modelsBusy ? '正在读取账号可用模型…' : modelSaving ? '正在保存模型…'
              : modelError || (running ? '本轮结束后可更换模型。' : models && models.every(option => option.id.startsWith('auto'))
                ? '当前账号开放自动选模。所选档位在下一轮生效。' : '所选模型在下一轮生效。')}
          </small>
        </section>
        <CopilotUsage login={account?.login} quotas={quotas} status={quotaStatus} canChat={canChat} refresh={() => void refreshQuotas()} />
      </AssistantSettingsSheet>
      {manageConversations && selected && <AssistantSettingsSheet dialogRef={actionSheet} titleId="copilot-actions-title" title="对话操作"
        closeLabel="关闭对话操作" onClosed={() => {}}>
        <button className="management-row management-card" type="button" disabled={!canChat || running} onClick={() => {
          closeDialogForHandoff(actionSheet.current); setRenameTarget(selected);
        }}><span className="management-icon"><EditIcon /></span><strong>重命名对话</strong><ChevronRightIcon /></button>
        <button className="management-row management-card" type="button" disabled={!canChat || running} onClick={() => {
          closeDialogForHandoff(actionSheet.current); setDeleteTarget(selected);
        }}><span className="management-icon"><TrashIcon /></span><strong>删除对话</strong><ChevronRightIcon /></button>
      </AssistantSettingsSheet>}
      {conversationDialogs}
    </main>;
  }

  const featuredQuota = copilotQuotaSummary(quotas);
  const listEmpty = <div className="copilot-list-state">
      {pairedDevice ? <div className="copilot-card"><h2>使用主设备连接</h2><p>GitHub 授权和 Copilot 对话当前仅向电脑的主配对设备开放。</p></div>
        : !account && !statusError ? <p role="status">{online ? '正在读取 Copilot 状态…' : '等待电脑连接…'}</p>
        : account?.state === 'unconfigured' ? <div className="copilot-card"><h2>等待电脑配置</h2><p>请在 Windows 配套服务上设置 GitHub OAuth Client ID。</p></div>
        : account?.state === 'pending' && account.authorization ? <section className="copilot-card">
          <h2>在 GitHub 授权</h2>
          <p>复制设备码，在 GitHub 用你的 Copilot 账号授权。完成后回到这里。</p>
          <div className="copilot-device-code"><code>{account.authorization.code}</code>
            <button type="button" className="secondary-button" onClick={async () => {
              try { await writePhoneClipboard(account.authorization!.code); setCopied(true); }
              catch { setError('复制失败，可以手动输入设备码。'); }
            }}>{copied ? '已复制' : '复制'}</button>
          </div>
          <div className="copilot-actions">
            <button type="button" className="secondary-button" disabled={!online || accountBusy} onClick={() => void cancel()}>取消</button>
            <button type="button" className="primary-button" onClick={() => void openGitHub()}>打开 GitHub</button>
          </div>
        </section>
        : hasAccount && online && !threads && !error && !statusError ? <p role="status">正在同步 Copilot 对话…</p>
        : account?.state === 'signedOut' ? <section className="copilot-card">
          <h2>连接 GitHub Copilot</h2><p>使用你在 VS Code 中的 GitHub 账号。授权由这台电脑保存。</p>
          <button type="button" className="primary-button" disabled={!online || !statusChecked || accountBusy} onClick={() => void connect()}>
            {accountBusy ? '正在获取设备码…' : '连接 GitHub'}</button>
        </section> : null}
    </div>;
  const issue = error || statusError || account?.message;
  return <>
    <ThreadList accountKey={account?.login ?? 'copilot'} assistant="copilot" onChangeAssistant={onChangeAssistant}
      canCreate={canOpenChat} onCreate={cwd => openChat('new', cwd)}
      onSelect={id => openChat(id.slice('copilot:'.length))} onReconnect={onReconnect}
      position={position} threads={threads?.map(listThread) ?? []} attention={emptyAttention} phase={phase} phaseDetail={phaseDetail}
      hidden={hidden} hiddenThreads={hiddenThreads} removed={removed}
      onRename={manageConversations && canChat ? thread => setRenameTarget({ id: thread.id.slice('copilot:'.length), title: thread.title }) : undefined}
      onDelete={manageConversations && canChat ? thread => setDeleteTarget({ id: thread.id.slice('copilot:'.length), title: thread.title }) : undefined}
      quota={hasAccount && <CopilotUsage login={account.login} quotas={quotas} status={quotaStatus}
        canChat={canChat} refresh={() => void refreshQuotas()} disconnect={() => setDisconnecting(true)} />}
      quotaPercent={featuredQuota.percent} quotaUnlimited={featuredQuota.unlimited} quotaLabel={featuredQuota.label && `${featuredQuota.label}，`}
      listEmpty={hasAccount && threads ? undefined : listEmpty}
      listNotice={issue && <div className="copilot-list-notice">
        <p className="usage-note" role="alert">{issue}</p>{retryStatus}
      </div>} />
    {conversationDialogs}
    {disconnecting && <ConfirmationDialog title="断开 GitHub Copilot？" icon={<CloseIcon />} confirmLabel="断开"
      disabled={!online} onClose={() => setDisconnecting(false)} onConfirm={async () => {
        await request('disconnect', {});
        setAccount({ state: 'signedOut' });
        setConversation(undefined); setError('');
      }}><p>这台电脑会清除已保存的授权。同一账号重新连接后可以继续以前的对话。</p></ConfirmationDialog>}
  </>;
}

export function CopilotUsage({ login, quotas, status, canChat, refresh, disconnect }: {
  login?: string; quotas?: Quota[]; status: string; canChat: boolean; refresh: () => void; disconnect?: () => void;
}) {
  return <section className="account-usage" aria-label="账号与额度">
    <div className="usage-card">
      <div className="usage-heading">
        <div className="usage-title"><GaugeIcon aria-hidden="true" /><h3>账号与额度</h3></div>
        <button type="button" className="nav-icon-button usage-icon-button" aria-label="刷新额度"
          disabled={!canChat || status.startsWith('正在')} onClick={refresh}><UpdateIcon aria-hidden="true" /></button>
      </div>
      <div className="usage-heading copilot-account">
        <span>{login ? '@' + login : 'GitHub Copilot'}</span>
        {disconnect && <button type="button" className="secondary-button" disabled={!canChat} onClick={disconnect}>断开</button>}
      </div>
      {status && <p className="usage-note" role="status">{status}</p>}
      {!!quotas?.length && <div className="usage-group">
        <ul className="usage-windows">{quotas.map(quota => {
          const title = quotaLabels[quota.id] ?? quota.id.replaceAll('_', ' ');
          const remaining = quotaPercent(quota);
          const reset = quota.reset ? Date.parse(quota.reset) : NaN;
          return <li className="usage-window" key={quota.id}>
            <div className="usage-heading"><span>{title}</span>
              <strong>{quota.unlimited ? '不限额' : remaining === undefined ? '暂不可用' : `${remaining}%`}</strong></div>
            {remaining !== undefined && <progress aria-label={`${title}剩余额度`} aria-valuetext={`剩余 ${remaining}%`} value={remaining} max={100} />}
            {quotaHelp[quota.id] && <small>{quotaHelp[quota.id]}</small>}
            {Number.isFinite(reset) && <small>{formatQuotaTime(reset)} 重置</small>}
          </li>;
        })}</ul>
      </div>}
    </div>
  </section>;
}
