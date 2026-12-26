import { useEffect, useRef, type MouseEvent, type PointerEvent } from 'react';

// The existing swipe handler owns horizontal drags at 9px. Never take capture
// here: normal taps, list scrolling and swipe-to-archive must keep working.
export function useThreadPress(onOpen: (id: string) => void) {
  const pending = useRef<{ id: number; x: number; y: number; timer: number; button: HTMLElement } | undefined>(undefined);
  const held = useRef<string | undefined>(undefined);
  function cancel() {
    window.clearTimeout(pending.current?.timer);
    if (pending.current) delete pending.current.button.dataset.menuPress;
    pending.current = undefined;
  }
  useEffect(() => cancel, []);
  function open(id: string) {
    cancel();
    held.current = id;
    onOpen(id);
  }
  return {
    onPointerDownCapture(event: PointerEvent<HTMLElement>) {
      cancel();
      held.current = undefined;
      const el = (event.target as Element).closest<HTMLElement>('[data-thread-menu]');
      const thread = el?.dataset.threadMenu;
      if (!el || !thread || !event.isPrimary || event.button !== 0 || el.closest('[data-swipe-open]')) return;
      el.dataset.menuPress = 'true';
      pending.current = { x: event.clientX, y: event.clientY, id: event.pointerId, button: el,
        timer: window.setTimeout(() => { if (el?.isConnected) open(thread); }, 500) };
    },
    onPointerMoveCapture(event: PointerEvent<HTMLElement>) {
      const press = pending.current;
      if (press && (press.id !== event.pointerId || Math.hypot(event.clientX - press.x, event.clientY - press.y) >= 9)) cancel();
    },
    onPointerUpCapture: cancel,
    onPointerCancelCapture: cancel,
    onContextMenuCapture(event: MouseEvent<HTMLElement>) {
      const id = (event.target as Element).closest<HTMLElement>('[data-thread-menu]')?.dataset.threadMenu;
      if (!id) return;
      event.preventDefault();
      event.stopPropagation();
      if (held.current !== id) open(id);
    },
    onClickCapture(event: MouseEvent<HTMLElement>) {
      if (held.current && event.detail && (event.target as Element).closest<HTMLElement>('[data-thread-menu]')?.dataset.threadMenu === held.current) {
        held.current = undefined;
        event.preventDefault();
        event.stopPropagation();
      }
    },
  };
}
