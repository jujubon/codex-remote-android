import { useId } from 'react';
import './personal-art.css';

type Scene = 'run' | 'journal' | 'checklist' | 'mail' | 'camera' | 'training';

export function Runner() {
  return <>
    <path fill="none" stroke="var(--art-ink)" strokeWidth="2" opacity=".36" d="M28 85h35m-20 5h14M64 53h24M49 61h21m-8-4h15"/>
    {/* Rear arm and the propulsive leg. */}
    <path fill="#b86044" d="M128 38q6-3 10 3l8 10 13-11 2-5 6-1 3 4-4 5-3 1-15 17q-3 3-7-1l-17-10Z"/>
    <path fill="#c97351" d="m105 69 11 4-26 25q-2 2-6 1L57 88l3-7 26 7Z"/>
    <path fill="var(--art-ink)" d="m63 80-4 11-5-2-1 8-5 4-1-9 3-17 5-1Z"/>
    <path fill="none" stroke="white" strokeWidth="2" d="m52 76-3 14v9m7-18-1 6"/>
    <path fill="#f39462" d="m117 68 28-6q8-1 9 4l12 31-6 3-17-26-26 8Z"/>
    <path fill="var(--art-ink)" d="m157 96 8-4 7 7 10-2q5 0 5 4l-21 9q-6 0-9-14Z"/>
    <path fill="none" stroke="white" strokeWidth="2.2" d="m164 108 22-9m-19-1 4 3"/>
    <path fill="var(--art-ink)" d="m104 58 19 3 11 2-4 15-13 2-8 10-16-9Z"/>
    <path fill="none" stroke="#7ec6ca" strokeWidth="2" d="m96 77 14 9m17-22-2 12"/>
    {/* Neck, face in profile and cap. */}
    <path fill="#f69c6d" d="m125 35 8-11 6-9 11 5 1 8 2 4-3 1-2 6-8-2-6 8Z"/>
    <path fill="var(--art-ink)" d="M131 28q-8-19 11-18 8 0 11 9l9 2q1 3-3 3l-18-2-1 6q-5-5-6 1Z"/>
    <path fill="var(--art-sun)" d="m129 21 1-4 20 1 3 3Z"/>
    <circle cx="147" cy="28" r="1.1" fill="var(--art-ink)"/>
    <path fill="var(--art-sun)" d="M124 32q11 0 15 12l-8 11-9 11-21-6 10-15Z"/>
    <path fill="#dd6344" d="m101 60 11-16 11 2-8 11 10 5-3 5Z"/>
    <path fill="#fffcf8" d="m122 51 13-9 1 4-14 10-7-1Z"/>
    <path fill="#f69a6a" d="M125 35q4 6-4 10l-22 2-13 16-2 5-7 1-3-6 5-4 14-20q2-2 5-2Z"/>
    <path fill="var(--art-ink)" d="m80 57 4-4 6 5-3 4Z"/>
    <path stroke="var(--art-ink)" strokeLinecap="round" strokeWidth="2" opacity=".36" d="M18 104h58m53 8h57m-108-2h16"/>
  </>;
}

function Stationery({ kind }: { kind: 'journal' | 'checklist' }) {
  const notes = kind === 'journal';
  return <g transform="rotate(-9 110 72)">
    <rect x="75" y="29" width="75" height="84" rx="9" fill="var(--art-ink)"/>
    <rect x="79" y="27" width="72" height="82" rx="7" fill="#f7ebcc"/>
    <rect x="72" y="23" width="76" height="83" rx="8" fill={notes ? 'var(--art-mid)' : '#fffbef'}/>
    {notes ? <>
      <path d="M86 23v83" stroke="var(--art-ink)" opacity=".6" strokeWidth="3"/>
      <rect x="95" y="43" width="42" height="23" rx="4" fill="#fffbef"/>
      <path stroke="var(--art-mid)" strokeWidth="2" strokeLinecap="round" d="M101 52h30m-24 6h18"/>
      <path fill="#f2774b" d="M99 105h10v16l-5-4-5 4Z"/>
    </> : <>
      <path stroke="var(--art-ink)" strokeWidth="4" strokeLinecap="round" d="M88 18v12m15-12v12m15-12v12m15-12v12"/>
      {[44, 64, 84].map(y => <g key={y}>
        <rect x="84" y={y} width="11" height="11" fill="none" stroke="var(--art-mid)" rx="2" strokeWidth="1.8"/>
        <path d={'M104 ' + (y + 5) + 'h29'} stroke="var(--art-mid)" opacity=".52" strokeWidth="3" strokeLinecap="round"/>
      </g>)}
      <path d="m84 48 5 5 10-13m-15 28 5 5 10-13" stroke="var(--art-ink)" strokeWidth="3.5" fill="none" strokeLinejoin="round" strokeLinecap="round"/>
    </>}
    <g transform="rotate(38 157 74)">
      <rect x="151" y="40" width="11" height="63" rx="2" fill="#fdac47"/>
      <path d="M151 42v-7q0-4 4-4h3q4 0 4 4v7" fill="#e87957"/>
      <path d="M151 40h11v6h-11Z" fill="var(--art-ink)"/>
      <path d="m151 102 5.5 13 5.5-13Z" fill="#ffedc8"/>
      <path d="m154 109 2.5 6 2.5-6Z" fill="var(--art-ink)"/>
    </g>
  </g>;
}

