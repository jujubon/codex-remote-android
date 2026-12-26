import './forest-surprise.css';

function Leaves() {
  return <>{['#ffae32', '#cbd84a', '#e9682e', '#ffcb41', '#85ad43'].map(tone =>
    <svg className="forest-drifter" key={tone} viewBox="0 0 40 24" fill="none">
      <path d="M5 15C8 3 20 1 28 4Q34 6 39 4C33 14 25 23 14 20Q8 19 5 15Z"
        fill={tone} stroke="#fff0ae" strokeWidth="1.8"/>
      <path d="M6 15Q14 1 28 5L37 5C23 12 12 11 6 15Z" fill="#fff7ad" opacity=".52"/>
      <path d="M1 21C9 10 22 14 35 6M11 14L15 8M18 12L24 7M15 13L21 17M23 11L28 13"
        stroke="#5e3719" strokeWidth="1.5" strokeLinecap="round"/>
    </svg>
  )}</>;
}

function Splash({ launch = false }: { launch?: boolean }) {
  return <span className={launch ? 'forest-splash launch' : 'forest-splash'}>
    <svg className="forest-ring" viewBox="0 0 144 28" fill="none" strokeLinecap="round">
      <ellipse cx="72" cy="15" rx="69" ry="11" stroke="#3d3c38" strokeWidth="2" opacity=".7"/>
      <path d="M15 19C-26 4 61-2 109 5M122 6C174 20 89 30 29 22M35 15C38 7 108 6 112 14M99 17Q75 22 46 17"
        stroke="#fffbd9" strokeWidth="2.8"/>
    </svg>
    <svg className="forest-spray" viewBox="0 0 84 51" fill="#fffde3" stroke="#526b68" strokeWidth="1.3">
      <path d="M9 48Q30 45 13 27Q24 28 33 39Q25 22 29 14Q33 13 42 35Q52 16 58 18Q60 24 52 36Q72 23 73 29Q50 46 77 48Q43 53 9 48Z"/>
      <path d="M26 47Q36 45 33 36L43 45L55 38L49 46L64 48Z" fill="#92bcba" stroke="none"/>
    </svg>
    <svg className="forest-drops" viewBox="0 0 84 51" fill="#fffde3">
      <path d="M6 22Q-2 12 6 13Q11 14 13 25ZM60 12Q62 2 67 5Q71 9 60 12ZM73 21Q81 10 83 16Q84 22 73 21Z"/>
      <circle cx="23" cy="6" r="3.5"/><circle cx="49" cy="15" r="2.7"/>
    </svg>
  </span>;
}

function Trout() {
  return <>
    <Splash launch />
    <span className="forest-waterline">
      <span className="forest-crossing"><span className="forest-arc"><span className="forest-facing">
        <svg className="forest-tail" viewBox="0 0 96 48" fill="#d56a30">
          <path d="M29 24Q15 18 2 8L6 24L2 40Q15 36 29 28Z"/>
        </svg>
        <svg className="forest-trout" viewBox="0 0 96 48" fill="#d56a30" stroke="#253330" strokeWidth="2.4" strokeLinejoin="round">
          <path d="M38 13Q38 5 34 2Q50 2 59 12ZM34 32L26 43L44 37ZM56 34L51 46L70 36Z"/>
          <path d="M20 22C37 21 42 7 65 9Q82 9 94 24Q83 39 60 38C44 38 35 29 20 28Z" fill="#276865"/>
          <path stroke="none" d="M22 25Q56 12 78 19L92 24Q82 37 60 37Q47 37 22 25Z" fill="#f1a53c"/>
          <path stroke="none" d="M39 30Q72 34 91 24Q72 44 39 30Z" fill="#fff1cc"/>
          <path d="M70 16Q64 26 72 32M86 26L93 24" strokeWidth="2" fill="none"/>
          <path d="M63 25Q54 25 47 34Q59 34 63 25Z" strokeWidth="1.8"/>
          <path d="M40 20Q50 12 65 13" fill="none" stroke="#ace1c7" strokeWidth="2"/>
          <circle cx="79" cy="20" r="4.2" fill="#1a2a28" stroke="#fff6c3" strokeWidth="1.9"/>
          <path d="M36 24h.5m6 2h.5m5-5h.5m5-4h.5m5 4h.5" strokeLinecap="round" strokeWidth="3.5"/>
        </svg>
      </span></span></span>
    </span>
    <Splash />
  </>;
}

export function ForestSurprise({ kind, x, y }: { kind: 'leaves' | 'fish'; x: number; y: number }) {
  return <span aria-hidden="true" className={'forest-surprise forest-' + kind}
    style={{ left: x * 100 + '%', top: y * 100 + '%' }}>
    {kind === 'fish' ? <Trout /> : <Leaves />}
  </span>;
}
