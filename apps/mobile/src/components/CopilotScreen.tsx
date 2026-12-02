import { Capacitor, registerPlugin } from '@capacitor/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AssistantSelect } from './AssistantSelect';
import type { AssistantPage } from './AssistantSwitcher';
import { ArrowLeftIcon, CloseIcon, GaugeIcon, UpdateIcon } from './Icons';
import { Composer } from './Composer';
import { ConfirmationDialog } from './ConfirmationDialog';
import { ConnectionStatus } from './ConnectionStatus';
import { Markdown } from './Markdown';
import { ThreadList, type ThreadListPosition } from './ThreadList';
import { deviceRequest, writePhoneClipboard } from '../lib/deviceTools';
import { cacheScope } from '../lib/remoteCache';
import { composerDraftKey } from '../lib/composerDraft';
import { useHiddenProjects, useHiddenThreads, useRemovedProjects } from '../lib/hiddenProjects';
import { formatQuotaTime } from '../lib/usageDisplay';
import type { RemoteConfig } from '../lib/configStore';
import type { ConnectionPhase, RemoteThread } from '../types/protocol';
import './copilot.css';

const githubDevice = 'https://github.com/login/device';
const nativeBrowser = registerPlugin<{ openGitHubAuthorization(): Promise<void> }>('AntigravityRemote');
interface Authorization { code: string; expiresAt: number }
interface Account { state: 'connected' | 'pending' | 'signedOut' | 'unconfigured'; login?: string; message?: string; authorization?: Authorization }
interface Quota { id: string; remaining?: number; reset?: string; unlimited: boolean; entitlement?: number }
interface Thread { id: string; title: string; project?: string; updatedAt: number; state?: Turn['state'] }
export interface CopilotOverview { account: Account; threads?: Thread[]; quotas?: Quota[] }
interface Turn { id: string; text: string; response: string; state: 'running' | 'completed' | 'stopped' | 'failed'; error?: string }
interface Conversation extends Thread { turns: Turn[] }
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

function listThread(thread: Thread): RemoteThread {
  return { id: 'copilot:' + thread.id, title: thread.title, preview: '', updatedAt: thread.updatedAt,
    cwd: thread.project ?? '', projectless: !thread.project, state: thread.state === 'running' ? 'running' : thread.state === 'failed' ? 'error' : 'idle',
    unread: 0, modelProvider: 'github-copilot', source: null, parentThreadId: null, agentNickname: null, agentRole: null };
}

function failure(error: unknown) { return error instanceof Error ? error.message : '操作失败，请稍后重试。'; }

