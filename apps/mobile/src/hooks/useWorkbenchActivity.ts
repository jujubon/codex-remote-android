import { loadPersonalTodos, type PersonalTodo } from '../lib/personalTodos';
import { loadTraining } from '../lib/trainingStore';
import { useEffect, useMemo, useState } from 'react';
import type { MailTodo } from '@codex-mobile/protocol';
import type { CopilotOverview } from '../components/CopilotScreen';
import type { RemoteConfig } from '../lib/configStore';
import { deviceRequest } from '../lib/deviceTools';
import { cacheScope } from '../lib/remoteCache';
import { copilotVisibilityScope, readThreadVisibility } from '../lib/hiddenProjects';

type MailSummary = { configured: boolean; recent: number; pending: number };
type CopilotThreads = NonNullable<CopilotOverview['threads']>;

export function useWorkbenchActivity(config: RemoteConfig | null | undefined, scope: string, mailRevision: number, copilotAvailable: boolean,
  targetConfig?: RemoteConfig | null, todoSources = false) {
  const [mail, setMail] = useState<{ scope: string; summary?: MailSummary; tasks?: MailTodo[] }>();
  const [copilot, setCopilot] = useState<{ session: object; login?: string; threads?: CopilotThreads }>();
  const [usage, setUsage] = useState<{ session: object; login?: string; checkedAt?: number; quotas?: CopilotOverview['quotas']; status: string }>();
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!config) return;
    let active = true;
    void Promise.allSettled([
      deviceRequest<MailSummary>(config, 'mail/overview'),
      deviceRequest<MailTodo[]>(config, 'mail/tasks'),
    ]).then(([summary, tasks]) => {
      if (active) setMail({ scope, summary: summary.status === 'fulfilled' ? summary.value : undefined,
        tasks: tasks.status === 'fulfilled' ? tasks.value : undefined });
    });
    return () => { active = false; };
  }, [config, scope, mailRevision]);

  // Returning from a conversation, reconnecting, or changing routes requires a fresh account check.
  const session = useMemo(() => ({ device: config ?? targetConfig, loadUsage: !!config, loadThreads: !!config || todoSources }),
    [config, targetConfig, todoSources, scope, copilotAvailable, revision]);
  useEffect(() => {
    const device = session.device;
    if (!device || !copilotAvailable) return;
    let active = true;
    let poll = 0;
    const refresh = () => { if (active && !document.hidden) setRevision(value => value + 1); };
    document.addEventListener('visibilitychange', refresh);
    const unavailable = '额度暂不可用，可点击刷新重试。';
    const status = () => deviceRequest<CopilotOverview['account']>(device, 'copilot/status');
    const failed = () => {
      if (!active) return;
      setCopilot({ session, threads: [] });
      setUsage({ session, status: unavailable });
      window.clearTimeout(poll);
      poll = window.setTimeout(refresh, 20_000);
    };
    const load = async (includeUsage: boolean) => {
      if (!active || document.hidden) return;
      const account = await status();
      if (!active) return;
      const login = account.login;
      if (account.state !== 'connected' || !login) {
        setCopilot({ session, threads: [] });
        setUsage({ session, status: account.state === 'unconfigured' ? '请先在电脑配置 Copilot。' : '请在助手页连接 GitHub Copilot。' });
        return;
      }
      setCopilot(old => old?.session === session && old.login === login ? old : { session, login });
      if (!session.loadThreads) return;
      setUsage(old => old?.session === session && old.login === login ? old : { session, login, status: '正在读取额度…' });
      const loadUsage = includeUsage && session.loadUsage;
      const [listed, quota] = await Promise.allSettled([
        deviceRequest<{ threads: CopilotThreads }>(device, 'copilot/threads'),
        loadUsage ? deviceRequest<{ quotas: NonNullable<CopilotOverview['quotas']> }>(device, 'copilot/usage') : undefined,
      ]);
      if (!active) return;
      const check = await status();
      if (!active) return;
      if (check.state !== 'connected' || check.login !== login) { refresh(); return; }
      if (loadUsage) {
        const quotas = quota.status === 'fulfilled' ? quota.value?.quotas : undefined;
        setUsage({ session, login, checkedAt: quotas ? Date.now() : undefined, quotas,
          status: !quotas ? unavailable : quotas.length ? '' : 'GitHub 暂未提供额度数据。' });
      }
      const visibility = readThreadVisibility(copilotVisibilityScope(scope, cacheScope(device.serverUrl, device.pairingToken), login));
      const threads = listed.status === 'fulfilled' ? listed.value.threads : [];
      setCopilot(previous => listed.status === 'rejected' && previous?.session === session && previous.login === login
        ? { session, login, threads: previous.threads?.filter(t => visibility('copilot:' + t.id, t.project))
          .map(t => ({ ...t, state: undefined, startedAt: undefined, saveFailed: undefined })) }
        : { session, login, threads: threads.filter(t => visibility('copilot:' + t.id, t.project)) });
      if (listed.status === 'rejected' || threads.some(t => t.state === 'running')) {
        poll = window.setTimeout(() => { void load(false).catch(failed); }, listed.status === 'rejected' ? 20_000 : 6000);
      }
    };
    void load(true).catch(failed);
    return () => { active = false; window.clearTimeout(poll); document.removeEventListener('visibilitychange', refresh); };
  }, [session, scope, copilotAvailable]);

  return {
    mail: mail?.scope === scope ? mail : undefined,
    copilotLogin: copilot?.session === session ? copilot.login : undefined,
    copilotUsage: usage?.session === session ? usage : undefined,
    refreshCopilot: () => setRevision(value => value + 1),
    copilotThreads: copilot?.session === session ? copilot.threads : undefined,
  };
}

