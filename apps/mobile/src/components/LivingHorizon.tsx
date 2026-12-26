import { memo, useEffect, useRef, useState, type RefObject } from 'react';
import { useAppearance, useDisplayMode, visualsFor } from '../lib/appearance';
import { interactionFeedback } from '../lib/interactionFeedback';
import { activeTime, drift, locateEffect, season, type Panorama, type SceneryHit } from '../lib/horizon';
import { LakeSurprise } from './LakeSurprise';
import { ForestSurprise } from './ForestSurprise';
import './horizon.css';

type Level = keyof typeof activeTime;
type Burst = { x: number; y: number; key: number; kind: SceneryHit | 'arrival' };

function SceneResponse({ effect }: { effect: Burst }) {
  const { kind, x, y } = effect;
  if (kind === 'sail' || kind === 'birds') return <LakeSurprise kind={kind} x={x} y={y} />;
  if (kind === 'fish' || kind === 'leaves') return <ForestSurprise kind={kind} x={x} y={y} />;
  const point = { left: x * 100 + '%', top: y * 100 + '%' };
  if (kind === 'meteor') return <span className="star-flight" style={point}>
    <span className="star-trail" /><span className="star-trail companion" />
  </span>;
  return <>
    {kind !== 'water' && <><span className="arrival-light" /><span className="arrival-glow" /></>}
    <span className="echo-ring" style={point}><span className="echo-drop" /></span>
  </>;
}

// All the transparent layers share the coordinates of the original 1254 × 414 painting.
// Use small isolated sprites for the moving parts, without filtering the whole scene.
const Weather = memo(function Weather({ name, level }: { name: Panorama; level: Level }) {
  const rich = level === 'immersive';
  const holiday = rich && season(new Date());
  return <>
    <span className="water-glints" />
    {name !== 'night' && <span className="valley-mist" />}
    {name === 'lake' && <>
      <svg className="sunlit-sails" viewBox="0 0 80 102">
        <path d="M42 3Q21 38 6 76L42 80Z" fill="#fff1fa" opacity=".56" />
        <path d="M51 26Q73 60 73 85L49 84Z" fill="#ffe3d6" opacity=".83" />
        <path d="M42 0V87M4 87Q36 94 75 86L68 97H11Z" stroke="#451243" strokeWidth="2" fill="#532351" />
      </svg>
      {rich && <svg className="high-swifts" viewBox="0 0 120 42" fill="none" stroke="#633659" strokeWidth="2.4" strokeLinecap="round">
        <path d="M3 22Q14 16 20 24Q24 14 36 14M56 8Q67 4 73 13Q80 2 91 4M82 36Q92 30 101 37Q106 29 115 29" />
      </svg>}
    </>}
    {name === 'forest' && <>
      <span className="cedar-light" />
      {rich && !holiday && <span className="falling-leaf" />}
    </>}
    {name === 'night' && <>
      <span className="distant-stars" />
      {rich && <span className="shooting-star" />}
    </>}
    {holiday === 'fireworks' && <span className="midnight-bloom" />}
    {(holiday === 'snow' || holiday === 'petals') && <span className={'winter-flurry ' + holiday} />}
  </>;
});

