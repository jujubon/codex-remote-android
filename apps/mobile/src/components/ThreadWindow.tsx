import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { RemoteThread } from '../types/protocol';

export function threadWindow(offsets: number[], top: number, height: number, margin = 550) {
  function find(y: number) {
    let low = 0, high = offsets.length - 1;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (offsets[mid + 1]! <= y) low = mid + 1;
      else high = mid;
    }
    return low;
  }
  return { start: find(top - margin), end: Math.min(offsets.length - 1, find(top + height + margin) + 1) };
}

interface Props {
  rows: RemoteThread[];
  scroll: RefObject<HTMLElement | null>;
  estimate: number;
  heights: Map<string, number>;
  children: (t: RemoteThread) => ReactNode;
}

// A child's first layout effect can run before the parent scroll ref
// is attached. Bind immediately so a preloaded long list can scroll.
export function threadScrollHost(scroll: Props['scroll'], list: HTMLElement | null) {
  return scroll.current ?? list?.closest<HTMLElement>('.thread-list');
}

// Row heights include multi-line badges and expanded child agents. Keep
// measured sizes in the page's return position, never in persistent storage.
export function ThreadWindow(props: Props) {
  if (props.rows.length <= 55 || typeof ResizeObserver === 'undefined') return props.rows.map(props.children);
  return <MeasuredRows {...props} />;
}

function MeasuredRows({ rows, scroll, heights, children, estimate }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState({ start: 0, end: 22, before: 0, after: Math.max(0, rows.length - 22) * estimate });
  const { start, end, before, after } = range;
  useLayoutEffect(() => {
    const list = container.current;
    const host = threadScrollHost(scroll, list);
    if (!host || !list) return;
    let frame = 0;
    let offsets: number[] = [];
    let width = -1;
    let font = '';
    const measure = () => {
      frame = 0;
      const nextFont = getComputedStyle(document.documentElement).fontSize;
      const changed = width !== list.clientWidth || nextFont !== font;
      width = list.clientWidth;
      font = nextFont;
      const prefix = estimate + ':' + width + ':' + font + ':';
      if (!width || !host.clientHeight) return;
      let dirty = changed;
      for (const node of Array.from(list.querySelectorAll<HTMLElement>(':scope > [data-row]'))) {
        const key = prefix + node.dataset.row;
        const size = node.getBoundingClientRect().height;
        if (size && size !== heights.get(key)) { heights.set(key, size); dirty = true; }
      }
      if (dirty || !offsets.length) {
        offsets = [0];
        for (const row of rows) offsets.push(offsets[offsets.length - 1]! + (heights.get(prefix + row.id) ?? estimate));
      }
      const top = host.getBoundingClientRect().top - list.getBoundingClientRect().top;
      const next = threadWindow(offsets, top, host.clientHeight);
      const before = offsets[next.start]!, after = offsets[rows.length]! - offsets[next.end]!;
      setRange(old => old.start === next.start && old.end === next.end && old.before === before && old.after === after
        ? old : { ...next, before, after });
    };
    const queue = () => { if (!frame) frame = requestAnimationFrame(measure); };
    measure();
    const resize = new ResizeObserver(queue);
    resize.observe(host);
    resize.observe(list);
    host.addEventListener('scroll', queue, { passive: true });
    // Let the parent restore its scroll offset after mounting.
    queue();
    return () => {
      resize.disconnect();
      host.removeEventListener('scroll', queue);
      cancelAnimationFrame(frame);
    };
  }, [rows, heights, estimate, start, end, scroll]);
  return <div ref={container} role="list" className="thread-window">
    <div style={{ height: before }} aria-hidden="true" />
    {rows.slice(start, end).map((row, i) =>
      <div key={row.id} data-row={row.id} style={{ display: 'flow-root' }} role="listitem" aria-posinset={i + start + 1}
        aria-setsize={rows.length}>{children(row)}</div>)}
    <div style={{ height: after }} aria-hidden="true" />
  </div>;
}
