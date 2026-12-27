import { useMemo, useState, useSyncExternalStore } from 'react';

export type MarkKind = 'star' | 'later' | 'pin';
type Mark = { id: string; kind: MarkKind; at: number; until?: number };
const prefix = 'rovedock.thread-marks.v1.';
const changed = 'rove-thread-marks';
function subscribe(fn: () => void) {
  window.addEventListener(changed, fn);
  window.addEventListener('storage', fn);
  return () => { window.removeEventListener(changed, fn); window.removeEventListener('storage', fn); };
}
export function parseMarks(text: string | null): Mark[] {
  try {
    const rows: Mark[] = JSON.parse(text || '[]');
    return rows.filter(r => r && typeof r.id === 'string' && r.id && Number.isFinite(r.at) &&
      (r.kind === 'star' || r.kind === 'later' || r.kind === 'pin')).map(({ id, kind, at, until }) =>
        ({ id, kind, at, until: kind === 'later' && Number.isFinite(until) ? until : undefined }));
  } catch { return []; }
}
export function changeMark(scope: string, id: string, kind: MarkKind, until?: number, storage: Storage = localStorage) {
  if (!scope || !id) throw Error('无法识别当前账号或对话。');
  const key = prefix + scope;
  const rows = parseMarks(storage.getItem(key));
  const next = rows.filter(r => r.id !== id || r.kind !== kind);
  if (next.length === rows.length || until !== undefined) next.unshift({ id, kind, at: Date.now(), until });
  if (next.length) storage.setItem(key, JSON.stringify(next));
  else storage.removeItem(key);
}
export function clearThreadMarks(scope?: string, storage: Storage = localStorage) {
  if (scope === '') return;
  for (let i = storage.length - 1; i >= 0; i--) {
    const key = storage.key(i);
    if (key?.startsWith(prefix) && (!scope || key === prefix + scope || key.startsWith(prefix + scope + ':copilot:')))
      storage.removeItem(key);
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(changed));
}
export function useThreadMarks(scope?: string) {
  const [error, setError] = useState('');
  const text = useSyncExternalStore(subscribe, () => {
    try { return scope ? localStorage.getItem(prefix + scope) : null; } catch { return null; }
  }, () => null);
  const rows = useMemo(() => parseMarks(text), [text]);
  function toggle(id: string, kind: MarkKind, until?: number) {
    try {
      changeMark(scope || '', id, kind, until);
      setError('');
      window.dispatchEvent(new Event(changed));
    } catch { setError('未能保存标记，请检查账号和本机空间。'); }
  }
  return { has: (id: string, kind: MarkKind) => rows.some(r => r.id === id && r.kind === kind),
    toggle, error, rows };
}
