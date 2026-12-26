import { useId, useLayoutEffect, useRef } from 'react';
import { useAppearance } from '../lib/appearance';
import { interactionFeedback } from '../lib/interactionFeedback';
import type { ConnectionPhase } from '../types/protocol';
import './connection-beacon.css';

export function beaconState(phase: ConnectionPhase) {
  return phase === 'connected' ? 'lit' : phase === 'connecting' || phase === 'reconnecting' ? 'search' : 'unlit';
}

// Feedback belongs to a live connection transition, never to opening a page
// that was already online, changing a setting, or replaying an old timestamp.
export function ConnectionBeacon({ phase }: { phase: ConnectionPhase }) {
  const id = useId();
  const state = beaconState(phase);
  const previous = useRef(state);
  const light = useRef<SVGCircleElement>(null);
  const { haptics } = useAppearance();
  useLayoutEffect(() => {
    const joined = previous.current !== 'lit' && state === 'lit';
    previous.current = state;
    const lamp = light.current;
    if (!joined || !lamp || document.hidden || document.querySelector('dialog[open]')) return;
    if (haptics) interactionFeedback('connection');
    if (document.documentElement.dataset.motion === 'off' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const pulse = lamp.animate?.([
      { opacity: 0, transform: 'scale(.93)' }, { opacity: .85, offset: .35 }, { opacity: 0, transform: 'scale(1.18)' },
    ], { duration: 280, easing: 'linear' });
    return () => pulse?.cancel();
  }, [state, haptics]);

  const lit = state === 'lit';
  return <svg viewBox="0 0 152 76" className="connection-beacon" aria-hidden="true" focusable="false" data-signal={state}>
    <defs>
      <linearGradient id={id + '-sky'} x1="0" y1="0" x2="0" y2="1">
        <stop stopColor="var(--harbor-sky)" /><stop offset="1" stopColor="var(--harbor-haze)" />
      </linearGradient>
      <linearGradient id={id + '-beam'}>
        <stop stopColor="#ffe9a5" stopOpacity="0" /><stop offset="1" stopColor="#ffdc86" stopOpacity=".94" />
      </linearGradient>
      <radialGradient id={id + '-glow'}>
        <stop stopColor="#fff8d1" /><stop offset=".46" stopColor="#ffe985" stopOpacity=".78" />
        <stop offset="1" stopColor="#ffd97c" stopOpacity="0" />
      </radialGradient>
    </defs>
    <path d="M8 53Q8 26 31 24T65 12Q100-3 125 16Q144 29 143 53Z" fill={`url(#${id}-sky)`} />
    <path d="M15 43Q35 31 56 43Q79 26 110 42L136 32L144 54H8Z" fill="var(--harbor-far)" />
    <path d="M1 51Q9 44 23 46T46 49Q64 44 85 53Q111 44 150 53L137 62Q109 71 82 68T20 65Z" fill="var(--harbor-water)" />
    <path d="M6 56H34M43 63H68M66 57H77M90 65H121M126 60H140M27 70H43M69 73H96" fill="none"
      stroke="var(--harbor-surf)" strokeWidth="2.2" />
    <path d="M77 55L92 43L111 41L128 46L138 57L114 59Z" fill="var(--harbor-rock)" />
    <path d="M109 51L119 44L125 49L129 52L119 55Z" fill="var(--harbor-far)" />
    <path className="harbor-pines" d="M81 48L87 34L93 48ZM114 44L121 27L128 45ZM125 48L131 35L137 51Z" fill="var(--harbor-rock)" />
    <g className="harbor-stars" fill="#ffedc1">
      <path d="M70 17a7 7 0 1 0 9 8q-10 1-9-8Z" /><circle cx="49" cy="29" r="1.6" /><circle cx="123" cy="22" r="1.3" />
    </g>
    {lit && <path d="M22 32L99 20V24L23 47Z" fill={`url(#${id}-beam)`} />}
    {state === 'unlit' && <path d="M37 34Q35 28 43 28Q48 18 58 26Q65 26 67 34Z" fill="var(--harbor-surf)" />}
    {state === 'search' && <path d="M87 18Q82 22 87 26M81 14Q73 22 81 30M75 10Q63 22 75 34"
      fill="none" stroke="var(--amber)" strokeWidth="2.5" />}
    <g fill="var(--harbor-roof)">
      <path d="M96 19L104 12L112 19ZM97 20H111V27H97ZM95 26H113V29H95Z" />
      <path d="M104 10V14" stroke="var(--harbor-roof)" strokeWidth="2" />
      <path d="M99 29H109L112 49H96Z" fill="#fff9e9" />
      <path d="M105 29H109L112 49H106Z" fill="#b9d1cc" />
      <path d="M98 34H110L111 39H97Z" fill="var(--harbor-stripe)" />
      <path d="M102 49V45A2 2 0 0 1 106 45V49Z" />
    </g>
    <rect x="100" y="20" width="8" height="6" rx="1" fill={lit ? '#fff5ac' : 'var(--harbor-far)'} />
    {lit && <><circle cx="104" cy="23" r="12" fill={`url(#${id}-glow)`} opacity=".65" />
      <circle ref={light} className="harbor-flash" cx="104" cy="23" r="23" fill={`url(#${id}-glow)`} opacity="0" /></>}
    <g transform={lit ? 'translate(46 36)' : 'translate(26 36)'}>
      <path d="M0 16H23L18 21H6Z" fill="var(--harbor-roof)" />
      {state === 'unlit' ? <path d="M4 14H19L15 9H6Z" fill="var(--harbor-surf)" /> : <>
        <path d="M10 0V14H0Z" fill="#fffbee" /><path d="M12 4V14H20Z" fill="var(--harbor-stripe)" />
      </>}
    </g>
  </svg>;
}
