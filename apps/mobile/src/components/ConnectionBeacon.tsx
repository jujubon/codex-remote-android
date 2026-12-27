import { useId, useLayoutEffect, useRef, type Ref } from 'react';
import { useAppearance, useDisplayMode, visualsFor } from '../lib/appearance';
import type { Scene } from '../lib/scenes';
import { interactionFeedback } from '../lib/interactionFeedback';
import type { ConnectionPhase } from '../types/protocol';
import './connection-beacon.css';

export function beaconState(phase: ConnectionPhase) {
  return phase === 'connected' ? 'lit' : phase === 'connecting' || phase === 'reconnecting' ? 'search' : 'unlit';
}

// Feedback belongs to a live connection transition, never to opening a page
// that was already online, changing a setting, or replaying an old timestamp.
export function ConnectionBeacon({ phase }: { phase: ConnectionPhase }) {
  const state = beaconState(phase);
  const previous = useRef(state);
  const light = useRef<SVGCircleElement>(null);
  const settings = useAppearance();
  const mode = useDisplayMode();
  const scene = visualsFor(settings)[mode].name;
  const { haptics } = settings;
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

  return <ConnectionIllustration scene={scene} state={state} light={light} />;
}

// Keep a single signal (window, mast light or lantern) in each small painting.
const lamps = {
  forest: { x: 88, y: 41 },
  lake: { x: 84, y: 14 },
  lighthouse: { x: 104, y: 23 },
};

export function ConnectionIllustration({ scene, state, light }: {
  scene: Scene; state: ReturnType<typeof beaconState>; light?: Ref<SVGCircleElement>;
}) {
  const id = useId();
  const lit = state === 'lit';
  const motif = scene === 'forest' || scene === 'lake' ? scene : 'lighthouse';
  const { x, y } = lamps[motif];
  return <svg viewBox="0 0 152 76" className="connection-beacon" aria-hidden="true" focusable="false"
    data-signal={state} data-motif={motif}>
    <defs>
      <linearGradient id={id + '-sky'} x1="0" y1="0" x2="0" y2="1">
        <stop stopColor="var(--harbor-sky)" /><stop offset="1" stopColor="var(--harbor-haze)" />
      </linearGradient>
      {motif === 'lighthouse' && <linearGradient id={id + '-beam'}>
        <stop stopColor="#ffe9a5" stopOpacity="0" /><stop offset="1" stopColor="#ffdc86" stopOpacity=".94" />
      </linearGradient>}
      <radialGradient id={id + '-glow'}>
        <stop stopColor="#fff8d1" /><stop offset=".46" stopColor="#ffe985" stopOpacity=".78" />
        <stop offset="1" stopColor="#ffd97c" stopOpacity="0" />
      </radialGradient>
    </defs>
    <path d="M8 53Q8 26 31 24T65 12Q100-3 125 16Q144 29 143 53Z" fill={`url(#${id}-sky)`} />
    {lit && <g className="harbor-stars" fill="#ffedc1">
      <path d="M60 16a6 6 0 1 0 8 7q-9 1-8-7Z" /><circle cx="37" cy="30" r="1.4" /><circle cx="117" cy="18" r="1.2" />
    </g>}
    {lit && motif !== 'lighthouse' && <circle className="harbor-sun" cx="53" cy="27" r="8" fill="#ffbf71" />}
    <path d="M8 47L28 34L37 39L64 26L88 40L117 24L143 44V53H8Z" fill="var(--harbor-far)" />
    <path d="M8 45Q29 36 58 46T109 41Q129 36 143 47V53H8Z" fill="var(--harbor-rock)" opacity=".48" />
    <path d="M1 51Q9 44 23 46T46 49Q64 44 85 53Q111 44 150 53L137 62Q109 71 82 68T20 65Z" fill="var(--harbor-water)" />
    <path d="M6 56H34M43 63H68M66 57H77M90 65H121M126 60H140M27 70H43M69 73H96" fill="none"
      stroke="var(--harbor-surf)" strokeWidth="2.2" />
    {motif === 'forest' ? <ForestCabin lit={lit} /> : motif === 'lake' ? <LakeSail lit={lit} /> :
      <Lighthouse state={state} beam={id + '-beam'} />}
    {state === 'unlit' && <path d="M37 34Q35 28 43 28Q48 18 58 26Q65 26 67 34Z" fill="var(--harbor-surf)" />}
    {state === 'search' && <path d="M87 18Q82 22 87 26M81 14Q73 22 81 30M75 10Q63 22 75 34"
      transform={`translate(${x - 104} ${motif === 'lake' ? -4 : 0})`}
      fill="none" stroke="var(--amber)" strokeWidth="2.5" />}
    {lit && <>
      <circle cx={x} cy={y} r="12" fill={`url(#${id}-glow)`} opacity=".65" />
      <circle ref={light} className="harbor-flash" cx={x} cy={y} r="23" fill={`url(#${id}-glow)`} opacity="0" />
    </>}
  </svg>;
}

