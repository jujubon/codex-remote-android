export function personalMotionAllowed() {
  return typeof document !== 'undefined' && document.documentElement.dataset.motion !== 'off'
    && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}
