import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AccountUsagePanel } from '../src/components/AccountUsagePanel';
import { AccountQuota } from '../src/components/CockpitAccountSwitch';
import { accountWindows, sortCockpitAccounts, type CockpitAccount } from '../src/lib/cockpitQuota';
import { assistantQuotaLabel, assistantQuotaPercent, codexWeeklyPercent, homeQuotaPercent, isCodexPro } from '../src/lib/usageDisplay';
import type { AccountUsage } from '../src/types/protocol';

const week = { group: 'Codex', minutes: 10080, remainingPercent: 0, resetsAt: null };
const five = { group: 'Codex', minutes: 300, remainingPercent: 92, resetsAt: null };
const usage = (plan: string | null): AccountUsage => ({ plan, checkedAt: 1, windows: [week, five] });

describe('Codex account quota', () => {
  it.each(['pro', 'pro_lite', 'Pro_5x', 'pro-20x', 'ChatGPT Pro (20x)', 'ProLite', 'pro100'])('uses the weekly window for %s and preserves zero', plan => {
    const sample = usage(plan);
    expect(isCodexPro(plan)).toBe(true);
    expect(assistantQuotaPercent(sample, 'codex')).toBe(0);
    expect(assistantQuotaLabel(sample, 'codex')).toBe('Codex 周额度');
    expect(homeQuotaPercent(sample, 'codex')).toBeUndefined();
    expect(codexWeeklyPercent(sample)).toBe(0);
  });

  it.each(['plus', null, 'project', 'business_pro', 'professional'])('keeps the actual short window for %s', plan => {
    const sample = usage(plan);
    expect(assistantQuotaPercent(sample, 'codex')).toBe(92);
    expect(assistantQuotaLabel(sample, 'codex')).toBe('Codex 5 小时额度');
    expect(assistantQuotaPercent({ ...sample, windows: [week] }, 'codex')).toBeUndefined();
  });

  it('never substitutes another model, an old five-hour quota or an empty slot for a missing week', () => {
    const sample = { ...usage('pro'), windows: [{ ...week, group: 'Another', limitId: 'model' }, five, { ...five, minutes: null }] };
    expect(assistantQuotaPercent(sample, 'codex')).toBeUndefined();
    expect(assistantQuotaPercent({ ...sample, windows: [{ ...week, group: 'General', limitId: 'codex' }] }, 'codex')).toBe(0);
    const markup = renderToStaticMarkup(<AccountUsagePanel usage={sample} status="" refresh={() => {}} />);
    expect(markup).toContain('Pro 无 5 小时限制');
    expect(markup).toContain('电脑暂未提供周额度');
    expect(markup).not.toContain('92%');
    expect(markup).toContain('Another');
  });

  it('keeps other assistants independent of the plan field', () => {
    const sample = { ...usage('pro'), windows: [{ ...five, group: 'Gemini Models' }] };
    expect(assistantQuotaPercent(sample, 'antigravity')).toBe(92);
    expect(assistantQuotaLabel(sample, 'antigravity')).toBe('Gemini 5 小时额度');
    const markup = renderToStaticMarkup(<AccountUsagePanel assistant="antigravity" usage={sample} status="" refresh={() => {}} />);
    expect(markup).toContain('92%');
    expect(markup).not.toContain('无 5 小时限制');
  });
});

describe('Cockpit snapshots and ordering', () => {
  function account(plan: string, hourly: number, weekly: number, resetsAt: number): CockpitAccount {
    return { key: plan, label: plan, plan, current: false, quota: { checkedAt: 1, status: 'available', windows: [
      { kind: 'hourly', minutes: 300, remainingPercent: hourly, resetsAt },
      { kind: 'weekly', minutes: 10080, remainingPercent: weekly, resetsAt: resetsAt + 100 },
    ] } };
  }

  it('normalizes legacy positions and placeholders by duration, including a weekly zero in the first slot', () => {
    const pro = account('pro', 0, 100, 1);
    pro.quota!.windows[0].minutes = 10080;
    pro.quota!.windows[1].minutes = null;
    pro.quota!.windows[1].resetsAt = null;
    expect(accountWindows(pro)).toEqual([{ kind: 'weekly', minutes: 10080, remainingPercent: 0, resetsAt: 1 }]);
    const markup = renderToStaticMarkup(<AccountQuota account={pro} loading={false} />);
    expect(markup).toContain('周额度');
    expect(markup).toContain('0%');
    expect(markup).not.toContain('100%');
  });

  it('keeps zeros above missing, ignores obsolete Pro limits and expired reset times, and preserves input order', () => {
    const plus = account('plus', 0, 92, 30);
    const pro = account('pro', 97, 40, 25);
    const other = account('other', 70, 0, 10);
    const accounts = [pro, plus, other];
    expect(sortCockpitAccounts(accounts, 'hourly')).toEqual([other, plus, pro]);
    expect(sortCockpitAccounts(accounts, 'weekly')).toEqual([plus, pro, other]);
    expect(sortCockpitAccounts(accounts, 'reset', 20)).toEqual([plus, other, pro]);
    expect(sortCockpitAccounts(accounts, 'original')).toEqual([pro, plus, other]);
    expect(pro.quota?.windows).toHaveLength(2);
  });
});
