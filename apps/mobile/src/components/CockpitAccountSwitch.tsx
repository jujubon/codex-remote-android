import { ConfirmationDialog } from './ConfirmationDialog';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { DisclosurePanel } from './DisclosurePanel';
import type { RemoteConfig } from '../lib/configStore';
import { deviceRequest } from '../lib/deviceTools';
import { formatQuotaTime, isCodexPro, usageWindowName } from '../lib/usageDisplay';
import { accountWindows, quotaSortOptions, sortCockpitAccounts, type QuotaSort,
  type CockpitAccount as Account, type CockpitQuota as Quota } from '../lib/cockpitQuota';
import { ChevronDownIcon, UpdateIcon } from './Icons';
import './cockpit-quotas.css';

type Operation = { id: string; stage: 'switching' | 'verified' | 'unverified' | 'failed'; desktop?: 'open' | 'unconfirmed'; connection?: 'shared' | 'normal'; message?: string };

const subscriptionDate = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });

function subscriptionLabel(account: Account) {
  const until = account.subscriptionUntil;
  if (!until) return account.plan?.toLowerCase() === 'free' ? '免费版' : '有效期未知';
  return `${until <= Date.now() ? '已到期' : '有效至'} ${subscriptionDate.format(until)}`;
}

export function AccountQuota({ account, error, loading }: { account: Account; error?: string; loading: boolean }) {
  const { quota } = account;
  const windows = accountWindows(account);
  const pro = isCodexPro(account.plan ?? quota?.plan);
  const checked = quota?.checkedAt ? formatQuotaTime(quota.checkedAt) : '';
  return <>
    {!!windows.length && <div className="cockpit-quota-grid">{windows.map(window => {
      const name = window.minutes === 10080 ? '周额度' : usageWindowName(window.minutes, window.kind === 'weekly' ? '周额度' : '短期额度');
      return <div className="cockpit-quota-window" key={window.minutes ?? window.kind}>
        <div><span>{name}</span><strong>{window.remainingPercent}%</strong></div>
        <progress max={100} value={window.remainingPercent} aria-label={`${account.label} ${name}剩余`} />
        {window.resetsAt && <small>{formatQuotaTime(window.resetsAt)} 重置</small>}
      </div>;
    })}</div>}
    <p className="usage-note" role="status">
      {pro && '无 5 小时限制 · '}
      {loading ? '正在刷新额度…' : error || (quota?.status === 'stale' && windows.length ? `上次刷新失败${checked ? ` · ${checked} 的额度` : ''}` :
        windows.length ? (checked ? `更新于 ${checked}` : 'Cockpit Tools 缓存') :
          pro ? '暂无周额度记录' :
          quota?.status === 'failed' ? '上次读取额度失败' : '暂无可用额度记录')}
    </p>
  </>;
}

