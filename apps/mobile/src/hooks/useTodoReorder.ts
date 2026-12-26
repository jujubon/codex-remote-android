import { personalMotionAllowed } from '../lib/personalMotion';
import { useLayoutEffect, useRef } from 'react';

// Measure row displacement inside the scroll container (not the viewport), so
// scrolling between edits never makes the next completion jump.
export function useTodoReorder(filter: string, rows: unknown, mail: unknown, day: string, finishing?: number) {
  const list = useRef<HTMLDivElement>(null);
  const before = useRef<{ filter: string; positions: Map<string, number> } | undefined>(undefined);
  const active = useRef(new Set<Animation>());
  useLayoutEffect(() => {
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const animations = active.current;
    const stop = () => {
      for (const animation of animations) animation.cancel();
      animations.clear();
      before.current = undefined;
    };
    media?.addEventListener?.('change', stop);
    const observer = new MutationObserver(stop);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] });
    return () => { observer.disconnect(); media?.removeEventListener?.('change', stop); stop(); };
  }, []);
  useLayoutEffect(() => {
    const root = list.current;
    if (!root || !personalMotionAllowed()) return;
    const nodes = Array.from(root.querySelectorAll<HTMLElement>('[data-todo-row]'));
    const offset = root.scrollTop - root.getBoundingClientRect().top;
    for (const animation of active.current) animation.cancel();
    active.current.clear();
    const positions = new Map(nodes.map(node => [node.dataset.todoRow!, node.getBoundingClientRect().top + offset]));
    const previous = before.current;
    before.current = { filter, positions };
    if (previous?.filter !== filter || document.hidden) return;
    for (const node of nodes) {
      const key = node.dataset.todoRow!;
      const start = previous.positions.get(key);
      if (start == null || !node.animate || node.dataset.finishing) continue;
      const diff = start - positions.get(key)!;
      if (Math.abs(diff) < 1 || Math.abs(diff) > root.clientHeight) continue;
      const animation = node.animate([{ transform: 'translateY(' + diff + 'px)' }, { transform: 'translateY(0)' }],
        { duration: 210, easing: 'cubic-bezier(.2,.8,.2,1)' });
      const animations = active.current;
      animations.add(animation);
      animation.onfinish = animation.oncancel = () => { animations.delete(animation); };
    }
  }, [filter, rows, mail, day, finishing]);
  return list;
}
