import { useCallback, useEffect, useRef, useState } from 'react';
import type { RemoteConfig } from '../lib/configStore';
import { deviceRequest, type CodexDesktopState, type DeviceStatus } from '../lib/deviceTools';
import { statusInterval } from '../lib/connectionPacing';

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
    let generation = 0;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      if (document.hidden) return;
      const ticket = ++generation;
      const before = revision.current;
      const next = await deviceRequest<DeviceStatus>(config, 'status').catch(() => undefined);
      if (ticket !== generation || document.hidden) return;
      if (before === revision.current) {
        failures = next ? 0 : failures + 1;
        setFailed(!next);
        if (next) { setStatus(next); setCheckedAt(Date.now()); setLive(true); }
        else setLive(false);
      }
      timer = setTimeout(() => void refresh(), statusInterval(poll, failures));
    }
    function pause() { ++generation; clearTimeout(timer); }
    function resumed() {
      pause();
      if (document.hidden) setLive(false);
      else { failures = 0; void refresh(); }
    }
    document.addEventListener('visibilitychange', resumed);
    void refresh();
    return () => { pause(); document.removeEventListener('visibilitychange', resumed); };
  }, [config, connected, poll, refreshId]);

  return { status, updateStatus, updateCodexDesktop, failed, retry, checkedAt, live: live && connected && !failed };
}
