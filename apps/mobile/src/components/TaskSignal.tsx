import { useLayoutEffect, useRef } from 'react';
import type { TaskKind } from '../lib/taskCenter';
import './task-signal.css';

const symbols: Record<TaskKind, string> = {
  pending: 'M7 18H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-7l-5 3zM12 8v3m0 3h.01',
  active: 'M2 12h5l3-8 4 16 3-8h5',
  issue: 'M10.3 4.5a2 2 0 0 1 3.4 0L22 19a1 1 0 0 1-1 1.5H3A1 1 0 0 1 2 19zM12 9v4m0 3h.01',
  completed: 'M4 12l5 5L20 6',
  later: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l4 2',
  star: 'M12 2.8l2.9 6 6.5.9-4.7 4.5 1.1 6.5-5.8-3-5.8 3 1.1-6.5-4.7-4.5 6.5-.9Z',
};

export function TaskGlyph({ kind }: { kind: TaskKind }) {
  return <svg className="task-glyph" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d={symbols[kind]} />
  </svg>;
}

interface Observation {
  kind: TaskKind;
  online: boolean;
  started: number;
  completion: number;
}

export function confirmedTransition(before: Observation, after: Observation) {
  return before.online && after.online && before.kind === 'active' && after.kind === 'completed'
    && Number.isFinite(after.completion) && after.completion >= before.started && after.completion > 0
    && after.completion > before.completion;
}

// The final message and the idle status can arrive in either order. An idle
// row with no evidence yet may temporarily disappear from the task list.
export function createTaskObservations() {
  const running = new Map<string, Observation>();
  return (id: string, current: Observation) => {
    const first = running.get(id);
    if (current.online && current.kind === 'active') {
      if (!first) running.set(id, current);
      return false;
    }
    running.delete(id);
    return !!first && confirmedTransition(first, current);
  };
}

// The striped bar is indeterminate. Only a new completed status with evidence
// from the current run can turn it into a check. A cached check stays static.
export function TaskSignal({ kind, online, started, completion, id, observe }: Observation & {
  id: string; observe: ReturnType<typeof createTaskObservations>;
}) {
  const signal = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const finish = observe(id, { kind, online, started, completion });
    const el = signal.current;
    if (!finish || !el || document.hidden || document.documentElement.dataset.motion === 'off'
        || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    el.dataset.finished = '';
    const clear = () => { delete el.dataset.finished; };
    const timer = window.setTimeout(clear, 300);
    return () => { window.clearTimeout(timer); clear(); };
  }, [kind, online, started, completion, id, observe]);
  return <span className="task-signal" ref={signal} aria-hidden="true" data-kind={kind}>
    {(kind === 'active' || kind === 'completed') && <i className="task-meter" />}
    <TaskGlyph kind={kind} />
  </span>;
}
