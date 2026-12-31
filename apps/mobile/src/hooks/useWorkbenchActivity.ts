import { loadPersonalTodos, type PersonalTodo } from '../lib/personalTodos';
import { loadTraining } from '../lib/trainingStore';
import { useEffect, useMemo, useState } from 'react';
import type { MailTodo } from '@codex-mobile/protocol';
import { useCopilotSnapshot, type CopilotSession } from './useCopilotSession';
import type { RemoteConfig } from '../lib/configStore';
import { deviceRequest } from '../lib/deviceTools';
import { cacheScope } from '../lib/remoteCache';
import { copilotVisibilityScope, readThreadVisibility } from '../lib/hiddenProjects';

type MailSummary = { configured: boolean; recent: number; pending: number };

export function useWorkbenchActivity(config: RemoteConfig | null | undefined, scope: string, mailRevision: number,
  session?: CopilotSession, todoSources = false) {
  const [mail, setMail] = useState<{ scope: string; summary?: MailSummary; tasks?: MailTodo[] }>();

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

  const snapshot = useCopilotSnapshot(session, config ? 'overview' : todoSources ? 'threads' : 'status');
  const { account, threads, quotas } = snapshot.overview ?? {};
  const login = account?.state === 'connected' ? account.login : undefined;
  // Keep the full list in the shared session. Hidden projects and chats
  // belong to each view's current host and account preferences.
  const visible = useMemo(() => {
    if (!session || !login || !threads) return;
    const { device } = session;
    const visibility = readThreadVisibility(copilotVisibilityScope(scope, cacheScope(device.serverUrl, device.pairingToken), login));
    return threads.filter(t => visibility('copilot:' + t.id, t.project));
  }, [scope, session, threads, login]);

  return {
    mail: mail?.scope === scope ? mail : undefined,
    copilotLogin: login,
    copilotUsage: account || snapshot.statusError ? { login, quotas, checkedAt: snapshot.checkedAt,
      status: snapshot.quotaStatus ?? '正在读取额度…' } : undefined,
    refreshCopilot: () => void session?.read('overview'),
    copilotThreads: visible ?? (account && !login || snapshot.statusError || snapshot.listError ? [] : undefined),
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
