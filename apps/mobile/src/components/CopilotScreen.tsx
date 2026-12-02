import { Capacitor, registerPlugin } from '@capacitor/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AssistantSelect } from './AssistantSelect';
import { AssistantSwitcher, type AssistantPage } from './AssistantSwitcher';
import { ChatIcon, ChevronRightIcon, CloseIcon, GaugeIcon, PlusIcon, ShieldIcon } from './Icons';
import { Composer } from './Composer';
import { ConfirmationDialog } from './ConfirmationDialog';
import { ConnectionStatus } from './ConnectionStatus';
import { Markdown } from './Markdown';
import { deviceRequest, writePhoneClipboard } from '../lib/deviceTools';
import { cacheScope } from '../lib/remoteCache';
import { composerDraftKey } from '../lib/composerDraft';
import type { RemoteConfig } from '../lib/configStore';
import type { ConnectionPhase } from '../types/protocol';
import './copilot.css';

const githubDevice = 'https://github.com/login/device';
const nativeBrowser = registerPlugin<{ openGitHubAuthorization(): Promise<void> }>('AntigravityRemote');
interface Authorization { code: string; expiresAt: number }
interface Account { state: 'connected' | 'pending' | 'signedOut' | 'unconfigured'; login?: string; message?: string; authorization?: Authorization }
interface Quota { id: string; remaining?: number; reset?: string; unlimited: boolean; entitlement?: number }
interface Thread { id: string; title: string; project?: string; updatedAt: number }
interface Turn { id: string; text: string; response: string; state: 'running' | 'completed' | 'stopped' | 'failed'; error?: string }
interface Conversation extends Thread { turns: Turn[] }
const quotaLabels: Record<string, string> = { chat: '聊天', completions: '代码补全', premium_interactions: '高级请求', ai_credits: 'AI Credits' };

function failure(error: unknown) { return error instanceof Error ? error.message : '操作失败，请稍后重试。'; }

