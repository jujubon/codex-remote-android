import { useEffect, useRef, type RefObject } from 'react';

export const pullThreshold = 78;
export function verticalPull(dx: number, dy: number, scrollTop: number) {
  if (scrollTop > 0 || dy < -5 || (Math.abs(dx) > 9 && Math.abs(dx) > dy * .7)) return null;
  return Math.max(0, dy);
}

export function releasedPull(start: Touch | undefined, distance: number, end: TouchList, top: number) {
  if (!start || distance < pullThreshold) return false;
  const point = Array.from(end).find(t => t.identifier === start.identifier);
  return !!point && (verticalPull(point.clientX - start.clientX, point.clientY - start.clientY, top) ?? 0) >= pullThreshold;
}

// Observe native overscroll. Never capture a pointer, cancel a scroll or use reconnect as refresh.
export function PullToSync({ scroll, refresh }: {
  scroll: RefObject<HTMLDivElement | null>; refresh: () => Promise<void>;
}) {
  const badge = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const area = scroll.current;
    const label = badge.current;
    if (!area || !label) return;
    let origin: Touch | undefined;
    let distance = 0;
    let busy = false;
    let alive = true;
    let timer: number | undefined;
    function show(message: string) {
      if (label!.textContent !== message) label!.textContent = message;
    }
    function cancel() {
      if (origin) show('');
      origin = undefined;
      distance = 0;
    }
    function start(e: TouchEvent) {
      cancel();
      if (busy || area!.scrollTop > 0 || e.touches.length !== 1 || document.hidden ||
          (e.target instanceof Element && e.target.closest('button,a,input,textarea,select,[contenteditable]'))) return;
      window.clearTimeout(timer);
      show('');
      origin = e.touches[0];
    }
    function move(e: TouchEvent) {
      if (!origin) return;
      if (e.touches.length !== 1) return cancel();
      const current = e.touches[0];
      const dy = verticalPull(current.clientX - origin.clientX, current.clientY - origin.clientY, area!.scrollTop);
      if (dy === null) return cancel();
      distance = dy;
      if (distance < 12) return show('');
      if (document.documentElement.dataset.motion !== 'off') {
        label!.style.transform = 'translateY(' + (Math.min(1, distance / pullThreshold) - 1) * 16 + 'px)';
      }
      show(distance >= pullThreshold ? '松开刷新对话' : '下拉刷新对话');
    }
    async function end(e: TouchEvent) {
      const commit = !e.touches.length && releasedPull(origin, distance, e.changedTouches, area!.scrollTop)
        && !document.hidden && !document.querySelector('dialog[open]');
      cancel();
      if (!commit || busy) return;
      busy = true;
      area!.dispatchEvent(new Event('dock-pull'));
      show('正在同步对话…');
      try {
        await refresh();
        if (alive) show('对话已同步');
      } catch {
        if (alive) show('未收到同步确认，请稍后重试');
      } finally {
        busy = false;
        if (alive) timer = window.setTimeout(() => show(''), 1500);
      }
    }
    area.addEventListener('touchstart', start, { passive: true });
    area.addEventListener('touchmove', move, { passive: true });
    area.addEventListener('touchend', end);
    area.addEventListener('touchcancel', cancel);
    document.addEventListener('visibilitychange', cancel);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      area.removeEventListener('touchstart', start);
      area.removeEventListener('touchmove', move);
      area.removeEventListener('touchend', end);
      area.removeEventListener('touchcancel', cancel);
      document.removeEventListener('visibilitychange', cancel);
    };
  }, [scroll, refresh]);
  return <span ref={badge} className="dock-sync-hint" role="status" />;
}