function ForestCabin({ lit }: { lit: boolean }) {
  return <>
    <path fill="var(--harbor-rock)" d="M3 51L12 47L9 47L16 37L13 38L21 24L29 39L26 38L34 47L32 47L40 51ZM27 46L37 32L47 49Z
      M60 51L68 40L65 40L74 24L83 43L118 43L115 40L121 28L118 29L126 11L134 29L131 28L138 42L134 40L145 54L121 57L80 54Z" />
    <path fill="var(--harbor-roof)" d="M76 34L88 22L101 31H112V49H76ZM110 53L120 35L131 55ZM124 54L138 30L150 53Z" />
    <path fill="var(--harbor-stripe)" d="M76 35L88 23L100 35V49H76Z" />
    <path fill="var(--harbor-roof)" d="M72 36L88 17L106 36H100L88 24L78 36ZM80 48V39H84V48ZM101 21V14H106V23Z" />
    <path fill="var(--harbor-tile)" d="M88 17L108 20L119 35L104 36Z" />
    <path fill={lit ? '#ffec9c' : 'var(--harbor-far)'} d="M85 38H91V44H85ZM93 38H97V44H93ZM103 38H107V44H103ZM109 38H112V44H109Z" />
    <path fill="var(--harbor-roof)" d="M39 55L78 47H101L56 59H39ZM42 58H45V65H42ZM53 58H56V64H53ZM72 53H75V58H72Z" />
    <path fill="var(--harbor-tile)" d="M39 55L74 47H97L55 56Z" />
    <path fill="var(--harbor-rock)" opacity=".5" d="M115 56L127 63L139 56ZM67 60L50 65L63 66L81 60Z" />
    {lit && <path d="M86 55H99M82 59H93M89 63H95" stroke="#ffe3a1" strokeWidth="2" />}
  </>;
}

function LakeSail({ lit }: { lit: boolean }) {
  return <>
    <path fill="var(--harbor-rock)" d="M1 52L11 41L8 41L20 19L29 38L26 37L35 49L41 40L54 53L24 58Z
      M110 49L127 40L135 45L140 41L151 53L129 55Z" />
    <path fill="var(--harbor-roof)" d="M4 52L13 37L22 52L25 45L30 52L37 49L49 54L25 56Z" />
    <path fill="none" stroke="var(--harbor-roof)" strokeWidth="1.6" strokeLinecap="round"
      d="M98 17Q101 16 104 20Q105 16 109 15M111 26Q114 25 116 28Q118 25 121 25" />
    <path fill="var(--harbor-roof)" d="M83 13H85V54H83ZM55 51H107L101 58H64Z" />
    <path fill="var(--harbor-stripe)" d="M87 23Q104 34 106 48H87ZM86 10L98 13L86 16Z" />
    <path fill="#fff9ee" d="M81 17V49L58 46Q61 30 81 17Z" />
    <path fill="var(--harbor-far)" d="M81 17Q66 32 64 47L58 46Q61 30 81 17Z" />
    <path fill="var(--harbor-rock)" d="M67 59H99L93 62H70Z" opacity=".7" />
    {lit && <>
      <circle cx="84" cy="14" r="3" fill="#fff4b0" />
      <path d="M78 60H90M72 64H85M80 68H86" stroke="#ffe4a5" strokeWidth="2" />
    </>}
  </>;
}

function Lighthouse({ state, beam }: { state: ReturnType<typeof beaconState>; beam: string }) {
  const lit = state === 'lit';
  return <>
    <path d="M77 55L92 43L111 41L128 46L138 57L114 59Z" fill="var(--harbor-rock)" />
    <path d="M109 51L119 44L125 49L129 52L119 55Z" fill="var(--harbor-far)" />
    <path d="M81 48L87 34L93 48ZM114 44L121 27L128 45ZM125 48L131 35L137 51Z" fill="var(--harbor-rock)" />
    {lit && <path d="M22 32L99 20V24L23 47Z" fill={`url(#${beam})`} />}
    <g fill="var(--harbor-roof)">
      <path d="M96 19L104 12L112 19ZM97 20H111V27H97ZM95 26H113V29H95Z" />
      <path d="M104 10V14" stroke="var(--harbor-roof)" strokeWidth="2" />
      <path d="M99 29H109L112 49H96Z" fill="#fff9e9" />
      <path d="M105 29H109L112 49H106Z" fill="#b9d1cc" />
      <path d="M98 34H110L111 39H97Z" fill="var(--harbor-stripe)" />
      <path d="M102 49V45A2 2 0 0 1 106 45V49Z" />
    </g>
    <rect x="100" y="20" width="8" height="6" rx="1" fill={lit ? '#fff5ac' : 'var(--harbor-far)'} />
    <g transform={lit ? 'translate(46 36)' : 'translate(26 36)'}>
      <path d="M0 16H23L18 21H6Z" fill="var(--harbor-roof)" />
      {state === 'unlit' ? <path d="M4 14H19L15 9H6Z" fill="var(--harbor-surf)" /> : <>
        <path d="M10 0V14H0Z" fill="#fffbee" /><path d="M12 4V14H20Z" fill="var(--harbor-stripe)" />
      </>}
    </g>
  </>;
}
