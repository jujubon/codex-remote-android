import { useLayoutEffect, useRef, useState } from 'react';
import { runTransfers, type Transfer } from '../lib/fileCenter';

export function useFileBatch<T>(send: (file: T, id: string) => Promise<string>, completed?: () => void, route = '', scope = '') {
  const [rows, setRows] = useState<Transfer<T>[]>([]);
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [routeChanged, setRouteChanged] = useState(false);
  const current = useRef<{ stop: boolean } | null>(null);
  useLayoutEffect(() => {
    if (!rows.length) setRouteChanged(false);
  }, [rows.length]);
  useLayoutEffect(() => {
    setRows([]);
    setBusy(false);
    setStopping(false);
    return () => { current.current = null; };
  }, [scope]);
  useLayoutEffect(() => {
    if (!current.current) return;
    // Let an in-flight transfer settle, but never send another file through the old route.
    current.current.stop = true;
    setStopping(true);
    setRouteChanged(true);
  }, [route]);

  async function start(batch = rows, onlyId?: string) {
    if (current.current || !batch.length) return;
    const targets = onlyId ? batch.filter(item => item.requestId === onlyId && item.state === 'failed') : batch;
    if (!targets.length) return;
    const job = { stop: false };
    if (!onlyId) setRouteChanged(false);
    current.current = job;
    setBusy(true);
    setStopping(false);
    const updated = await runTransfers(targets, send, state => {
      if (current.current === job) setRows(onlyId ? batch.map(row => row.requestId === onlyId ? state[0]! : row) : state);
    }, () => current.current !== job || job.stop);
    if (current.current !== job) return;
    current.current = null;
    setBusy(false);
    setStopping(false);
    if (updated.some((row, i) => row.state === 'saved' && targets[i].state !== 'saved')) completed?.();
  }
  function stop() {
    if (current.current) {
      current.current.stop = true;
      setStopping(true);
    }
  }
  return { rows, setRows, start, stop, busy, stopping, routeChanged };
}