export function CopilotScreen({ config, phase, phaseDetail, pairedDevice, projects, onChangeAssistant, onReconnect, conversationId, onConversation,
  initialOverview, onOverviewChange }: {
  config: RemoteConfig;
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
}) {
  const [overview, setOverview] = useState(() => initialOverview);
  const { account, threads, quotas } = overview ?? {};
  const [conversation, setConversation] = useState<Conversation>();
  const [statusChecked, setStatusChecked] = useState(false);
  const [statusError, setStatusError] = useState('');
  const [error, setError] = useState('');
  const [accountBusy, setAccountBusy] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [quotaStatus, setQuotaStatus] = useState('');
  const [project, setProject] = useState('');
  const [copied, setCopied] = useState(false);
  const requestId = useRef<{ fingerprint: string; id: string } | undefined>(undefined);
  const feed = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const position = useRef<ThreadListPosition>({ query: '', filter: '全部项目', scrollTop: 0, expandedParents: new Set() });
  const listScope = `copilot:${cacheScope(config.serverUrl, config.pairingToken)}:${account?.login ?? ''}`;
  const hidden = useHiddenProjects(listScope);
  const hiddenThreads = useHiddenThreads(listScope);
  const removed = useRemovedProjects(listScope);
  const online = phase === 'connected' && !pairedDevice;
  const request = useCallback(<T,>(action: string, body?: object) =>
    deviceRequest<T>(config, 'copilot/' + action, body), [config]);
  const selected = conversation?.id === conversationId ? conversation : undefined;
  const running = selected?.turns.at(-1)?.state === 'running';
  const hasAccount = account?.state === 'connected';
  const canOpenChat = online && hasAccount;
  const canChat = canOpenChat && statusChecked;

  const setAccount = useCallback((next: Account) => {
    setOverview(current => next.state === 'connected' && current?.account.state === 'connected' && next.login === current.account.login
      ? { ...current, account: next } : { account: next });
    setStatusChecked(true);
    setStatusError('');
  }, []);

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
    void request<{ threads: Thread[] }>('threads').then(data => {
      if (live) setOverview(current => current?.account.state === 'connected' && current.account.login === login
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
          const result = await request<Conversation>('thread', { threadId: conversationId });
          if (!live) return;
          setConversation(result);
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
  }, [canChat, conversationId, running, request]);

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

  useEffect(() => {
    const element = feed.current;
    if (element && follow.current) element.scrollTop = element.scrollHeight;
  }, [selected]);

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
    if (id === 'new') setProject(project);
    setError('');
    follow.current = true;
    requestId.current = undefined;
    onConversation(id);
  }

  async function send(text: string) {
    if (!canChat || running) return false;
    const fingerprint = (conversationId ?? '') + '\n' + project + '\n' + text;
    if (requestId.current?.fingerprint !== fingerprint) requestId.current = { fingerprint, id: crypto.randomUUID() };
    const id = requestId.current.id;
    try {
      const result = await request<Conversation>('send', conversationId === 'new' ? { id, text, project } : { id, text, threadId: conversationId });
      setError('');
      setConversation(result);
      requestId.current = undefined;
      if (conversationId === 'new') onConversation(result.id);
      follow.current = true;
      return true;
    } catch (error) {
      setError(failure(error));
      void refreshStatus().catch(() => {});
      return false;
    }
  }

  async function stop() {
    const turn = selected?.turns.at(-1);
    if (!selected || !turn || turn.state !== 'running') return;
    try { setConversation(await request<Conversation>('stop', { threadId: selected.id, turnId: turn.id })); }
    catch (error) { setError(failure(error)); }
  }

  if (conversationId !== undefined) {
    return <main className="app-screen conversation-screen copilot-conversation">
      <header className="top-bar conversation-top-bar copilot-top">
        <button type="button" className="back-button nav-icon-button" aria-label="返回 Copilot 对话列表"
          onClick={() => { setError(''); onConversation(); }}><ArrowLeftIcon /></button>
        <div className="conversation-title"><h1>{selected?.title ?? '新建 Copilot 对话'}</h1>
          <div className="session-controls"><span className="session-project">{selected?.project || 'GitHub Copilot'}</span>
            <span className="session-project">自动</span></div></div>
        <ConnectionStatus phase={phase} compact onReconnect={onReconnect} />
      </header>
      <div className="message-stream copilot-feed" ref={feed} onScroll={() => {
        const element = feed.current;
        if (element) follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 100;
      }}>
        {conversationId === 'new' && <section className="copilot-card">
          <label htmlFor="copilot-project">归属项目</label>
          <AssistantSelect id="copilot-project" value={project} onChange={event => setProject(event.target.value)}>
            <option value="">无项目</option>
            {projects.map(name => <option value={name} key={name}>{name}</option>)}
          </AssistantSelect>
          <p>项目用于整理对话。你在输入框发送的文字会交给 GitHub Copilot。</p>
          {online && statusChecked && !hasAccount && <p role="status">请返回助手页连接 GitHub Copilot 后再发送。</p>}
        </section>}
        {conversationId !== 'new' && !selected && <p role="status">{online ? '正在读取对话…' : '电脑离线，连接恢复后读取对话。'}</p>}
        {selected?.turns.map(turn => <div className="copilot-turn" key={turn.id}>
          <article className="message-row role-user"><div className="message-column"><div className="message-bubble copilot-user-message">{turn.text}</div></div></article>
          {turn.response && <article className="message-row role-assistant"><div className="message-column"><div className="message-bubble"><Markdown content={turn.response} /></div></div></article>}
          {turn.state === 'running' && <small role="status">Copilot 正在回复…</small>}
          {turn.state === 'stopped' && <small>{turn.error || '已停止回复'}</small>}
          {turn.state === 'failed' && <small role="alert">{turn.error}</small>}
        </div>)}
      </div>
      {(error || statusError) && <p className="copilot-inline-error" role="alert">{error || statusError}</p>}
      {retryStatus}
      <Composer draftKey={composerDraftKey(cacheScope(config.serverUrl, config.pairingToken), 'copilot:' + (account?.login ?? '') + ':' + conversationId)}
        assistantName="Copilot" connected={Boolean(canChat && (selected || conversationId === 'new'))}
        allowDisconnectedDraft={conversationId === 'new' && hasAccount}
        running={Boolean(running)} waitForIdle canInterrupt={Boolean(running && online)} canSteer={false} models={[]} skills={[]}
        allowAttachments={false} loadInboxPreview={async () => { throw new Error('暂不支持附件。'); }} onClearInboxFile={() => {}}
        onSend={send} onInterrupt={() => void stop()} />
    </main>;
  }

  const featuredQuota = ['ai_credits', 'premium_interactions', 'chat'].map(id => quotas?.find(quota => quota.id === id))
    .find(quota => quotaPercent(quota) !== undefined);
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
    <ThreadList key={account?.login ?? 'copilot'} assistant="copilot" onChangeAssistant={onChangeAssistant}
      canCreate={canOpenChat} onCreate={cwd => openChat('new', cwd)}
      onSelect={id => openChat(id.slice('copilot:'.length))} onReconnect={onReconnect}
      position={position} threads={threads?.map(listThread) ?? []} attention={emptyAttention} phase={phase} phaseDetail={phaseDetail}
      hidden={hidden} hiddenThreads={hiddenThreads} removed={removed}
      quota={hasAccount && <CopilotUsage login={account.login} quotas={quotas} status={quotaStatus}
        canChat={canChat} refresh={() => void refreshQuotas()} disconnect={() => setDisconnecting(true)} />}
      quotaPercent={quotaPercent(featuredQuota)} quotaLabel={featuredQuota && `${quotaLabels[featuredQuota.id]}，`}
      listEmpty={hasAccount && threads ? undefined : listEmpty}
      listNotice={issue && <div className="copilot-list-notice">
        <p className="usage-note" role="alert">{issue}</p>{retryStatus}
      </div>} />
    {disconnecting && <ConfirmationDialog title="断开 GitHub Copilot？" icon={<CloseIcon />} confirmLabel="断开"
      disabled={!online} onClose={() => setDisconnecting(false)} onConfirm={async () => {
        await request('disconnect', {});
        setAccount({ state: 'signedOut' });
        setConversation(undefined); setError('');
      }}><p>这台电脑会清除已保存的授权。同一账号重新连接后可以继续以前的对话。</p></ConfirmationDialog>}
  </>;
}

function CopilotUsage({ login, quotas, status, canChat, refresh, disconnect }: {
  login?: string; quotas?: Quota[]; status: string; canChat: boolean; refresh: () => void; disconnect: () => void;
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
        <button type="button" className="secondary-button" disabled={!canChat} onClick={disconnect}>断开</button>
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