function Subject({ kind }: { kind: Scene }) {
  if (kind === 'run') return <Runner />;
  if (kind === 'journal' || kind === 'checklist') return <Stationery kind={kind} />;
  if (kind === 'mail') return <g transform="rotate(-6 110 72)">
    <path fill="var(--art-ink)" d="M62 53 104 20q6-5 12 0l42 33v54H62Z"/>
    <rect x="76" y="33" width="68" height="65" rx="6" fill="#fffdf4"/>
    <path stroke="var(--art-mid)" strokeWidth="3" opacity=".54" strokeLinecap="round" d="M86 45h47m-47 9h42m-42 9h21"/>
    <path fill="var(--art-mid)" d="m62 53 47 32 49-32v49q0 7-7 7H69q-7 0-7-7Z"/>
    <path fill="var(--art-light)" d="M63 105 104 76q6-3 12 0l41 29q-1 4-6 4H69q-5 0-6-4Z"/>
    <circle cx="110" cy="82" r="10" fill="#de6e4e"/>
    <path fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" d="m105 82 4 4 6-8"/>
    <path d="M148 39q24 7 33-11" fill="none" stroke="var(--art-ink)" strokeWidth="1.5" strokeDasharray="3 4"/>
    <path d="m166 17 30-7-16 19-3-8Z" fill="var(--art-mid)"/>
  </g>;
  if (kind === 'camera') return <g transform="rotate(-5 110 72)">
    <path fill="var(--art-ink)" d="M70 42h18l6-11h28l8 11h21q8 0 8 8v47q0 8-8 8H70q-8 0-8-8V50q0-8 8-8Z"/>
    <rect x="62" y="56" width="97" height="37" fill="var(--art-mid)"/>
    <rect x="73" y="36" width="11" height="6" rx="2" fill="#de6e4e"/>
    <circle cx="110" cy="73" r="24" fill="var(--art-ink)" stroke="#fff4db" strokeWidth="4"/>
    <circle cx="110" cy="73" r="16" fill="var(--art-mid)"/>
    <circle cx="116" cy="68" r="6" fill="white" opacity=".85"/>
    <rect x="136" y="46" width="13" height="6" rx="2" fill="var(--art-sun)"/>
  </g>;
  return <g transform="rotate(-17 110 66)">
    <rect x="40" y="60" width="140" height="15" rx="5" fill="var(--art-ink)"/>
    {[0, 1].map(i => <g key={i} transform={i ? 'translate(220 0) scale(-1 1)' : undefined}>
      <rect x="51" y="42" width="16" height="51" rx="5" fill="var(--art-ink)"/>
      <rect x="65" y="32" width="18" height="71" rx="6" fill="var(--art-mid)"/>
      <rect x="70" y="40" width="4" height="34" rx="2" fill="#fff" opacity=".48"/>
    </g>)}
    <path d="M92 63h36" stroke="white" opacity=".58" strokeWidth="3" strokeLinecap="round"/>
  </g>;
}

export function PersonalArt({ kind }: { kind: Scene }) {
  const id = useId();
  return <svg className="personal-art" data-art={kind} viewBox="0 0 220 132" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
        <stop stopColor="var(--art-light)" stopOpacity=".45" />
        <stop offset="1" stopColor="var(--art-light)" stopOpacity="0" />
      </linearGradient>
    </defs>
    <path d="M27 100C25 55 59 17 111 13c45-3 83 24 85 87Z" fill={'url(#' + id + ')'} />
    <circle cx="155" cy="55" r="31" fill="var(--art-sun)" opacity=".92"/>
    <circle className="personal-art-moon" cx="145" cy="48" r="27" fill="#393662"/>
    <path d="m13 96 56-46 47 40 43-30 49 36Z" fill="var(--art-light)" opacity=".78"/>
    <path d="m15 96 48-27 32 21 30-22 44 17 21-12 21 23Z" fill="var(--art-mid)" opacity=".52"/>
    <g fill="var(--art-ink)" opacity=".8">
      <path d="m23 99 9-18h-4l7-16 8 16h-4l9 18Zm157 1 5-12h-3l6-13 6 13h-3l6 12Z"/>
      <path className="personal-art-forest" d="m37 98 9-15h-5l10-20 9 20h-4l8 15Zm125 1 9-17h-4l9-19 9 19h-5l9 17Z"/>
    </g>
    <path d="M11 99h198m-184 6h60m-44 6h21m78-5h53m-36 6h24" stroke="var(--art-mid)" strokeWidth="2" strokeLinecap="round" opacity=".56"/>
    <ellipse cx="112" cy="115" rx="53" ry="6" fill="var(--art-ink)" opacity=".13"/>
    <Subject kind={kind} />
    <path className="personal-art-spark" d="m54 27 2 7 7 2-7 2-2 7-2-7-7-2 7-2Zm132 26 1.5 5 5 1.5-5 1.5-1.5 5-1.5-5-5-1.5 5-1.5Z" fill="var(--art-sun)" />
  </svg>;
}
