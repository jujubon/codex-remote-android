import { useCallback, useEffect, useRef, useState } from 'react';
import type { ExperimentInventory, ExperimentReceipt, ExperimentSource } from '@codex-mobile/protocol';
import type { RemoteConfig } from '../lib/configStore';
import { deviceRequest } from '../lib/deviceTools';
import { confirmedExperiment, type Selection, type Submitted } from '../lib/experimentControl';

// Timers start after the previous request settles. Closed / inactive scheduler
// records are only looked up on demand, including after a failed scheduler read.
export function experimentDelay(source: ExperimentSource, data?: ExperimentInventory, failed = false) {
  if (source === 'fleet') {
    return !failed && data?.available && data.rows.some(row =>
      row.active && ['running', 'active', 'review', 'handoff', 'successor', 'resource_wait'].includes(row.state)) ? 60 : 0;
  }
  if (failed || !data?.available) return 60;
  const live = data.rows.some(row => (row.kind === 'detected' && row.state === 'observed') ||
    (row.kind === 'cooperative' && row.state === 'running'));
  return source === 'local' ? (live ? 5 : 15) : (live ? 10 : 30);
}

export type ExperimentFeed = ReturnType<typeof useExperimentSource>;

export function useExperimentSource(config: RemoteConfig, source: ExperimentSource, frozen = false) {
  const [data, setData] = useState<ExperimentInventory>();
  const [loading, setLoading] = useState(true);
  const [slow, setSlow] = useState(false);
  const [warning, setWarning] = useState('');
  const [sent, setSent] = useState<Submitted>();
  const generation = useRef(0);
  const busy = useRef(false);
  const delay = experimentDelay(source, data, !!warning);
  const refresh = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    const ticket = ++generation.current;
    setLoading(true);
    try {
      const reply = await deviceRequest<ExperimentInventory>(config, 'experiments', { source, op: 'list' });
      if (ticket !== generation.current) return;
      if (!reply.ok || reply.source !== source || !Array.isArray(reply.rows) || reply.rows.some(row => row.source !== source)) {
        throw new Error();
      }
      if (reply.available) {
        setData(reply);
        setWarning('');
      } else {
        setWarning(reply.message || '暂时无法核对，请稍后刷新。');
      }
    } catch {
      if (ticket === generation.current) setWarning('未能核实状态，请检查电脑连接后刷新。');
    } finally {
      if (ticket === generation.current) {
        busy.current = false;
        setLoading(false);
      }
    }
  }, [config, source]);

  useEffect(() => {
    const timer = window.setTimeout(() => { if (!document.hidden) void refresh(); }, 0);
    return () => {
      ++generation.current;
      busy.current = false;
      clearTimeout(timer);
    };
  }, [refresh]);

  useEffect(() => {
    if (!loading) { setSlow(false); return; }
    const timer = window.setTimeout(() => setSlow(true), 3000);
    return () => clearTimeout(timer);
  }, [loading]);

  useEffect(() => {
    if (frozen || (!delay && !loading)) return;
    const check = () => { if (!document.hidden) void refresh(); };
    document.addEventListener('visibilitychange', check);
    const timer = !loading && !document.hidden && delay ? window.setTimeout(check, delay * 1000) : undefined;
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [refresh, loading, frozen, delay, data]);

  async function submit(pick: Selection, typed: string) {
    if (loading || busy.current || !data || warning) throw new Error('请先刷新核对实验状态。');
    const req = confirmedExperiment(data, source, pick, typed);
    if (!req || req.op === 'list') throw new Error('目标已变化，请重新选择。');
    busy.current = true;
    const ticket = ++generation.current;
    setSent(undefined);
    setLoading(true);
    try {
      const reply = await deviceRequest<ExperimentReceipt>(config, 'experiments', req);
      if (ticket !== generation.current) return;
      if (!reply.ok || !reply.receipt) {
        setWarning(reply.message || '没有收到操作回执，请刷新后核对。');
        return;
      }
      setSent({ id: req.id, op: req.op, receipt: reply.receipt, message: reply.message });
      busy.current = false;
      void refresh();
    } catch {
      if (ticket === generation.current) setWarning('未收到提交回执。请刷新原实验核实，不会自动重试。');
    } finally {
      if (ticket === generation.current) {
        busy.current = false;
        setLoading(false);
      }
    }
  }

  return { data, source, loading, slow: loading && slow, warning, sent, delay, refresh, submit };
}
