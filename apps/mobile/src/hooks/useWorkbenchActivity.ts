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
    const refresh = async () => {
      const account = await deviceRequest<CopilotOverview['account']>(config, 'copilot/status');
      if (!active) return;
      if (account.state !== 'connected') { setCopilot({ scope, threads: [] }); return; }
      const { threads } = await deviceRequest<{ threads: CopilotThreads }>(config, 'copilot/threads');
      const visibility = readThreadVisibility(`copilot:${cacheScope(config.serverUrl, config.pairingToken)}:${account.login ?? ''}`);
      if (active) setCopilot({ scope, threads: threads.filter(thread => visibility('copilot:' + thread.id, thread.project)) });
    };
    void refresh().catch(() => { if (active) setCopilot({ scope, threads: [] }); });
    return () => { active = false; };
  }, [config, scope, copilotAvailable]);

  return {
    mail: mail?.scope === scope ? mail : undefined,
    copilotThreads: copilotAvailable && copilot?.scope === scope ? copilot.threads : undefined,
  };
}
