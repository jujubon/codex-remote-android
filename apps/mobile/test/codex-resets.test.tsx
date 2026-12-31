import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { AccountUsagePanel } from '../src/components/AccountUsagePanel';
import { planCountdown, readResets, resetSite, resetStatus } from '../src/lib/codexResets';

const iso = '2027-01-01T08:00:00Z';
const data = { latest_reset: { announced_at: '2026-12-30T01:37:03Z' }, scheduled_reset: { status: 'scheduled', scheduled_for: iso } };

it('uses only scheduled times and never presents elapsed schedules as a confirmed reset', () => {
  const plan = resetStatus({ data }, 1);
  expect(plan.plannedAt).toBe(Date.parse(iso));
  expect(planCountdown(3660000, 0)).toBe('约 1 小时 1 分钟后');
  expect(planCountdown(1, 1)).toContain('等待确认');
  expect(resetStatus({ data: { ...data, scheduled_reset: null, forecast: iso } }, 1).scheduled).toBe(false);
  expect(resetStatus({ data: { ...data, scheduled_reset: { status: 'scheduled', scheduled_for: null } } }, 1).scheduled).toBe(true);
  for (const entry of [null, {}, { data: {} }, { data: { ...data, scheduled_reset: { status: 'scheduled', scheduled_for: 'oops' } } }]) {
    expect(() => resetStatus(entry, 1)).toThrow();
  }
});

it('shows the public source only for Codex and never sends app credentials or chat data', async () => {
  const props = { usage: null, status: '', refresh: () => {} };
  expect(renderToStaticMarkup(<AccountUsagePanel {...props} />)).toContain(resetSite);
  expect(renderToStaticMarkup(<AccountUsagePanel {...props} assistant="antigravity" />)).not.toContain(resetSite);
  const mock = vi.fn(async () => Response.json({ data }));
  vi.stubGlobal('fetch', mock);
  try {
    const controller = new AbortController();
    await readResets(controller.signal, true);
    await readResets(controller.signal);
    expect(mock).toHaveBeenCalledTimes(1);
    expect(mock).toHaveBeenCalledWith('https://codex-resets.com/api/v1/status', {
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store', signal: expect.any(AbortSignal),
    });
  } finally { vi.unstubAllGlobals(); }
});
