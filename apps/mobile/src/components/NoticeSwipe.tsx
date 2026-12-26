import { useRef, type PointerEvent, type ReactNode } from 'react';
import { CheckIcon } from './Icons';

export function NoticeSwipe({ enabled, children, onRead }: { enabled: boolean; children: ReactNode; onRead: () => void }) {
  const gesture = useRef<{ id: number; x: number; y: number; moving: boolean } | null>(null);
  const blockTap = useRef(false);
  function finish(e: PointerEvent<HTMLDivElement>, commit: boolean) {
    const g = gesture.current;
    if (!g || e.pointerId !== g.id) return;
    gesture.current = null;
    delete e.currentTarget.dataset.dragging;
    e.currentTarget.style.removeProperty('--drag');
    if (commit && enabled && g.moving && g.x - e.clientX >= 72) onRead();
  }
  return <div className="notice-swipe" data-enabled={enabled || undefined}
    onClickCapture={e => {
      if (blockTap.current && e.detail) { e.stopPropagation(); e.preventDefault(); }
      blockTap.current = false;
    }}
    onPointerDown={e => {
      if (!e.isPrimary || e.button !== 0) return;
      blockTap.current = false;
      if (enabled) gesture.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moving: false };
    }}
    onPointerMove={e => {
      const g = gesture.current;
      if (!g || g.id !== e.pointerId) return;
      const dx = g.x - e.clientX, dy = Math.abs(e.clientY - g.y);
      if (!g.moving) {
        if (Math.max(Math.abs(dx), dy) < 9) return;
        if (dx < dy * 1.4) { gesture.current = null; return; }
        g.moving = blockTap.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
      }
      e.currentTarget.dataset.dragging = dx >= 72 ? 'commit' : 'true';
      e.currentTarget.style.setProperty('--drag', -Math.min(108, Math.max(0, dx)) + 'px');
    }}
    onPointerUp={e => finish(e, true)} onPointerCancel={e => finish(e, false)}
    onLostPointerCapture={e => finish(e, false)}>
    {enabled && <span aria-hidden="true"><CheckIcon />已读</span>}
    {children}
  </div>;
}
