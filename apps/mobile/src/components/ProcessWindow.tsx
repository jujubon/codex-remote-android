import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { RemoteMessage } from '../types/protocol';

export const PROCESS_PAGE_SIZE = 40;

// Message IDs, not offsets, preserve a reader's page if older history arrives.
// An explicit jump can temporarily reveal a different page without losing it.
export function processPage(items: RemoteMessage[], first?: string, focusedId?: string, until?: string) {
  if (items.length <= PROCESS_PAGE_SIZE) return { start: 0, end: items.length };
  const target = focusedId ? items.findIndex(m => m.id === focusedId) : -1;
  const saved = first ? items.findIndex(m => m.id === first) : -1;
  const stop = until ? items.findIndex(m => m.id === until) : -1;
  let start = saved >= 0 ? saved : Math.max(0, items.length - PROCESS_PAGE_SIZE);
  let end = Math.min(stop > start ? stop : items.length, start + PROCESS_PAGE_SIZE);
  if (target >= 0 && (target < start || target >= end)) {
    start = Math.max(0, Math.min(target - 4, items.length - PROCESS_PAGE_SIZE));
    end = Math.min(items.length, start + PROCESS_PAGE_SIZE);
  }
  return { start, end };
}

export function ProcessWindow({ items, focusedId, children }: {
  items: RemoteMessage[];
  focusedId?: string;
  children: (message: RemoteMessage) => ReactNode;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [first, setFirst] = useState(() => items[Math.max(0, items.length - PROCESS_PAGE_SIZE)]?.id);
  const [until, setUntil] = useState<string>();
  const [moved, setMoved] = useState<string>();
  const navigate = useRef(false);
  const { start, end } = processPage(items, first, moved === focusedId ? undefined : focusedId, until);
  const more = items.length - end;

  useLayoutEffect(() => { setMoved(undefined); }, [focusedId]);
  useLayoutEffect(() => {
    if (navigate.current && host.current) {
      host.current.scrollTop = 0;
      navigate.current = false;
    }
  });
  function show(offset: number, before?: string) {
    navigate.current = true;
    setUntil(before);
    setMoved(focusedId);
    setFirst(items[Math.max(0, offset)]?.id);
  }
  return <div ref={host} className="tool-call-group-items process-scroll" tabIndex={0} role="region" aria-label="本轮执行过程">
    {items.length > PROCESS_PAGE_SIZE && <div className="process-page">
      {start > 0 && <button type="button" onClick={() => show(start - PROCESS_PAGE_SIZE, items[start]?.id)}>更早记录</button>}
      <span aria-live="polite">{start + 1}–{end} / {items.length}</span>
      {more > PROCESS_PAGE_SIZE && <button type="button" onClick={() => show(items.length - PROCESS_PAGE_SIZE)}>最新记录</button>}
    </div>}
    {items.slice(start, end).map(children)}
    {more > 0 && <div className="process-page">
      <button type="button" onClick={() => show(end)}>后续 {Math.min(PROCESS_PAGE_SIZE, more)} 项</button>
      {more > PROCESS_PAGE_SIZE && <button type="button" onClick={() => show(items.length - PROCESS_PAGE_SIZE)}>最新记录</button>}
    </div>}
  </div>;
}
