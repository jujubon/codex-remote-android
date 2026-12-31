export const resetSite = 'https://codex-resets.com/zh-CN';
const endpoint = 'https://codex-resets.com/api/v1/status';
export type ResetStatus = {
  scheduled: boolean;
  plannedAt?: number;
  latestAt?: number;
  checkedAt: number;
};

function timestamp(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

// Only announced dates. Neither the site's watch forecast nor a past
// scheduled time confirms that a user's allowance has been replenished.
export function resetStatus(value: unknown, now: number): ResetStatus {
  const { scheduled_reset: plan, latest_reset: last } = (value as {
    data?: { scheduled_reset?: { status?: unknown; scheduled_for?: unknown } | null;
      latest_reset?: { announced_at?: unknown } | null };
  } | null)?.data ?? {};
  if (plan !== null && (plan?.status !== 'scheduled' ||
      (plan.scheduled_for !== null && timestamp(plan.scheduled_for) === undefined))) throw new Error('Invalid schedule');
  const latestAt = timestamp(last?.announced_at);
  if (last !== null && latestAt === undefined) throw new Error('Invalid announcement');
  return { scheduled: plan !== null, plannedAt: timestamp(plan?.scheduled_for), latestAt, checkedAt: now };
}

let cached: ResetStatus | undefined;
export const freshness = 5 * 60_000;
export async function readResets(signal: AbortSignal, force = false) {
  const now = Date.now();
  if (!force && cached && now >= cached.checkedAt && now - cached.checkedAt < freshness &&
      !(cached.plannedAt && cached.checkedAt < cached.plannedAt && cached.plannedAt <= now)) return cached;
  // Public endpoint only. No device API, credentials, cookies or chat data.
  const response = await fetch(endpoint, {
    credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(9000)]),
  });
  if (!response.ok || Number(response.headers.get('Content-Length')) > 131072) throw new Error('No status');
  const source = await response.text();
  if (signal.aborted || source.length > 131072) throw new Error('No status');
  return cached = resetStatus(JSON.parse(source), Date.now());
}

export function planCountdown(plannedAt: number, now: number) {
  const minutes = Math.ceil((plannedAt - now) / 60_000);
  if (minutes <= 0) return '计划时间已到，等待确认';
  const hours = Math.floor(minutes / 60);
  return '约 ' + [hours ? hours + ' 小时' : '', minutes % 60 ? minutes % 60 + ' 分钟' : ''].filter(Boolean).join(' ') + '后';
}
