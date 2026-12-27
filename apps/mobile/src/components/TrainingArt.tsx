import { useId } from 'react';
import { useAppearance, useDisplayMode, visualsFor } from '../lib/appearance';
import type { Scene } from '../lib/scenes';
import { PersonalArt, Runner } from './PersonalArt';

// Keep the runner on the same trail while the landmark and light follow the selected artwork.
const light = {
  forest: ['#b7dac7', '#ffe2ac', '#95b8a4', '#478572', '#164d43'],
  lake: ['#ccb5ee', '#ffdbbd', '#b795d4', '#8863ad', '#503973'],
  night: ['#282947', '#7164a9', '#5b5896', '#3d4278', '#202947'],
};

function Pines() {
  return <>
    <path d="M4 96Q38 73 78 82T152 84L161 99Z" fill="#76a793" />
    <g fill="#275f50">
      <path d="M22 88l12-23h-6l12-24 12 24h-6l12 23zM46 95l12-24h-6l12-26 13 26h-6l12 24z"/>
      <path d="M195 88l12-25h-5l11-23 11 23h-5l12 25z"/>
    </g>
    <path fill="#14473f" d="M0 104l14-23H8l11-21 10 21h-6l12 23zM23 102l15-26h-6l12-23h-5l12-25 12 25h-5l12 23h-7l14 26zM201 103l14-23h-5l13-27 13 27h-5l14 23Z"/>
    <path fill="#fdeab5" opacity=".32" d="M51 28l12 25h-5l12 23h-7l14 26H58l-2-24h5l-8-26h3zM74 41l44 42H99z"/>
    <path fill="none" stroke="#ffedc2" strokeWidth="2" opacity=".65" d="M30 94h54M63 88h50M3 98h29"/>
  </>;
}

function Sail() {
  return <>
    <path fill="#fff8eb" d="m54 48 1 39-24-1q14-14 23-38Z"/>
    <path fill="#de8e94" d="M59 56q11 13 17 30H59Z"/>
    <path d="M57 45v47" stroke="#54386b" strokeWidth="2"/>
    <path fill="#553569" d="M25 89h56l-10 7H36Z"/>
    <path d="M41 100h28m-20 4h13" stroke="#533669" strokeWidth="2" opacity=".55"/>
    <path d="M76 19q5 0 8 5 1-4 7-6m-1 12q3 0 5 3 1-3 5-4" fill="none" stroke="#715887" strokeWidth="1.7" strokeLinecap="round"/>
  </>;
}

function LightHouse() {
  return <>
    <path d="M55 55l65-26v18L55 58Z" fill="#ffe5a2" opacity=".46"/>
    <path fill="#fbf3d7" d="M49 59h11l4 32H45Z"/>
    <path fill="#eb7852" d="M48 67h13l1 7H47Z"/>
    <path fill="#212e50" d="M53 59h7l4 31h-7zm-8-7 9-7 10 7zm-2 6h23v4H43Z"/>
    <path fill="#ffe299" d="M49 52h11v6H49Z"/>
    <path fill="#232747" d="m4 95 30-6 12-6 21 3 23 11H4Z"/>
    <path d="M49 100h16m-13 4h10m-7 4h3" stroke="#ffe1a1" strokeWidth="1.8" strokeLinecap="round"/>
    <path fill="#fff1be" d="M94 11a15 15 0 1 0 16 21Q89 33 94 11ZM52 18l1 4 4 1-4 1-1 5-1-5-4-1 4-1ZM138 9l1 4 4 1-4 1-1 4-1-4-4-1 4-1Z"/>
    <g fill="#fff8e8"><circle cx="80" cy="39" r="1.3"/><circle cx="67" cy="16" r="1.2"/><circle cx="183" cy="13" r="1.3"/><circle cx="124" cy="24" r="1.5"/></g>
  </>;
}

export function TrainingLandscape({ scene }: { scene: Scene }) {
  const sky = useId();
  if (scene === 'classic' || scene === 'custom') return <PersonalArt kind="run" />;
  const [zenith, horizon, distant, water, shore] = light[scene];
  return <svg className="personal-art training-panorama" data-art="run" data-landscape={scene}
    viewBox="0 0 248 132" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id={sky} x1="0" y1="0" x2="0" y2="1">
        <stop stopColor={zenith} /><stop offset=".86" stopColor={horizon} />
      </linearGradient>
    </defs>
    <path d="M14 86C16 44 45 19 77 11s80-3 112 8 41 40 43 69Z" fill={'url(#'+sky+')'}/>
    {scene !== 'night' && <circle cx={scene === 'forest' ? 96 : 116} cy="41" r="22" fill="#fff6c6"/>}
    <path d="M8 86L47 57l20 13 50-38 32 23 20-11 64 42Z" fill={distant}/>
    <path d="M93 50l24-18 24 18-16-6-4 5-7-8-8 8-4-3Z" fill="#fff7f0" opacity={scene === 'night' ? .28 : .84}/>
    <path fill={water} d="M4 86l44-17 48 8 51-17 37 9 31-17 24 34Z"/>
    <path fill={shore} opacity=".75" d="M6 86l23-9 38 4 38-5 52 8 65-15 18 17Z"/>
    <path fill={water} d="M6 86h234l-13 22H28Z"/>
    <path stroke="#fff5db" opacity=".54" strokeWidth="1.6" d="M8 91h33m0 7h55m-70 5h10m91-13h47m16 8h45m-29 5h12"/>
    {scene === 'forest' ? <Pines/> : scene === 'lake' ? <Sail/> : <LightHouse/>}
    <path d="M15 111q47-4 79-8t89 0l61 8Z" fill={shore}/>
    <path d="M50 117h64m23 4h62m8-5h17" stroke={water} strokeWidth="2.5" opacity=".65" strokeLinecap="round"/>
    <g transform="translate(47 9) scale(.92)"><Runner/></g>
  </svg>;
}

export function TrainingArt() {
  const settings = useAppearance();
  const mode = useDisplayMode();
  return <TrainingLandscape scene={visualsFor(settings)[mode].name} />;
}
