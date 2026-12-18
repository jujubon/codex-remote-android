import { describe, expect, it } from 'vitest';
import { assistantQuotaPercent, codexUsageFailure, codexWeeklyPercent, homeQuotaPercent, usageWindowGroups } from '../src/lib/usageDisplay';
import type { AccountUsage } from '../src/types/protocol';

function usage(...windows: [group: string, minutes: number, remainingPercent: number][]): AccountUsage {
  return { plan: null, checkedAt: 0, windows: windows.map(([group, minutes, remainingPercent]) => ({
    group, minutes, remainingPercent, resetsAt: null,
  })) };
}

it('clears an obsolete Codex quota and prompts for login across host versions', () => {
  const expected = { clearQuota: true, status: 'Codex 登录已失效，请在电脑上的 Codex 重新登录，再刷新额度。' };
  expect(codexUsageFailure('401 Unauthorized; code: token_revoked')).toEqual(expected);
  expect(codexUsageFailure(undefined, 'usage_login_required')).toEqual(expected);
  expect(codexUsageFailure('电脑暂时无法响应')).toEqual({ clearQuota: false, status: '电脑暂时无法响应' });
});

describe('home quota ring', () => {
  it('shows the Codex five-hour window even when the weekly or separate model quota is lower', () => {
    expect(homeQuotaPercent(usage(['separate-model', 300, 5], ['Codex', 10080, 4], ['Codex', 300, 83]), 'codex')).toBe(83);
    expect(homeQuotaPercent(usage(['Codex', 10080, 4]), 'codex')).toBeUndefined();
  });

  it('keeps weekly Codex separate from five-hour and model-specific limits', () => {
    expect(codexWeeklyPercent(usage(['Other', 10080, 94], ['Codex', 300, 71], ['Codex', 10080, 0]))).toBe(0);
    expect(codexWeeklyPercent(usage(['Codex', 300, 30], ['Other', 10080, 54]))).toBeUndefined();
  });

  it('shows the Gemini weekly window on the workbench and preserves an exhausted zero', () => {
    const quotas = usage(['Claude and GPT models', 10080, 99], ['Gemini Models', 10080, 5], ['Gemini Models', 300, 64]);
    expect(homeQuotaPercent(quotas, 'antigravity')).toBe(5);
    expect(assistantQuotaPercent(quotas, 'antigravity')).toBe(64);
    expect(homeQuotaPercent(usage(['Gemini Models', 10080, 0]), 'antigravity')).toBe(0);
    expect(assistantQuotaPercent(usage(['Gemini Models', 10080, 90]), 'antigravity')).toBe(90);
    expect(homeQuotaPercent(usage(['Claude and GPT models', 10080, 80], ['Gemini Models', 300, 90]), 'antigravity')).toBeUndefined();
  });
});

it('shows five hours above seven days in each Antigravity group without changing the source data', () => {
  const { windows } = usage(['Gemini Models', 10080, 22], ['Claude and GPT models', 10080, 13],
    ['Claude and GPT models', 300, 80], ['Gemini Models', 300, 0]);
  expect(usageWindowGroups(windows).map(group => [group.name, group.windows.map(window => window.remainingPercent)]))
    .toEqual([['Gemini Models', [0, 22]], ['Claude and GPT models', [80, 13]]]);
  expect(windows.map(window => window.remainingPercent)).toEqual([22, 13, 80, 0]);
});