// Keep the existing launch view only on a cold start. Never return to it for a refresh,
// an account check, a tab change or a reconnect after the workbench has been shown.
export function useWorkbenchStartup(scope: string, pending: boolean, waitingWithCache: boolean) {
  const [shown, setShown] = useState('');
  const waiting = !!scope && shown !== scope && pending;
  useEffect(() => {
    if (!waiting) {
      setShown(scope);
      return;
    }
    const timer = window.setTimeout(() => setShown(scope), 1100);
    return () => window.clearTimeout(timer);
  }, [scope, waiting]);
  // Slow connection discovery should not make an already cached workbench
  // wait for the full first-sync budget. The original deadline remains active.
  useEffect(() => {
    if (!waiting || !waitingWithCache) return;
    const timer = window.setTimeout(() => setShown(scope), 320);
    return () => window.clearTimeout(timer);
  }, [scope, waiting, waitingWithCache]);
  return waiting;
}

// Begin local reads alongside the connection, before the workbench first mounts.
// A later refresh must never replace newer tasks with an earlier response.
export function useLocalWorkbench(enabled: boolean) {
  const [todos, setTodos] = useState<PersonalTodo[]>();
  const [training, setTraining] = useState<Awaited<ReturnType<typeof loadTraining>> | null>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!enabled) {
      setTodos(undefined);
      setTraining(undefined);
      return;
    }
    let active = true;
    let request = 0;
    function refreshTodos() {
      if (document.hidden) return;
      const id = ++request;
      void loadPersonalTodos().then(rows => {
        if (active && id === request) setTodos(rows);
      }).catch(() => {
        if (active && id === request) setTodos(previous => previous ?? []);
      });
    }
    refreshTodos();
    void loadTraining().then(data => {
      if (active) setTraining(data);
    }).catch(() => {
      if (active) setTraining(previous => previous ?? null);
    });
    document.addEventListener('visibilitychange', refreshTodos);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', refreshTodos);
    };
  }, [enabled, revision]);
  return { todos, training, reload: () => setRevision(value => value + 1) };
}
