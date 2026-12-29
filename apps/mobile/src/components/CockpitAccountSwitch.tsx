import { ConfirmationDialog } from './ConfirmationDialog';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { DisclosurePanel } from './DisclosurePanel';
import type { RemoteConfig } from '../lib/configStore';
import type { AttentionTarget } from '../lib/attention';
import type { RemoteThread } from '../types/protocol';
import { deviceRequest } from '../lib/deviceTools';
import { interactionFeedback } from '../lib/interactionFeedback';
import { formatQuotaTime, isCodexPro, usageWindowName } from '../lib/usageDisplay';
import { accountWindows, lowQuota, quotaCountdown, quotaSortOptions, recommendCockpitAccount,
  sortCockpitAccounts, subscriptionInfo, type QuotaSort,
  type CockpitAccount as Account, type CockpitQuota as Quota } from '../lib/cockpitQuota';
import { ChevronDownIcon, UpdateIcon } from './Icons';
import './cockpit-quotas.css';

type Operation = { id: string; stage: 'waiting' | 'cancelled' | 'switching' | 'verified' | 'unverified' | 'failed'; desktop?: 'open' | 'unconfirmed'; connection?: 'shared' | 'normal'; message?: string };
type SwitchMode = 'idle' | 'now';
type SwitchEntry = Pick<Operation, 'stage'> & { at: number; sequence: number; reason?: string };
type SwitchStatus = { operation?: Operation; history?: SwitchEntry[]; canRecheck?: boolean };
const stages = { waiting: '已预约', switching: '切换中', cancelled: '已取消', verified: '已核实', unverified: '待核实', failed: '未完成' };

