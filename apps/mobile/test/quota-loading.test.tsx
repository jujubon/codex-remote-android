import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { AccountUsagePanel } from '../src/components/AccountUsagePanel';
import type { AccountUsage } from '../src/types/protocol';

function render(usage: AccountUsage | null, status: string) {
  return renderToStaticMarkup(<AccountUsagePanel usage={usage} status={status} refresh={() => {}}
    resetConfig={{ serverUrl: 'https://example.invalid', pairingToken: 'fixture' }} />);
}

it('reserves space without claiming a quota while the initial read or an account switch is pending', () => {
  for (const status of ['正在读取额度…', '正在切换账号，稍后自动读取新额度。']) {
    const html = render(null, status);
    expect(html).toContain(status);
    expect(html).toContain('aria-label="账号与额度" aria-busy="true"');
    expect(html).toContain('usage-loading');
    expect(html).toContain('reset-announcement');
    expect(html).toContain('cockpit-accounts-body" data-loading="true"');
    expect(html).not.toMatch(/<progress|更新于|usage-plan|未获取到重置卡信息/);
  }
});

it('reserves separate groups for Antigravity without displaying Codex controls', () => {
  const html = renderToStaticMarkup(<AccountUsagePanel assistant="antigravity" usage={null}
    status="正在读取额度…" refresh={() => {}} />);
  expect(html.match(/usage-loading/g)).toHaveLength(2);
  expect(html).not.toMatch(/<progress|reset-announcement|cockpit-accounts/);
});

it('uses the existing update line for a refresh, preserving the supplied quota including zero', () => {
  const html = render({ plan: 'plus', checkedAt: 1, windows: [
    { group: 'Codex', minutes: 300, remainingPercent: 0, resetsAt: null },
  ] }, '正在读取额度…');
  expect(html).toContain('0%');
  expect(html).toMatch(/class="usage-update"><small[^>]*>更新于 [^<]+<\/small><small[^>]*>正在读取额度…/);
  expect(html).not.toContain('usage-loading');
  expect(html).not.toContain('aria-label="账号与额度" aria-busy');
});

it('keeps errors and retry controls available without a phantom loading card', () => {
  const html = render(null, '读取额度超时，可点击刷新重试。');
  expect(html).toContain('读取额度超时，可点击刷新重试。');
  expect(html).not.toContain('usage-loading');
  expect(html).not.toContain('aria-label="账号与额度" aria-busy');
  expect(html).not.toMatch(/aria-label="刷新额度"[^>]*disabled/);
});
