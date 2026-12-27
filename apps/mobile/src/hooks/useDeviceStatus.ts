import { useCallback, useEffect, useRef, useState } from 'react';
import type { RemoteConfig } from '../lib/configStore';
import { deviceRequest, type CodexDesktopState, type DeviceStatus } from '../lib/deviceTools';

export function useDeviceStatus(config: RemoteConfig, connected: boolean, watchReader = false) {
  const [status, setStatus] = useState<DeviceStatus>();
  const [checkedAt, setCheckedAt] = useState(0);
  const [live, setLive] = useState(false);
  const [failed, setFailed] = useState(false);
  const [refreshId, setRefreshId] = useState(0);
  const retry = useCallback(() => { setFailed(false); setRefreshId(id => id + 1); }, []);
  const revision = useRef(0);
  const updateStatus = useCallback((next: DeviceStatus) => {
    revision.current++;
    setFailed(false);
    setLive(!document.hidden);
    setCheckedAt(Date.now());
    setStatus(previous => ({ ...next, reader: next.reader ?? previous?.reader }));
  }, []);
  const updateCodexDesktop = useCallback((codexDesktop: CodexDesktopState) => {
    revision.current++;
    setStatus(previous => previous ? { ...previous, codexDesktop } : previous);
  }, []);
  // A shutdown receipt only acknowledges the request. Windows can still refuse it.
  const poll = watchReader || Boolean(status?.awakeUntil || status?.shutdownPending);

  useEffect(() => { setStatus(undefined); setCheckedAt(0); setLive(false); setFailed(false); }, [config]);
  useEffect(() => {
    if (!connected) { setLive(false); return; }
    const resumed = () => { if (document.visibilityState === 'visible') retry(); else setLive(false); };
    document.addEventListener('visibilitychange', resumed);
    return () => document.removeEventListener('visibilitychange', resumed);
  }, [connected, retry]);
  useEffect(() => {
    if (!connected) return;
    let active = true;
    let receivedStatus = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      if (!document.hidden) {
        const before = revision.current;
        const next = await deviceRequest<DeviceStatus>(config, 'status').catch(() => undefined);
        if (active && !document.hidden && before === revision.current) {
          setFailed(!next);
          if (next) { receivedStatus = true; setStatus(next); setCheckedAt(Date.now()); setLive(true); }
          else setLive(false);
        }
      }
      if (active) timer = setTimeout(() => void refresh(), poll || !receivedStatus ? 5000 : 60_000);
    }
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [config, connected, poll, refreshId]);

  return { status, updateStatus, updateCodexDesktop, failed, retry, checkedAt, live: live && connected && !failed };
}
