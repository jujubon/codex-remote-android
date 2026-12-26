import { useEffect, useState } from 'react';
import type { MailTodo } from '@codex-mobile/protocol';
import type { CopilotOverview } from '../components/CopilotScreen';
import type { RemoteConfig } from '../lib/configStore';
import { deviceRequest } from '../lib/deviceTools';
import { readThreadVisibility } from '../lib/hiddenProjects';
import { cacheScope } from '../lib/remoteCache';

type MailSummary = { configured: boolean; recent: number; pending: number };
type CopilotThreads = NonNullable<CopilotOverview['threads']>;

export function useWorkbenchActivity(config: RemoteConfig | null | undefined, scope: string, mailRevision: number, copilotAvailable: boolean) {
  const [mail, setMail] = useState<{ scope: string; summary?: MailSummary; tasks?: MailTodo[] }>();
  const [copilot, setCopilot] = useState<{ scope: string; threads: CopilotThreads }>();
  const [usage, setUsage] = useState<{ scope: string; login?: string; checkedAt?: number; quotas?: CopilotOverview['quotas']; status: string }>();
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

  useEffect(() => {
    if (!config || !copilotAvailable) return;
    let active = true;
    let poll = 0;
    const refreshOnReturn = () => { if (!document.hidden) setRevision(value => value + 1); };
    document.addEventListener('visibilitychange', refreshOnReturn);
    const unavailable = '额度暂不可用，可点击刷新重试。';
    setUsage(old => ({ ...(old?.scope === scope ? old : {}), scope, status: '正在读取额度…' }));
    void deviceRequest<CopilotOverview['account']>(config, 'copilot/status').then(account => {
      if (!active) return;
      if (account.state !== 'connected') {
        setCopilot({ scope, threads: [] });
        setUsage({ scope, status: account.state === 'unconfigured' ? '请先在电脑配置 Copilot。' : '请在助手页连接 GitHub Copilot。' });
        return;
      }
      const login = account.login;
      setUsage(old => old?.scope === scope && old.login === login ? old : { scope, login, status: '正在读取额度…' });
      void deviceRequest<{ quotas: NonNullable<CopilotOverview['quotas']> }>(config, 'copilot/usage').then(({ quotas }) => {
        if (active) setUsage({ scope, login, checkedAt: Date.now(), quotas, status: quotas.length ? '' : 'GitHub 暂未提供额度数据。' });
      }).catch(() => { if (active) setUsage(old => ({ ...(old?.login === login && old?.scope === scope ? old : {}), scope, login, status: unavailable })); });
      const refreshThreads = () => {
          if (!active) return;
          if (document.hidden) { poll = window.setTimeout(refreshThreads, 10_000); return; }
          void deviceRequest<{ threads: CopilotThreads }>(config, 'copilot/threads').then(({ threads }) => {
          if (!active) return;
          const visibility = readThreadVisibility(`copilot:${cacheScope(config.serverUrl, config.pairingToken)}:${login ?? ''}`);
          setCopilot({ scope, threads: threads.filter(thread => visibility('copilot:' + thread.id, thread.project)) });
          if (threads.some(t => t.state === 'running')) poll = window.setTimeout(refreshThreads, 6000);
        }).catch(() => { if (active) poll = window.setTimeout(refreshThreads, 20_000); });
      };
      refreshThreads();
    }).catch(() => {
      if (!active) return;
      setCopilot({ scope, threads: [] });
      setUsage({ scope, status: unavailable });
    });
    return () => { active = false; window.clearTimeout(poll); document.removeEventListener('visibilitychange', refreshOnReturn); };
  }, [config, scope, copilotAvailable, revision]);

  return {
    mail: mail?.scope === scope ? mail : undefined,
    copilotUsage: config && copilotAvailable && usage?.scope === scope ? usage : undefined,
    refreshCopilot: () => setRevision(value => value + 1),
    copilotThreads: copilotAvailable && copilot?.scope === scope ? copilot.threads : undefined,
  };
}
