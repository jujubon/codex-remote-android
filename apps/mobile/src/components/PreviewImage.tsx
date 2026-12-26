import { useEffect, useRef } from 'react';
import './preview-image.css';

type View = { x: number; y: number; scale: number };
type Gesture = { x: number; y: number; span: number };
type Bounds = { width: number; height: number; imageWidth: number; imageHeight: number };
const original: View = { x: 0, y: 0, scale: 1 };

export function movePreviewImage(view: View, from: Gesture, to: Gesture, bounds: Bounds): View {
  const scale = Math.min(5, Math.max(1, view.scale * (from.span ? to.span / from.span : 1)));
  if (scale === 1) return original;
  const ratio = scale / view.scale;
  function axis(value: number, before: number, after: number, image: number, viewport: number) {
    const edge = Math.max(0, (image * scale - viewport) / 2);
    return Math.min(edge, Math.max(-edge, after - (before - value) * ratio));
  }
  return {
    x: axis(view.x, from.x, to.x, bounds.imageWidth, bounds.width),
    y: axis(view.y, from.y, to.y, bounds.imageHeight, bounds.height),
    scale,
  };
}

export function PreviewImage({ src, alt, onError }: { src: string; alt: string; onError: () => void }) {
  const android = typeof document !== 'undefined' && document.documentElement.hasAttribute('data-android-app');
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = frame.current;
    const image = box?.querySelector('img');
    if (!box || !image) return;
    let view = original;
    let anchor: Gesture | undefined;
    let bounds: Bounds;
    let cx = 0, cy = 0;
    const paint = (next: View) => {
      view = next;
      box.toggleAttribute('data-zoomed', view.scale > 1);
      image.style.transform = view.scale === 1 ? '' :
        'translate3d(' + view.x + 'px,' + view.y + 'px,0) scale(' + view.scale + ')';
    };
    const gesture = (touches: TouchList): Gesture | undefined => {
      const a = touches[0], b = touches[1];
      if (!a || touches.length > 2) return;
      if (!b) return { x: a.clientX - cx, y: a.clientY - cy, span: 0 };
      return { x: (a.clientX + b.clientX) / 2 - cx, y: (a.clientY + b.clientY) / 2 - cy,
        span: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) };
    };
    // Re-anchor when a finger joins or lifts. All geometry reads stay outside touchmove.
    const rebase = (event: TouchEvent) => {
      const rect = box.getBoundingClientRect();
      cx = rect.left + rect.width / 2;
      cy = rect.top + rect.height / 2;
      bounds = { width: rect.width, height: rect.height, imageWidth: image.offsetWidth, imageHeight: image.offsetHeight };
      anchor = gesture(event.targetTouches);
      if (event.type === 'touchstart' && event.targetTouches.length > 1 && event.cancelable) event.preventDefault();
    };
    const move = (event: TouchEvent) => {
      if (event.targetTouches.length === 1 && view.scale === 1) return;
      if (event.cancelable) event.preventDefault();
      const next = gesture(event.targetTouches);
      if (anchor && next) paint(movePreviewImage(view, anchor, next, bounds));
      anchor = next;
    };
    const reset = () => { anchor = undefined; paint(original); };
    reset();
    box.addEventListener('touchstart', rebase, { passive: false });
    box.addEventListener('touchmove', move, { passive: false });
    box.addEventListener('touchend', rebase);
    box.addEventListener('touchcancel', reset);
    window.addEventListener('resize', reset);
    return () => {
      box.removeEventListener('touchstart', rebase);
      box.removeEventListener('touchmove', move);
      box.removeEventListener('touchend', rebase);
      box.removeEventListener('touchcancel', reset);
      window.removeEventListener('resize', reset);
    };
  }, [android, src]);
  const image = <img src={src} alt={alt} onError={onError} />;
  return android ? <div className="local-image-viewport" ref={frame}>{image}</div> : image;
}
