import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AccountQuota, switchRequest, SwitchImpact } from '../src/components/CockpitAccountSwitch';
import { quotaCountdown, recommendCockpitAccount, sortCockpitAccounts, subscriptionInfo, type CockpitAccount } from '../src/lib/cockpitQuota';
import type { RemoteThread } from '../src/types/protocol';

const now = Date.UTC(2026, 11, 26, 12);
const minute = 60_000;
const day = 1440 * minute;
function account(key: string, hourly: number, weekly: number, plan = 'plus'): CockpitAccount {
  return { key, label: key, plan, current: false, subscriptionUntil: now + day * 4,
    quota: { checkedAt: now - minute, status: 'available', windows: [
      { kind: 'hourly', minutes: 300, remainingPercent: hourly, resetsAt: now + 65 * minute },
      { kind: 'weekly', minutes: 10080, remainingPercent: weekly, resetsAt: now + 2 * day },
    ] } };
}

describe('Cockpit account guidance', () => {
  it('keeps reservations incompatible with the old immediate route and requires explicit priority', () => {
    expect(switchRequest('selected', 'idle', true)).toEqual({ idleKey: 'selected', waitForIdle: true, confirm: true });
    expect(() => switchRequest('selected', 'idle', false)).toThrow('更新电脑端');
    for (const supported of [true, false]) expect(switchRequest('selected', 'now', supported))
      .toEqual({ key: 'selected', confirm: true, allowTrayExit: true, switchDuringTasks: true });
  });
  it('uses the limiting window, ignores obsolete Pro short limits and leaves ordering alone', () => {
    const list = [account('short', 99, 39), account('long', 25, 100), account('weekly', 0, 80, 'pro_5x')];
    expect(recommendCockpitAccount(list, now)).toMatchObject({ key: 'weekly', reason: expect.stringContaining('80%') });
    expect(list.map(a => a.key)).toEqual(['short', 'long', 'weekly']);
    expect(sortCockpitAccounts(list, 'weekly', now).map(a => a.key)).toEqual(['long', 'weekly', 'short']);
    const current = { ...account('active', 80, 92), current: true };
    expect(recommendCockpitAccount([...list, current], now)?.key).toBe('active');
  });

  it('avoids stale, unverified, incomplete, expired and constrained snapshots', () => {
    const stale = account('stale', 99, 99);
    stale.quota!.status = 'stale';
    const incomplete = account('incomplete', 99, 99);
    incomplete.quota!.windows.shift();
    const old = account('old', 99, 99);
    old.quota!.checkedAt = now - 61 * minute;
    const reset = account('reset', 99, 99);
    reset.quota!.windows[0].resetsAt = now;
    const missing = account('missing', 99, 99);
    missing.quota!.checkedAt = null;
    const invalid = [stale, incomplete, old, reset, missing, account('low', 20, 99),
      { ...account('expired', 99, 99), subscriptionUntil: now }];
    expect(recommendCockpitAccount(invalid, now)).toBeUndefined();
    expect(recommendCockpitAccount([...invalid, account('ok', 21, 33)], now)?.key).toBe('ok');
  });

  it('does not overstate subscription validity or treat a missing date as expired', () => {
    const a = account('test', 55, 66);
    expect(subscriptionInfo(a, now).label).toBe('剩余 4 天');
    expect(subscriptionInfo(a, now + 3 * day + minute)).toMatchObject({ label: '不足 1 天', warning: true });
    expect(subscriptionInfo(a, now + 4 * day).label).toBe('已到期');
    expect(subscriptionInfo({ ...a, subscriptionUntil: undefined }, now).label).toBe('有效期未知');
    expect(subscriptionInfo({ ...a, subscriptionUntil: undefined, plan: 'free' }, now).label).toBe('免费版');
  });

  it('highlights exhausted and low windows with text and avoids claiming past resets have restored quota', () => {
    const input = account('low', 0, 20);
    const render = (at: number) => renderToStaticMarkup(<AccountQuota account={input} loading={false} now={at} />);
    expect(render(now)).toContain('已用完');
    expect(render(now)).toContain('1 小时 5 分后预计恢复');
    expect(render(now)).toContain('额度偏低');
    expect(render(now + 3 * day)).toContain('已到重置时间，请刷新');
    expect(render(now + 3 * day)).not.toContain('预计恢复');
    expect(quotaCountdown(now + 10, now)).toBe('1 分钟后');
  });
});

describe('manual account switch preview', () => {
  it('counts only visible Codex conversations once and avoids assigning them to an account', () => {
    const item = (id: string, state: RemoteThread['state'] = 'running', assistant?: RemoteThread['assistant']) =>
      ({ id, state, title: id, assistant } as RemoteThread);
    const threads = [item('other', 'running', 'antigravity'), item('copilot:skip'), item('same'), item('same'),
      item('waiting', 'waiting_approval'), item('active'), item('answer', 'waiting_input'), item('hiddenName', 'idle')];
    const html = renderToStaticMarkup(<SwitchImpact switchThreads={threads} switchAttention={{ same: { kind: 'approval' } }} />);
    expect(html).toContain('待审批 2');
    expect(html).toContain('运行中 1');
    expect(html).toContain('待回复 1');
    expect(html).toContain('无法确认账号归属');
    expect(html).not.toMatch(/other|copilot:skip|hiddenName/);
  });

  it('does not imply the computer is idle when no active thread data is available', () => {
    expect(renderToStaticMarkup(<SwitchImpact />)).toContain('暂时无法核对');
    expect(renderToStaticMarkup(<SwitchImpact switchThreads={[]} />)).toContain('电脑上可能还有其他任务');
  });
});
