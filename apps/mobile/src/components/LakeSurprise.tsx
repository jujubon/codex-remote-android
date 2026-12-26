import type { CSSProperties } from 'react';
import './lake-surprise.css';

// Distances are in the 1254 × 414 painting's coordinate system.
const swifts = [
  { dx: 195, dy: 105, size: 1, delay: 0 },
  { dx: 124, dy: 160, size: .84, delay: 130 },
  { dx: 75, dy: 76, size: .94, delay: 65 },
  { dx: -28, dy: 137, size: .74, delay: 215 },
  { dx: -120, dy: 89, size: .79, delay: 150 },
];
const boatFrame = '360 232 240 175';

export function LakeSurprise({ kind, x, y }: { kind: 'sail' | 'birds'; x: number; y: number }) {
  if (kind === 'birds') {
    const lift = Math.min(1, y * 2.2);
    // Translate each 56 × 36 sprite independently. The wings move as an
    // outer SVG so the WebView needn't recompute internal path bounds.
    return <span aria-hidden="true" className="lake-flight"
      style={{ left: x * 100 + '%', top: y * 100 + '%', transform: x > .5 ? 'scaleX(-1)' : undefined }}>
      {swifts.map(({ dx, dy, size, delay }) => <span key={dx} className="lake-swift"
        style={{ '--fly-x': dx / 56 * 100 + '%', '--fly-y': -dy * lift / 36 * 100 + '%', '--lag': delay + 'ms' } as CSSProperties}>
        <span style={{ transform: 'scale(' + (dx < 0 ? -size : size) + ',' + size + ') rotate(-9deg)' }}>
          <svg className="lake-wings" viewBox="-28 -18 56 36">
            <path d="M-26-11Q-11-13 0-2Q9-16 24-13Q10-10 1 3L-2 3Q-11-8-26-11Z" />
          </svg>
          <svg viewBox="-28 -18 56 36">
            <path d="M-6 5L-2-1Q2-5 7 0L3 1L0 5L-2 3Z" />
          </svg>
        </span>
      </span>)}
    </span>;
  }

  // The mast and hull are painted into the wallpaper. Flex the cloth around
  // the sewn edges, keeping the waterline stationary as the wake spreads.
  return <span aria-hidden="true" className="lake-gust">
    <svg viewBox={boatFrame} className="lake-wake" fill="#fff6cf">
      <path d="M480 349Q448 354 390 351Q441 358 478 354L444 361Q470 359 505 352Z" />
      <path d="M535 350Q558 356 577 351Q563 358 542 354L556 360Z" />
    </svg>
    <svg viewBox={boatFrame} className="lake-cloth" fill="#fff1df">
      <path d="M516 261Q480 307 479 331Q501 328 516 334Z" />
      <path d="M516 261Q480 307 479 331Q501 308 516 261Z" fill="#ffbbbb" />
      <path d="M516 274Q510 310 488 329Q502 328 516 334Z" fill="#d171aa" opacity=".63" />
      <path d="M515 280Q510 298 496 309M516 311L502 326" stroke="#fff9ed" fill="none" />
    </svg>
    <svg viewBox={boatFrame} className="lake-jib">
      <path d="M524 284Q551 314 549 339Q535 334 522 338Z" fill="#ffcbad" />
      <path d="M524 285Q531 316 549 339Q551 314 524 285Z" fill="#fff6d4" />
      <path d="M523 306Q526 326 540 336L522 338Z" fill="#cd6fa0" />
    </svg>
    <svg viewBox={boatFrame}>
      <path d="M517 255V342M476 332L516 334M520 339H550" stroke="#54184d" strokeWidth="2" fill="none" />
      <path d="M477 342Q512 346 549 340L543 350Q513 354 482 351Z" fill="#492044" />
      <path d="M479 342Q514 346 547 340" fill="none" stroke="#ffce9e" />
    </svg>
    <svg viewBox={boatFrame} className="lake-pennant">
      <path d="M517 255Q507 260 491 252Q503 265 517 262Z" fill="#b43764" />
    </svg>
    {[ [464, 349], [557, 337], [437, 361], [534, 368] ].map(([cx, cy], i) =>
      <svg key={cx} className="lake-glint" viewBox="-13 -13 26 26"
        style={{ left: (cx - 360) / 240 * 100 + '%', top: (cy - 232) / 175 * 100 + '%', animationDelay: (330 + i * 320) + 'ms' }}>
        <path fill="#fffae1" d="M0-13Q1-1 12 0Q1 1 0 13Q-1 1-12 0Q-1-1 0-13" />
      </svg>)}
  </span>;
}
