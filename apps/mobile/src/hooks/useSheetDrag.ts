import { useEffect, useRef, type PointerEvent, type RefObject } from 'react';
import { closeDialogForHandoff } from '../lib/dialogMotion';
import { canDismissSheet } from '../lib/sheetClose';

type Drag = {
  id: number;
  x: number;
  y: number;
  lastY: number;
  time: number;
  height: number;
  start: number;
  offset: number;
  velocity: number;
  vertical: boolean;
};

const lift = 16;
const translate = (offset: number) => `translate3d(0, ${offset}px, 0)`;

export function sheetShade(offset: number, height: number) {
  return 1 - Math.min(1, Math.max(0, offset / Math.max(1, height)));
}

function reduceDragMotion() {
  return document.documentElement.dataset.motion === 'off' || matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// Older WebViews can silently ignore pseudoElement and animate the dialog
// itself. Verify support before starting an optional backdrop animation.
function shadeMotion(dialog: HTMLDialogElement, from: number, to: number, duration: number) {
  if (typeof KeyframeEffect === 'undefined' || !('pseudoElement' in KeyframeEffect.prototype)) return;
  try {
    const effect = new KeyframeEffect(dialog, [{ opacity: from }, { opacity: to }],
      { pseudoElement: '::backdrop', duration, fill: 'both' });
    if (effect.pseudoElement !== '::backdrop') return;
    const animation = new Animation(effect, document.timeline);
    animation.play();
    return animation;
  } catch {
    // The sheet and its dismissal guards work independently of the backdrop.
    return;
  }
}

export function sheetReleaseFrames(start: number, velocity: number) {
  const frequency = .035;
  const decay = .78 * frequency;
  const period = Math.sqrt(frequency ** 2 - decay ** 2);
  const launch = Math.max(-1.3, Math.min(1.3, velocity));
  return Array.from({ length: 21 }, (_, index) => {
    const t = index * 14;
    const position = index === 20 ? 0 : Math.exp(-decay * t) *
      (start * Math.cos(period * t) + (launch + decay * start) / period * Math.sin(period * t));
    return { transform: translate(Math.max(-lift, position)) };
  });
}

export function useSheetDrag(dialogRef: RefObject<HTMLDialogElement | null>, locked = false) {
  const drag = useRef<Drag | null>(null);
  const frame = useRef<number | undefined>(undefined);
  const settling = useRef<Animation | undefined>(undefined);
  const shade = useRef<Animation | undefined>(undefined);

  function stopFrame() {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = undefined;
  }

  function clearTransform(dialog: HTMLDialogElement) {
    shade.current?.cancel();
    shade.current = undefined;
    dialog.style.removeProperty('transform');
    delete dialog.dataset.sheetMoving;
  }

  useEffect(() => {
    const dialog = dialogRef.current;
    function resetGesture() {
      drag.current = null;
      stopFrame();
      settling.current?.cancel();
      settling.current = undefined;
      if (dialog) {
        clearTransform(dialog);
        delete dialog.dataset.sheetGestured;
      }
    }
    function resetAfterClose() {
      if (!dialog?.open) resetGesture();
    }
    dialog?.addEventListener('close', resetAfterClose);
    return () => {
      dialog?.removeEventListener('close', resetAfterClose);
      resetGesture();
    };
  }, [dialogRef]);

  function start(event: PointerEvent<HTMLDivElement>) {
    const dialog = dialogRef.current;
    if (!dialog?.open || locked || drag.current || !event.isPrimary || event.button !== 0) return;
    const transform = getComputedStyle(dialog).transform;
    const offset = transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m42;
    const height = dialog.offsetHeight;
    settling.current?.cancel();
    settling.current = undefined;
    shade.current?.cancel();
    shade.current = undefined;
    dialog.dataset.sheetGestured = '';
    dialog.dataset.sheetMoving = '';
    dialog.style.transform = translate(offset);
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY,
      lastY: event.clientY, time: event.timeStamp, height, start: offset, offset, velocity: 0, vertical: false };
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const gesture = drag.current;
    const dialog = dialogRef.current;
    if (!gesture || gesture.id !== event.pointerId || !dialog?.open) return;
    const dy = event.clientY - gesture.y;
    if (!gesture.vertical) {
      const dx = Math.abs(event.clientX - gesture.x);
      if (Math.max(dx, Math.abs(dy)) < 5) return;
      if (dx >= Math.abs(dy)) { finish(event, true); return; }
      gesture.vertical = true;
      if (!reduceDragMotion()) {
        shade.current = shadeMotion(dialog, 1, 0, 1000);
        shade.current?.pause();
      }
    }
    const elapsed = event.timeStamp - gesture.time;
    if (elapsed > 0) gesture.velocity = elapsed > 90 ? 0 : .35 * gesture.velocity + .65 * (event.clientY - gesture.lastY) / elapsed;
    gesture.time = event.timeStamp;
    gesture.lastY = event.clientY;
    const offset = gesture.start + dy;
    gesture.offset = offset < 0 ? offset / (1 + Math.abs(offset) / lift) : Math.min(offset, gesture.height);
    if (frame.current === undefined) frame.current = requestAnimationFrame(() => {
      frame.current = undefined;
      if (drag.current !== gesture || !dialog.open) return;
      dialog.style.transform = translate(gesture.offset);
      if (shade.current) shade.current.currentTime = 1000 * (1 - sheetShade(gesture.offset, gesture.height));
    });
  }

  function finish(event: PointerEvent<HTMLDivElement>, canceled = false) {
    const gesture = drag.current;
    const dialog = dialogRef.current;
    if (!gesture || gesture.id !== event.pointerId || !dialog) return;
    drag.current = null;
    stopFrame();
    if (!dialog.open || Math.abs(gesture.offset) < .5) { clearTransform(dialog); return; }

    const recent = event.timeStamp - gesture.time < 80;
    const velocity = recent && !canceled ? gesture.velocity : 0;
    const threshold = Math.max(48, Math.min(112, gesture.height * .32));
    const dismiss = !locked && !canceled && gesture.vertical &&
      (gesture.offset >= threshold || (gesture.offset >= 28 && velocity > .58)) && canDismissSheet(dialog);
    if (reduceDragMotion() || typeof dialog.animate !== 'function') {
      clearTransform(dialog);
      if (dismiss) dialog.close();
      return;
    }

    const frames = dismiss
      ? [{ transform: translate(gesture.offset) }, { transform: translate(gesture.height + 16) }]
      : sheetReleaseFrames(gesture.offset, velocity);
    const duration = dismiss ? Math.max(165, Math.min(245, 225 - velocity * 25)) : 280;
    if (shade.current) {
      shade.current.cancel();
      shade.current = shadeMotion(dialog, sheetShade(gesture.offset, gesture.height), dismiss ? 0 : 1, duration);
    }
    const animation = dialog.animate(frames, {
      duration,
      easing: dismiss ? 'cubic-bezier(.22,.72,.25,1)' : 'linear',
      fill: 'both',
    });
    settling.current = animation;
    void animation.finished.then(() => {
      if (settling.current !== animation) return;
      settling.current = undefined;
      if (dismiss && canDismissSheet(dialog)) closeDialogForHandoff(dialog);
      clearTransform(dialog);
      animation.cancel();
    }, () => undefined);
  }

  return { onPointerDown: start, onPointerMove: move, onPointerUp: finish,
    onPointerCancel: (event: PointerEvent<HTMLDivElement>) => finish(event, true),
    onLostPointerCapture: (event: PointerEvent<HTMLDivElement>) => finish(event, true) };
}
