import { useCallback, useEffect, useRef, useState } from 'react';
import type { RemoteConfig } from '../lib/configStore';
import { deviceRequest, type CodexDesktopState, type DeviceStatus } from '../lib/deviceTools';

export function useDeviceStatus(config: RemoteConfig, connected: boolean, watchReader = false) {
  const [status, setStatus] = useState<DeviceStatus>();
  const [failed, setFailed] = useState(false);
  const [refreshId, setRefreshId] = useState(0);
  const retry = useCallback(() => { setFailed(false); setRefreshId(id => id + 1); }, []);
  const revision = useRef(0);
  const updateStatus = useCallback((next: DeviceStatus) => {
    revision.current++;
    setFailed(false);
    setStatus(previous => ({ ...next, reader: next.reader ?? previous?.reader }));
  }, []);
  const updateCodexDesktop = useCallback((codexDesktop: CodexDesktopState) => {
    revision.current++;
    setStatus(previous => previous ? { ...previous, codexDesktop } : previous);
  }, []);
  // A shutdown receipt only acknowledges the request. Windows can still refuse it.
  const poll = watchReader || Boolean(status?.awakeUntil || status?.shutdownPending);

  useEffect(() => { setStatus(undefined); setFailed(false); }, [config]);
  useEffect(() => {
    if (!connected) return;
    let active = true;
    let receivedStatus = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      if (!document.hidden) {
        const before = revision.current;
        const next = await deviceRequest<DeviceStatus>(config, 'status').catch(() => undefined);
        if (active && before === revision.current) {
          setFailed(!next);
          if (next) { receivedStatus = true; setStatus(next); }
        }
      }
      if (active && (poll || !receivedStatus)) timer = setTimeout(() => void refresh(), 5000);
    }
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [config, connected, poll, refreshId]);

  return { status, updateStatus, updateCodexDesktop, failed, retry };
}
