import type { AttentionTarget } from '../lib/attention';
import type { AccountUsage, Assistant, RemoteThread } from '../types/protocol';
import type { RemoteConfig } from '../lib/configStore';
import { codexWeeklyPercent, formatQuotaTime, isCodexPro, usageWindowGroups, usageWindowName, visibleQuotaWindows } from '../lib/usageDisplay';
import { GaugeIcon, UpdateIcon } from './Icons';
import { CodexResetNotice } from './CodexResetNotice';
import { UsageResetCards } from './UsageResetCards';
import { CockpitAccountSwitch } from './CockpitAccountSwitch';
import './account-usage.css';

const groupLabels: Record<string, string> = { 'Gemini Models': 'Gemini', 'Claude and GPT models': 'Claude / GPT' };

export function AccountUsagePanel({ usage, status, refresh, resetConfig, onReset, switchThreads, switchAttention, assistant = 'codex' }: {
  assistant?: Assistant;
  switchThreads?: RemoteThread[];
  switchAttention?: Record<string, AttentionTarget>;
  usage: AccountUsage | null; status: string; refresh: () => void;
  resetConfig?: RemoteConfig; onReset?: () => void;
}) {
  const reading = status.startsWith('正在');
  const loading = reading && !usage;
  const windows = usage ? visibleQuotaWindows(usage, assistant) : [];
  const pro = assistant === 'codex' && isCodexPro(usage?.plan);
  return <section className="account-usage" aria-label="账号与额度" aria-busy={loading || undefined}>
    <div className="usage-card">
      <div className="usage-heading">
        <div className="usage-title">
          <GaugeIcon aria-hidden="true" />
          <h3>剩余额度</h3>
          {usage?.plan && <span className="usage-plan">{usage.plan.toUpperCase()}</span>}
        </div>
        <button type="button" className="nav-icon-button usage-icon-button" aria-label="刷新额度"
          disabled={reading} onClick={refresh}><UpdateIcon aria-hidden="true" /></button>
      </div>
      {loading && <div className="usage-groups" aria-hidden="true">
        <div className="usage-group usage-loading"><i /><i /></div>
        {assistant === 'antigravity' && <div className="usage-group usage-loading"><i /><i /></div>}
      </div>}
      {status && !reading && <p role="status" className="usage-note">{status}</p>}
      {pro && <p className="usage-note">Pro 无 5 小时限制。{codexWeeklyPercent(usage) === undefined && '电脑暂未提供周额度。'}</p>}
      {!!windows.length && <div className="usage-groups">{usageWindowGroups(windows).map(group => {
        const title = Object.hasOwn(groupLabels, group.name) ? groupLabels[group.name] : group.name;
        return <section className="usage-group" key={group.name} aria-label={title}>
          <h4>{title}</h4>
          <ul className="usage-windows">{group.windows.map((window, index) => {
            const duration = assistant === 'codex' && window.minutes === 10080 ? '周额度' : usageWindowName(window.minutes);
            return <li className="usage-window" key={`${window.minutes}-${index}`}>
              <div className="usage-heading"><span>{duration}</span><strong>{window.remainingPercent}%</strong></div>
              <progress aria-label={`${title} ${duration}剩余额度`} aria-valuetext={`剩余 ${window.remainingPercent}%`} value={window.remainingPercent} max={100} />
              {window.resetsAt && <small>{formatQuotaTime(window.resetsAt)} 重置</small>}
            </li>;
          })}</ul>
        </section>;
      })}</div>}
      {usage && !pro && !windows.length && <p className="usage-note">电脑未提供额度窗口。</p>}
      {(usage || reading) && <div className="usage-update">
        {usage && <small className="usage-note">更新于 {formatQuotaTime(usage.checkedAt)}</small>}
        {reading && <small role="status" className="usage-note">{status}</small>}
      </div>}
    </div>
    {assistant === 'codex' && <CodexResetNotice />}
    {resetConfig && loading && <div className="usage-reset-slot" aria-hidden="true" />}
    {resetConfig && usage?.resetCredits && <UsageResetCards resets={usage.resetCredits} config={resetConfig} refresh={onReset ?? refresh} />}
    {resetConfig && usage && !usage.resetCredits && <p className="usage-note">未获取到重置卡信息。</p>}
    {resetConfig && <CockpitAccountSwitch switchThreads={switchThreads} switchAttention={switchAttention} key={resetConfig.serverUrl} config={resetConfig} onVerified={onReset ?? refresh} />}
  </section>;
}