export const LivingHorizon = memo(function LivingHorizon({ scroll, connected }: {
  scroll: RefObject<HTMLDivElement | null>; connected: boolean;
}) {
  const prefs = useAppearance();
  const mode = useDisplayMode();
  const view = visualsFor(prefs)[mode];
  const scene = view.name;
  const builtIn = scene !== 'custom' && scene !== 'classic';
  const root = useRef<HTMLDivElement>(null);
  const wasConnected = useRef(connected);
  const [level, setLevel] = useState<Level>();
  const [burst, setBurst] = useState<Burst>();
  const sequence = useRef(0);
  const arrival = useRef<() => void>(() => {});
  // An interactive burst can outlive ambient weather. It never restarts the ambient budget.
  // A second tap replaces the first one, including its single expiry timer.
  useEffect(() => {
    if (!burst) return;
    const end = window.setTimeout(() => setBurst(current => current === burst ? undefined : current), 2400);
    return () => window.clearTimeout(end);
  }, [burst]);
  useEffect(() => {
    const frame = root.current;
    const area = scroll.current;
    const painting = frame?.querySelector('i');
    const water = painting?.querySelector<HTMLElement>('.shore-depth');
    setLevel(undefined);
    setBurst(undefined);
    if (!frame || !area || !painting || !view.opacity || scene === 'classic' ||
        typeof IntersectionObserver === 'undefined') return;
    const html = document.documentElement;
    let visible = false;
    let awake = false;
    let timer: number | undefined;
    let lastDrift = -1;
    function shift() {
      const y = awake ? drift(area!.scrollTop, scene) : 0;
      if (y === lastDrift) return;
      lastDrift = y;
      painting!.style.translate = '0 ' + y + 'px';
      if (water) water.style.translate = '0 ' + -y * .58 + 'px';
    }
    function animate() {
      if (!awake || !builtIn) return;
      window.clearTimeout(timer);
      const next = html.dataset.effects === 'immersive' ? 'immersive' : 'live';
      setLevel(next);
      timer = window.setTimeout(() => setLevel(undefined), activeTime[next]);
    }
    function update() {
      const next = visible && !document.hidden && html.dataset.motion === 'on' && !document.querySelector('dialog[open]');
      if (next === awake) return;
      awake = next;
      shift();
      if (awake) animate();
      else {
        window.clearTimeout(timer);
        setLevel(undefined);
        setBurst(undefined);
      }
    }
    const observe = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting && entry.intersectionRatio >= .08;
      update();
    }, { threshold: [0, .08] });
    observe.observe(frame);
    const motion = new MutationObserver(() => {
      if (awake && html.dataset.motion === 'on') animate();
      else update();
    });
    motion.observe(html, { attributes: true, attributeFilter: ['data-effects'] });
    const dialogs = new MutationObserver(update);
    dialogs.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'] });
    function play(kind: Burst['kind'], x: number, y: number) {
      if (!awake || !builtIn || document.hidden || html.dataset.motion !== 'on') return;
      setBurst({ kind, x, y, key: ++sequence.current });
    }
    function greet() {
      if (scene === 'night') play('arrival', .74, .86);
      if (scene === 'lake') play('arrival', .408, .86);
      if (scene === 'forest') play('arrival', .22, .77);
    }
    arrival.current = greet;
    // Keep a separate target underneath the real buttons. Otherwise WebView may
    // redirect a tap next to a button to that button's expanded touch rectangle.
    let down: { x: number; y: number } | undefined;
    function begin(e: PointerEvent) {
      down = awake && e.isPrimary ? { x: e.clientX, y: e.clientY } : undefined;
    }
    function cancel() { down = undefined; }
    function tap(e: MouseEvent) {
      const start = down;
      cancel();
      if (!awake || !builtIn || e.defaultPrevented || e.button !== 0) return;
      if (e.detail && (!start || Math.hypot(start.x - e.clientX, start.y - e.clientY) > 10)) return;
      const box = painting!.querySelector('.scene-plane')?.getBoundingClientRect();
      if (!box) return;
      const hit = locateEffect(scene as Panorama, e.clientX, e.clientY, box, frame!.getBoundingClientRect());
      if (hit?.kind === 'beacon') play('beacon', .74, .86);
      else if (hit) play(hit.kind, hit.x, hit.y);
    }
    function pull() { play('water', scene === 'forest' ? .36 : .56, .88); }
    area.addEventListener('scroll', shift, { passive: true });
    area.addEventListener('dock-pull', pull);
    frame.addEventListener('pointerdown', begin, { passive: true });
    frame.addEventListener('pointercancel', cancel);
    frame.addEventListener('click', tap);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearTimeout(timer);
      painting.style.removeProperty('translate');
      water?.style.removeProperty('translate');
      observe.disconnect();
      motion.disconnect();
      dialogs.disconnect();
      area.removeEventListener('scroll', shift);
      area.removeEventListener('dock-pull', pull);
      frame.removeEventListener('pointerdown', begin);
      frame.removeEventListener('pointercancel', cancel);
      frame.removeEventListener('click', tap);
      document.removeEventListener('visibilitychange', update);
      arrival.current = () => {};
    };
  }, [scroll, builtIn, scene, view.opacity, mode]);

  useEffect(() => {
    if (connected && !wasConnected.current && !document.hidden && !document.querySelector('dialog[open]')) {
      if (prefs.haptics) interactionFeedback('connection');
      arrival.current();
    } else if (!connected) setBurst(undefined);
    wasConnected.current = connected;
  }, [connected, prefs.haptics]);

  return <div aria-hidden="true" className="dock-horizon" ref={root} data-interactive={builtIn && view.opacity > 0 || undefined}>
    <i data-clear={!view.blur && view.brightness === 100 || undefined}>
      {builtIn && <span className="scene-plane" data-burst={burst?.kind}>
        {scene === 'night' && <span className="beacon-shadow" />}
        {level && <Weather name={scene} level={level} />}
        <span className="shore-depth" />
        {burst && <span key={burst.key} className="lake-event"><SceneResponse effect={burst} /></span>}
      </span>}
    </i>
  </div>;
});
