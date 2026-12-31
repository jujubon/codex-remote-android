import { GaugeIcon, UpdateIcon } from './Icons';
import { formatQuotaTime } from '../lib/usageDisplay';
import './copilot.css';

export interface Quota { id: string; remaining?: number; reset?: string; unlimited: boolean; entitlement?: number }
const quotaLabels: Record<string, string> = { chat: '聊天', completions: '代码补全', premium_interactions: '高级请求', ai_credits: 'AI 积分' };
const quotaHelp: Record<string, string> = {
  chat: '在 Copilot Chat 中提问、解释代码或排查问题。',
  completions: '在 VS Code 等编辑器里输入代码时出现的行内建议。',
  premium_interactions: '采用按请求计费的套餐，用于高级模型或功能。不同模型的请求倍率可能不同。',
  ai_credits: '采用按用量计费的套餐，用于聊天、CLI 等功能，消耗取决于模型和处理量。',
};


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

export function CopilotUsage({ login, quotas, status, canChat, refresh, disconnect }: {
  login?: string; quotas?: Quota[]; status: string; canChat: boolean; refresh: () => void; disconnect?: () => void;
}) {
  return <section className="account-usage" aria-label="账号与额度" aria-busy={!quotas && status.startsWith('正在') || undefined}>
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
      {status && <p className={quotas?.length && status.startsWith('正在') ? 'visually-hidden' : 'usage-note'} role="status">{status}</p>}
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