export function SwitchHistory({ history }: { history: SwitchEntry[] }) {
  if (!history.length) return null;
  return <details className="cockpit-history">
    <summary>切换记录 · {history.length}</summary>
    <small>仅保留本次电脑服务运行期间最近 12 条状态。相同序号属于同一次切号。</small>
    <ol>{history.map(({ at, sequence, stage, reason }, i) => <li key={i}>
      <time>{new Date(at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}</time>
      <span>#{sequence} · {stages[stage]}{reason && ' · ' + reason}</span>
    </li>)}</ol>
  </details>;
}

export function switchRequest(key: string, mode: SwitchMode, supportsIdleSwitch: boolean) {
  if (mode === 'now') return { key, confirm: true, allowTrayExit: true, switchDuringTasks: true };
  if (!supportsIdleSwitch) throw new Error('请先更新电脑端，再预约切换。');
  // An old host only understands "key" and must reject both waiting and cancellation.
  return { idleKey: key, confirm: true, waitForIdle: true };
}

interface SwitchActivity {
  switchThreads?: RemoteThread[];
  switchAttention?: Record<string, AttentionTarget>;
}

export function SwitchImpact({ switchThreads, switchAttention }: SwitchActivity) {
  if (!switchThreads) return <p>暂时无法核对电脑上的 Codex 任务。</p>;
  const seen = new Set<string>();
  const groups: Record<string, string[]> = { 待审批: [], 运行中: [], 待回复: [] };
  for (const t of switchThreads) {
    if ((t.assistant ?? 'codex') !== 'codex' || t.modelProvider === 'github-copilot' || t.id.startsWith('copilot:') || seen.has(t.id)) continue;
    const attention = switchAttention?.[t.id]?.kind;
    const activity = attention === 'approval' || t.state === 'waiting_approval' ? '待审批'
      : attention === 'input' || t.state === 'waiting_input' ? '待回复' : t.state === 'running' ? '运行中' : undefined;
    if (!activity) continue;
    seen.add(t.id);
    groups[activity].push(t.title.trim() || '未命名对话');
  }
  return <section className="cockpit-switch-impact" aria-label="切换影响">
    <strong>手机可见的 Codex 对话</strong>
    {Object.entries(groups).map(([state, titles]) => state === '待回复' && !titles.length ? null :
      <div key={state}><b>{state} {titles.length}</b>
        {!!titles.length && <span>{titles.slice(0, 2).join('、')}</span>}
        {titles.length > 2 && <small>另 {titles.length - 2} 条</small>}
      </div>)}
    <small>无法确认账号归属，电脑上可能还有其他任务。</small>
  </section>;
}

export function AccountQuota({ account, error, loading, now = Date.now() }: { account: Account; error?: string; loading: boolean; now?: number }) {
  const { quota } = account;
  const windows = accountWindows(account);
  const pro = isCodexPro(account.plan ?? quota?.plan);
  const checked = quota?.checkedAt ? formatQuotaTime(quota.checkedAt) : '';
  return <>
    {!!windows.length && <div className="cockpit-quota-grid">{windows.map(window => {
      const name = window.minutes === 10080 ? '周额度' : usageWindowName(window.minutes, window.kind === 'weekly' ? '周额度' : '短期额度');
      const reset = window.resetsAt;
      const passed = reset != null && reset <= now;
      const low = window.remainingPercent <= lowQuota && !passed;
      const empty = window.remainingPercent === 0;
      return <div className="cockpit-quota-window" key={window.minutes ?? window.kind} data-low={low ? empty ? 'empty' : 'low' : undefined}>
        <div><span>{name}</span><strong>{window.remainingPercent}%</strong></div>
        <progress max={100} value={window.remainingPercent} aria-label={`${account.label} ${name}剩余`} />
        {low && <b className="cockpit-quota-alert">{empty ? '已用完' : '额度偏低'}</b>}
        {passed ? <small>{quotaCountdown(reset, now)}</small> : reset
          ? <small>{low && <>{quotaCountdown(reset, now)}{empty ? '预计恢复' : '重置'}<br /></>}{formatQuotaTime(reset)}{!low && ' 重置'}</small>
          : low && <small>重置时间未知</small>}
      </div>;
    })}</div>}
    <p className="usage-note" role="status">
      {pro && '无 5 小时限制 · '}
      {loading ? '正在刷新额度…' : error || (quota?.status !== 'available' && windows.length ? `上次刷新失败${checked ? ` · ${checked} 的额度` : ''}` :
        windows.length ? (checked ? `更新于 ${checked}` : 'Cockpit Tools 缓存') :
          pro ? '暂无周额度记录' :
          quota?.status === 'failed' ? '上次读取额度失败' : '暂无可用额度记录')}
    </p>
  </>;
}

export function CockpitAccountSwitch({ config: { serverUrl, pairingToken }, onVerified, switchThreads, switchAttention }:
  { config: RemoteConfig; onVerified: () => void } & SwitchActivity) {
  const config = useMemo(() => ({ serverUrl, pairingToken }), [serverUrl, pairingToken]);
  const [accountFilter, filterAccounts] = useState('');
  const [expanded, setExpanded] = useState(true);
  const panelId = useId();
  const [accounts, setAccounts] = useState<Account[]>();
  const [sort, setSort] = useState<QuotaSort>('original');
  const [now, setNow] = useState(Date.now);
  const ordered = useMemo(() => accounts && sortCockpitAccounts(accounts, sort, now), [accounts, sort, now]);
  const recommendation = useMemo(() => accounts && accounts.length > 1 && recommendCockpitAccount(accounts, now), [accounts, now]);
  const [selected, setSelected] = useState<Account>();
  const [supportsIdleSwitch, setSupportsIdleSwitch] = useState(false);
  const [mode, setMode] = useState<SwitchMode>('idle');
  const [job, setJob] = useState<Operation>();
  const [history, setHistory] = useState<SwitchEntry[]>([]);
  const [canRecheck, setCanRecheck] = useState(false);
  const [checking, setChecking] = useState(false);
  const updateStatus = useCallback((status: SwitchStatus) => {
    setJob(status.operation);
    setHistory(status.history ?? []);
    setCanRecheck(status.canRecheck === true);
  }, []);
  const [busy, setBusy] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState('');
  const [quotaReading, setQuotaReading] = useState<string>();
  const [quotaError, setQuotaError] = useState<{ key: string; message: string }>();
  const latestOnVerified = useRef(onVerified);
  const confirmedOperation = useRef<string>(undefined);
  const initiatedSwitch = useRef<string>(undefined);
  latestOnVerified.current = onVerified;
  const switching = job?.stage === 'switching';
  const waiting = job?.stage === 'waiting';

  useEffect(() => {
    // The server also returns the last operation on initial load and manual refresh.
    if (!job || !initiatedSwitch.current || initiatedSwitch.current !== job.id || job.stage === 'switching' || job.stage === 'waiting') return;
    initiatedSwitch.current = undefined;
    if (job.stage === 'verified') interactionFeedback('switch');
  }, [job]);

  useEffect(() => {
    if (!expanded) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      clearTimeout(timer);
      if (document.hidden) return;
      setNow(Date.now());
      timer = setTimeout(tick, 60_000);
    };
    tick();
    document.addEventListener('visibilitychange', tick);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', tick); };
  }, [expanded]);

  const refresh = useCallback(async (startIfOffline = false) => {
    setBusy(true);
    setConnecting(startIfOffline);
    setError('');
    setQuotaError(undefined);
    try {
      const list = await deviceRequest<SwitchStatus & { accounts: Account[]; supportsIdleSwitch?: boolean }>(config, 'cockpit/accounts', startIfOffline ? {} : undefined);
      setNow(Date.now());
      setAccounts(list.accounts);
      setSupportsIdleSwitch(list.supportsIdleSwitch === true);
      updateStatus(list);
      if (list.operation?.stage === 'verified' && confirmedOperation.current !== list.operation.id) {
        confirmedOperation.current = list.operation.id;
        latestOnVerified.current();
      }
    } catch (failure) {
      setAccounts(undefined);
      // A queued request can still be cancelled when Cockpit itself is offline.
      const status = await deviceRequest<SwitchStatus>(config, 'cockpit/status').catch(() => undefined);
      if (status) updateStatus(status);
      setAccountError(failure);
    } finally { setBusy(false); setConnecting(false); }
  }, [config, updateStatus]);

  useEffect(() => { void refresh(); }, [refresh]);

  function setAccountError(failure: unknown) {
    setError(failure instanceof Error ? failure.message : '暂时无法连接 Cockpit Tools。');
  }

  async function recheck() {
    if (!canRecheck || !job || busy || checking || job.stage !== 'unverified') return;
    setChecking(true);
    setBusy(true);
    setError('');
    try {
      const status = await deviceRequest<SwitchStatus>(config, 'cockpit/recheck', { operationId: job.id });
      updateStatus(status);
      await refresh();
    } catch (failure) {
      await refresh();
      setAccountError(failure);
    } finally { setChecking(false); setBusy(false); }
  }

  async function switchAccount(account: Account) {
    if (busy || switching || waiting) throw new Error('请等待当前账号操作结束。');
    const body = switchRequest(account.key, mode, supportsIdleSwitch);
    setBusy(true);
    setError('');
    try {
      const started = await deviceRequest<Operation>(config, 'cockpit/switch', body);
      initiatedSwitch.current = started.id;
      setJob(started);
    } catch (failure) {
      // Lost receipts must never cause a second POST.
      await refresh();
      setAccountError(failure);
    } finally { setBusy(false); }
  }

  async function cancelWaiting() {
    if (!job || !waiting || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await deviceRequest<Operation>(config, 'cockpit/switch', { confirm: true, cancelOperationId: job.id });
      setJob(result);
      await refresh();
    } catch (failure) {
      await refresh();
      setAccountError(failure);
    } finally { setBusy(false); }
  }

  async function refreshAccountQuota(account: Account) {
    setQuotaReading(account.key);
    setQuotaError(undefined);
    try {
      const quota = await deviceRequest<Quota>(config, 'cockpit/quota', { key: account.key });
      setNow(Date.now());
      setAccounts(current => current?.map(row => row.key === account.key ? { ...row, quota, plan: quota.plan ?? row.plan } : row));
      if (account.current) latestOnVerified.current();
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : '暂时无法刷新额度。';
      setAccounts(current => current?.map(row => row.key === account.key && row.quota
        ? { ...row, quota: { ...row.quota, status: 'stale' } } : row));
      setQuotaError({ key: account.key, message: accountWindows(account).length ? `${message} 已保留上次记录。` : message });
    } finally { setQuotaReading(undefined); }
  }

  useEffect(() => {
    if (busy || (!switching && !waiting)) return;
    let active = true;
    let polling = false;
    let timer: ReturnType<typeof setTimeout>;
    const deadline = Date.now() + 200_000;
    async function poll() {
      if (!active || document.hidden || polling) return;
      polling = true;
      const result = await deviceRequest<SwitchStatus>(config, 'cockpit/status').catch(() => undefined);
      polling = false;
      if (!active || document.hidden) return;
      const next = result?.operation;
      if (next?.id === job?.id && next && next.stage !== job?.stage) {
        updateStatus(result!);
        if (next.stage === 'verified' || next.stage === 'unverified') {
          void refresh();
        }
        return;
      }
      if (result && next?.id !== job?.id) {
        void refresh();
        return;
      }
      if (!waiting && Date.now() >= deadline) {
        setJob(undefined);
        setError('暂未确认切换结果，请刷新列表或在电脑上核对。');
        return;
      }
      timer = setTimeout(() => void poll(), waiting ? 5000 : 1500);
    }
    function visible() {
      clearTimeout(timer);
      if (!document.hidden) void poll();
    }
    if (!document.hidden) timer = setTimeout(() => void poll(), 1200);
    document.addEventListener('visibilitychange', visible);
    return () => { active = false; clearTimeout(timer); document.removeEventListener('visibilitychange', visible); };
  }, [busy, config, job?.id, job?.stage, refresh, switching, waiting, updateStatus]);

  const search = accountFilter.trim().toLowerCase();
  const matches = search ? ordered?.filter(account =>
    [account.label, account.plan, account.quota?.plan, account.current ? '当前' : ''].some(value => value?.toLowerCase().includes(search))) : ordered;
  const desktopStatus = job?.connection === 'shared' ? '共享桌面已连接。'
    : job?.connection === 'normal' ? '已按普通模式打开。'
    : job?.desktop === 'open' ? 'Codex 桌面已打开。'
    : job?.desktop === 'unconfirmed' ? '暂未确认桌面打开，可在 Codex 首页点「启动」。' : '';
  const status = switching ? '正在关闭旧窗口并切换账号…'
    : job?.stage === 'verified' ? `新账号已验证。${desktopStatus}`
    : job?.stage === 'unverified' ? job.message || `Cockpit 已应用切换，Codex 登录状态仍待核对。${desktopStatus}可刷新账号列表重试。`
    : job?.message;

  const controlsDisabled = busy || switching || Boolean(quotaReading);
  return <section className="cockpit-accounts" aria-busy={busy || switching}>
    <div className="usage-heading">
      <div className="cockpit-heading"><h3>Codex 账号</h3><small>Cockpit Tools</small></div>
      <div className="cockpit-actions">
        {expanded && <button className="nav-icon-button usage-icon-button" type="button" aria-label="刷新账号列表"
          disabled={controlsDisabled} onClick={() => void refresh()}><UpdateIcon aria-hidden="true" /></button>}
        <button className="nav-icon-button usage-icon-button cockpit-toggle" type="button" aria-expanded={expanded} aria-controls={panelId}
          aria-label={expanded ? '收起 Codex 账号' : '展开 Codex 账号'} onClick={() => setExpanded(value => !value)}>
          <ChevronDownIcon aria-hidden="true" />
        </button>
      </div>
    </div>
    <DisclosurePanel id={panelId} open={expanded}><div className="cockpit-accounts-body">
      {error && <p className="computer-feedback" data-tone="error" role="alert">{error}</p>}
      {status && <p className="computer-feedback" data-tone={job?.stage === 'failed' ? 'error' : undefined} role="status">{status}</p>}
      {job?.stage === 'unverified' && canRecheck && <button className="secondary-button" type="button"
        disabled={controlsDisabled} onClick={() => void recheck()}>{checking ? '核实中…' : '重新核实登录与窗口'}</button>}
      <SwitchHistory history={history} />
      {waiting && <button type="button" className="secondary-button" disabled={busy} onClick={() => void cancelWaiting()}>取消等待</button>}
      {error && !accounts && <button type="button" className="secondary-button" disabled={controlsDisabled}
        onClick={() => void refresh(true)}>启动 Cockpit 并读取账号</button>}
        {ordered && (ordered.length > 3 || accountFilter) && <input className="cockpit-filter"
          type="search" aria-label="查找账号或套餐" autoComplete="off" placeholder="查找账号或套餐"
          value={accountFilter} onChange={event => filterAccounts(event.target.value)} />}
        {ordered && ordered.length > 1 && <label className="cockpit-quota-sort">
          账号排序
          <select value={sort} onChange={event => setSort(event.target.value as QuotaSort)}>
            {Object.entries(quotaSortOptions).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </select>
        </label>}
        {ordered && ordered.length > 1 && !recommendation && !controlsDisabled &&
          <p className="usage-note">暂无推荐。请刷新额度，确认订阅有效且近 1 小时内各项剩余均高于 {lowQuota}%。</p>}
        {ordered?.length && !matches?.length ? <button type="button" className="secondary-button"
          onClick={() => filterAccounts('')}>没有匹配账号，清除筛选</button> :
          matches?.length ? <ul className="cockpit-account-list">{matches.map(account => {
          const subscription = subscriptionInfo(account, now);
          const plan = account.plan ?? account.quota?.plan;
          const recommended = !controlsDisabled && recommendation && recommendation.key === account.key;
          return <li key={account.key} data-current={account.current || undefined} data-recommended={recommended || undefined}>
            <div className="cockpit-account-heading">
              <div className="cockpit-account-identity"><strong>{account.label}</strong>
                <small>{plan && plan.toLowerCase() !== 'free' && plan.toUpperCase() + ' · '}
                  <span data-expiring={subscription.warning || undefined}>{subscription.label}</span></small>
                {subscription.date && <small>到期日 {subscription.date}</small>}
              </div>
              <div className="cockpit-actions">
                <button className="nav-icon-button usage-icon-button" type="button" aria-label={`刷新 ${account.label} 的额度`}
                  disabled={controlsDisabled} onClick={() => void refreshAccountQuota(account)}><UpdateIcon aria-hidden="true" /></button>
                {account.current ? <small className="computer-status-pill" data-tone="success">当前</small>
                  : <button className="secondary-button" type="button" disabled={controlsDisabled || waiting} onClick={() => {
                    setError('');
                    setMode('idle');
                    setSelected(account);
                  }}>选用</button>}
              </div>
            </div>
            {recommended && <p className="cockpit-suggestion"><strong>{account.current ? '建议保留' : '推荐'}</strong>{recommendation.reason}</p>}
            <AccountQuota account={account} error={quotaError?.key === account.key ? quotaError.message : undefined} loading={quotaReading === account.key} now={now} />
          </li>;
        })}</ul> : !error && <p className="usage-note" role="status">{connecting ? '正在连接电脑上的 Cockpit Tools…'
          : busy ? '正在读取账号…' : 'Cockpit Tools 中没有已保存的 Codex 账号。'}</p>}
    </div></DisclosurePanel>
    {selected && <ConfirmationDialog title="切换 Codex 账号？" icon={<UpdateIcon />} confirmLabel={mode === 'idle' ? '预约切换' : '立即切换'} pendingLabel="正在请求切换…"
      disabled={controlsDisabled || waiting || (mode === 'idle' && !supportsIdleSwitch)} onConfirm={() => switchAccount(selected)} onClose={() => setSelected(undefined)}>
      <p>切换到 <strong>{selected.label}</strong>。请先保存桌面草稿。</p>
      <div className="segmented-controls" role="group" aria-label="切换时间" data-selected={mode === 'idle' ? 0 : 1}>
        <button type="button" aria-pressed={mode === 'idle'} disabled={busy} onClick={() => setMode('idle')}>空闲后切换</button>
        <button type="button" aria-pressed={mode === 'now'} disabled={busy} onClick={() => setMode('now')}>立即切换</button>
      </div>
      <SwitchImpact switchThreads={switchThreads} switchAttention={switchAttention} />
      {mode === 'idle' ? <p>{supportsIdleSwitch
        ? '确认共享桌面和手机任务空闲后，电脑会关闭旧窗口并切换。离开此页后继续等待，可在账号列表取消。'
        : '暂时无法确认可预约的共享桌面。可在电脑任务中心查看占用。普通窗口和 Cockpit 自管窗口请手动切号。'}</p>
        : <p>即使任务仍在运行也会切换。旧窗口仅驻留托盘时将结束桌面主进程。任务可能中断或暂时无法控制，未保存的草稿可能丢失。</p>}
    </ConfirmationDialog>}
  </section>;
}