export function CopilotScreen({ config, phase, pairedDevice, projects, onChangeAssistant, onReconnect, conversationId, onConversation }: {
  config: RemoteConfig;
  phase: ConnectionPhase;
  pairedDevice: boolean;
  projects: string[];
  onChangeAssistant: (assistant: AssistantPage) => void;
  onReconnect: () => void;
  conversationId?: string;
  onConversation: (id?: string) => void;
}) {
  const [account, setAccount] = useState<Account>();
  const [quotas, setQuotas] = useState<Quota[]>();
  const [threads, setThreads] = useState<Thread[]>([]);
  const [conversation, setConversation] = useState<Conversation>();
  const [error, setError] = useState('');
  const [accountBusy, setAccountBusy] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [showQuota, setShowQuota] = useState(false);
  const [project, setProject] = useState('');
  const [copied, setCopied] = useState(false);
  const requestId = useRef<{ fingerprint: string; id: string } | undefined>(undefined);
  const feed = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const online = phase === 'connected' && !pairedDevice;
  const request = useCallback(<T,>(action: string, body?: object) =>
    deviceRequest<T>(config, 'copilot/' + action, body), [config]);
  const selected = conversation?.id === conversationId ? conversation : undefined;
  const running = selected?.turns.at(-1)?.state === 'running';
  const canChat = online && account?.state === 'connected';

  const refreshStatus = useCallback(async () => {
    const current = await request<Account>('status');
    setAccount(current);
    return current;
  }, [request]);

  useEffect(() => {
    if (!online) return;
    let live = true;
    async function load() {
      try {
        const current = await request<Account>('status');
        if (live) setAccount(current);
      } catch (error) {
        if (live) setError(failure(error));
      }
    }
    void load();
    return () => { live = false; };
  }, [online, request]);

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
  }, [online, request, account?.state]);

  useEffect(() => {
    if (!canChat || conversationId !== undefined) return;
    let live = true;
    void request<{ threads: Thread[] }>('threads').then(data => {
      if (live) setThreads(data.threads);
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

  useEffect(() => {
    if (!showQuota || !canChat) return;
    let live = true;
    void request<{ quotas: Quota[] }>('usage').then(data => { if (live) setQuotas(data.quotas); })
      .catch(error => { if (live) setError(failure(error)); });
    return () => { live = false; };
  }, [showQuota, canChat, request]);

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

  function openChat(id: string) {
    if (id === 'new') setProject('');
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
      setQuotas(undefined);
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
      <header className="top-bar main-top-bar conversation-top-bar copilot-top">
        <button type="button" className="nav-icon-button" aria-label="返回 Copilot 对话列表"
          onClick={() => { setError(''); onConversation(); }}><ChevronRightIcon className="copilot-back-icon" /></button>
        <div className="copilot-heading"><h1>{selected?.title ?? '新建 Copilot 对话'}</h1>
          <small>{selected?.project || 'GitHub Copilot'} · 自动</small></div>
        <ConnectionStatus phase={phase} compact onReconnect={onReconnect} />
      </header>
      <div className="copilot-feed" ref={feed} onScroll={() => {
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
        </section>}
        {conversationId !== 'new' && !selected && <p role="status">{online ? '正在读取对话…' : '电脑离线，连接恢复后读取对话。'}</p>}
        {selected?.turns.map(turn => <article className="copilot-turn" key={turn.id}>
          <div className="copilot-user-message">{turn.text}</div>
          {turn.response && <div className="copilot-reply"><Markdown content={turn.response} /></div>}
          {turn.state === 'running' && <small role="status">Copilot 正在回复…</small>}
          {turn.state === 'stopped' && <small>{turn.error || '已停止回复'}</small>}
          {turn.state === 'failed' && <small role="alert">{turn.error}</small>}
        </article>)}
      </div>
      {error && <p className="copilot-inline-error" role="alert">{error}</p>}
      <Composer draftKey={composerDraftKey(cacheScope(config.serverUrl, config.pairingToken), 'copilot:' + (account?.login ?? '') + ':' + conversationId)}
        assistantName="Copilot" connected={Boolean(canChat && (selected || conversationId === 'new'))}
        running={Boolean(running)} waitForIdle canInterrupt={Boolean(running && online)} canSteer={false} models={[]} skills={[]}
        allowAttachments={false} loadInboxPreview={async () => { throw new Error('暂不支持附件。'); }} onClearInboxFile={() => {}}
        onSend={send} onInterrupt={() => void stop()} />
    </main>;
  }

  return <main className="app-screen thread-screen copilot-screen">
    <header className="top-bar main-top-bar thread-top-bar">
      <div className="app-identity"><span className="project-symbol" aria-hidden="true"><ChatIcon /></span>
        <div className="home-title"><h1>助手</h1><ConnectionStatus phase={phase} onReconnect={onReconnect} /></div>
      </div>
      <div className="top-actions">
        <button type="button" className="new-thread-button" disabled={!canChat} onClick={() => openChat('new')}><PlusIcon />新聊天</button>
      </div>
    </header>
    <AssistantSwitcher assistant="copilot" onChange={onChangeAssistant} />
    <div className="dock-scroll copilot-scroll">
      {pairedDevice ? <div className="copilot-card"><h2>使用主设备连接</h2><p>GitHub 授权和 Copilot 对话当前仅向电脑的主配对设备开放。</p></div>
        : !account && !error ? <p role="status">{online ? '正在读取 Copilot 状态…' : '等待电脑连接…'}</p>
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
        : account?.state === 'connected' ? <>
          <section className="copilot-card">
            <div className="copilot-card-title"><span className="project-symbol" aria-hidden="true"><ShieldIcon /></span>
              <div><h2>GitHub Copilot</h2><small>{account.login ? '@' + account.login : '已连接'}</small></div>
              <button type="button" className="secondary-button" disabled={!online} onClick={() => setDisconnecting(true)}>断开</button></div>
            <button type="button" className="copilot-quota-button" aria-expanded={showQuota}
              onClick={() => { setQuotas(undefined); setError(''); setShowQuota(open => !open); }} disabled={!online}>
              <GaugeIcon aria-hidden="true" /><span>使用额度</span><ChevronRightIcon aria-hidden="true" /></button>
            {showQuota && <div className="copilot-quotas">
              {!quotas ? <p role="status">{error ? '额度暂不可用' : '正在读取额度…'}</p> : !quotas.length ? <p>额度暂不可用</p>
                : quotas.map(quota => <div className="copilot-quota" key={quota.id}>
                  <div><strong>{quotaLabels[quota.id] ?? quota.id.replaceAll('_', ' ')}</strong>
                    <small>{quota.unlimited ? '不限额' : typeof quota.remaining === 'number' ? '剩余 ' + Math.round(quota.remaining) + '%' : '暂不可用'}</small></div>
                  {!quota.unlimited && typeof quota.remaining === 'number' && <progress max="100" value={Math.min(100, Math.max(0, quota.remaining))} aria-label={quotaLabels[quota.id] ?? quota.id} />}
                  {quota.reset && Number.isFinite(Date.parse(quota.reset)) && <small>{new Date(quota.reset).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })} 重置</small>}
                </div>)}
            </div>}
          </section>
          <section className="dock-group"><h2>最近对话</h2>
            {threads.length ? <div className="dock-list">{threads.map(thread => <button key={thread.id} type="button" className="dock-list-row" onClick={() => openChat(thread.id)}>
              <span className="dock-row-icon" aria-hidden="true"><ChatIcon /></span>
              <span className="dock-row-copy"><strong>{thread.title}</strong><small>{thread.project || '无项目'}</small></span><ChevronRightIcon aria-hidden="true" />
            </button>)}</div> : <p className="dock-empty">还没有 Copilot 对话。</p>}
          </section>
        </> : account?.state === 'signedOut' ? <section className="copilot-card">
          <h2>连接 GitHub Copilot</h2><p>使用你在 VS Code 中的 GitHub 账号。授权由这台电脑保存。</p>
          <button type="button" className="primary-button" disabled={!online || accountBusy} onClick={() => void connect()}>
            {accountBusy ? '正在获取设备码…' : '连接 GitHub'}</button>
        </section> : null}
      {(error || account?.message) && <p className="copilot-inline-error" role="alert">{error || account?.message}</p>}
      {!account && error && online && <button className="secondary-button" type="button" onClick={() => {
        setError(''); void refreshStatus().catch(error => setError(failure(error)));
      }}>重试</button>}
    </div>
    {disconnecting && <ConfirmationDialog title="断开 GitHub Copilot？" icon={<CloseIcon />} confirmLabel="断开"
      disabled={!online} onClose={() => setDisconnecting(false)} onConfirm={async () => {
        await request('disconnect', {});
        setAccount({ state: 'signedOut' });
        setThreads([]); setQuotas(undefined); setConversation(undefined); setShowQuota(false); setError('');
      }}><p>这台电脑会清除已保存的授权。同一账号重新连接后可以继续以前的对话。</p></ConfirmationDialog>}
  </main>;
}