export function CockpitAccountSwitch({ config: { serverUrl, pairingToken }, onVerified }: { config: RemoteConfig; onVerified: () => void }) {
  const config = useMemo(() => ({ serverUrl, pairingToken }), [serverUrl, pairingToken]);
  const [expanded, setExpanded] = useState(true);
  const panelId = useId();
  const [accounts, setAccounts] = useState<Account[]>();
  const [sort, setSort] = useState<QuotaSort>('original');
  const ordered = useMemo(() => accounts && sortCockpitAccounts(accounts, sort), [accounts, sort]);
  const [selected, setSelected] = useState<Account>();
  const [job, setJob] = useState<Operation>();
  const [busy, setBusy] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState('');
  const [quotaReading, setQuotaReading] = useState<string>();
  const [quotaError, setQuotaError] = useState<{ key: string; message: string }>();
  const latestOnVerified = useRef(onVerified);
  const confirmedOperation = useRef<string>(undefined);
  latestOnVerified.current = onVerified;
  const switching = job?.stage === 'switching';

  const refresh = useCallback(async (startIfOffline = false) => {
    setBusy(true);
    setConnecting(startIfOffline);
    setError('');
    setQuotaError(undefined);
    try {
      const list = await deviceRequest<{ accounts: Account[]; operation?: Operation }>(config, 'cockpit/accounts', startIfOffline ? {} : undefined);
      setAccounts(list.accounts);
      setJob(list.operation);
      if (list.operation?.stage === 'verified' && confirmedOperation.current !== list.operation.id) {
        confirmedOperation.current = list.operation.id;
        latestOnVerified.current();
      }
    } catch (failure) {
      setAccounts(undefined);
      setAccountError(failure);
    } finally { setBusy(false); setConnecting(false); }
  }, [config]);

  useEffect(() => { void refresh(); }, [refresh]);

  function setAccountError(failure: unknown) {
    setError(failure instanceof Error ? failure.message : '暂时无法连接 Cockpit Tools。');
  }

  async function switchAccount(account: Account) {
    if (busy || switching) throw new Error('请等待当前账号操作结束。');
    setBusy(true);
    setError('');
    try {
      setJob(await deviceRequest<Operation>(config, 'cockpit/switch', { key: account.key, confirm: true, allowTrayExit: true, switchDuringTasks: true }));
    } finally { setBusy(false); }
  }

  async function refreshAccountQuota(account: Account) {
    setQuotaReading(account.key);
    setQuotaError(undefined);
    try {
      const quota = await deviceRequest<Quota>(config, 'cockpit/quota', { key: account.key });
      setAccounts(current => current?.map(row => row.key === account.key ? { ...row, quota, plan: quota.plan ?? row.plan } : row));
      if (account.current) latestOnVerified.current();
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : '暂时无法刷新额度。';
      setQuotaError({ key: account.key, message: accountWindows(account).length ? `${message} 已保留上次记录。` : message });
    } finally { setQuotaReading(undefined); }
  }

  useEffect(() => {
    if (!switching) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const deadline = Date.now() + 200_000;
    async function poll() {
      const result = await deviceRequest<{ operation?: Operation }>(config, 'cockpit/status').catch(() => undefined);
      if (!active) return;
      const next = result?.operation;
      if (next?.id === job?.id && next && next.stage !== 'switching') {
        setJob(next);
        if (next.stage === 'verified' || next.stage === 'unverified') {
          void refresh();
        }
        return;
      }
      if ((result && next?.id !== job?.id) || Date.now() >= deadline) {
        setJob(undefined);
        setError('暂未确认切换结果，请刷新列表或在电脑上核对。');
        return;
      }
      timer = setTimeout(() => void poll(), 1500);
    }
    timer = setTimeout(() => void poll(), 1200);
    return () => { active = false; clearTimeout(timer); };
  }, [config, job?.id, refresh, switching]);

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
          disabled={controlsDisabled} onClick={() => void refresh(true)}><UpdateIcon aria-hidden="true" /></button>}
        <button className="nav-icon-button usage-icon-button cockpit-toggle" type="button" aria-expanded={expanded} aria-controls={panelId}
          aria-label={expanded ? '收起 Codex 账号' : '展开 Codex 账号'} onClick={() => setExpanded(value => !value)}>
          <ChevronDownIcon aria-hidden="true" />
        </button>
      </div>
    </div>
    <DisclosurePanel id={panelId} open={expanded}><div className="cockpit-accounts-body">
      {(error || status) && <p className="computer-feedback" data-tone={error || job?.stage === 'failed' ? 'error' : undefined} role="status">{error || status}</p>}
      {error && !accounts && <button type="button" className="secondary-button" disabled={controlsDisabled}
        onClick={() => void refresh(true)}>启动 Cockpit 并读取账号</button>}
        {ordered && ordered.length > 1 && <label className="cockpit-quota-sort">
          账号排序
          <select value={sort} onChange={event => setSort(event.target.value as QuotaSort)}>
            {Object.entries(quotaSortOptions).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </select>
        </label>}
        {ordered?.length ? <ul className="cockpit-account-list">{ordered.map(account => <li key={account.key}>
          <div className="cockpit-account-heading">
            <div className="cockpit-account-identity"><strong>{account.label}</strong>
              <small>{account.plan && account.plan.toLowerCase() !== 'free' && account.plan.toUpperCase() + ' · '}{subscriptionLabel(account)}</small>
            </div>
            <div className="cockpit-actions">
              <button className="nav-icon-button usage-icon-button" type="button" aria-label={`刷新 ${account.label} 的额度`}
                disabled={controlsDisabled} onClick={() => void refreshAccountQuota(account)}><UpdateIcon aria-hidden="true" /></button>
              {account.current ? <small className="computer-status-pill" data-tone="success">当前</small>
                : <button className="secondary-button" type="button" disabled={controlsDisabled} onClick={() => {
                  setError('');
                  setSelected(account);
                }}>选用</button>}
            </div>
          </div>
          <AccountQuota account={account} error={quotaError?.key === account.key ? quotaError.message : undefined} loading={quotaReading === account.key} />
        </li>)}</ul> : !error && <p className="usage-note" role="status">{connecting ? '正在连接电脑上的 Cockpit Tools…'
          : busy ? '正在读取账号…' : 'Cockpit Tools 中没有已保存的 Codex 账号。'}</p>}
    </div></DisclosurePanel>
    {selected && <ConfirmationDialog title="切换 Codex 账号？" icon={<UpdateIcon />} confirmLabel="立即切换" pendingLabel="正在请求切换…"
      disabled={controlsDisabled} onConfirm={() => switchAccount(selected)} onClose={() => setSelected(undefined)}>
      <p>切换到 <strong>{selected.label}</strong>，有任务也会立即切换。请先保存草稿。</p>
      <p>旧窗口关闭后若仅驻留托盘，将结束旧桌面主进程。独立执行服务会保留，但任务可能中断或暂时无法控制，未保存的草稿可能丢失。</p>
    </ConfirmationDialog>}
  </section>;
}
