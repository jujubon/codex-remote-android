import type { Scene } from './scenes';

export type Panorama = Exclude<Scene, 'custom' | 'classic'>;
export const activeTime = { live: 7600, immersive: 22400 };

export function season(date: Date) {
  const month = date.getMonth() + 1;
  if (month === 1 && date.getDate() === 1) return 'fireworks';
  if (month === 12 || month === 1) return 'snow';
  if (month === 3 || month === 4) return 'petals';
  return undefined;
}

// Normalised coordinates on the original panorama, after cover, crop and zoom.
export type SceneryHit = 'water' | 'sail' | 'birds' | 'fish' | 'leaves' | 'beacon' | 'meteor';
export function touchScenery(name: Panorama, x: number, y: number): SceneryHit | undefined {
  if (!(x >= 0 && y >= 0 && x <= 1 && y <= 1)) return;
  // Give the small painted landmarks priority over the wider sky and shore targets.
  if (name === 'night') {
    if (Math.abs(x - .74) <= .067 && y > .22 && y < .7) return 'beacon';
    if (y >= .76) return 'water';
    if (y < .56) return 'meteor';
  } else if (name === 'forest') {
    if (x >= .62 && y >= .59) return 'fish';
    if (y >= .59) return 'water';
    if (x >= .71 || (x > .32 && y > .29) || y > .41) return 'leaves';
  } else {
    if (Math.abs(x - .409) <= .059 && y >= .54 && y <= .87) return 'sail';
    if (y >= .71 && x >= .25) return 'water';
    if (y < .57) return 'birds';
  }
}

type Box = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom' | 'width' | 'height'>;
export function locateEffect(scene: Panorama, px: number, py: number, plane: Box, frame: Box) {
  if (!plane.width || !plane.height || px < frame.left || px >= frame.right ||
      py < frame.top || py >= frame.bottom) return;
  const x = (px - plane.left) / plane.width;
  // The night panorama has a strip of clear sky above the painted portion.
  const y = Math.max(0, (py - plane.top) / plane.height);
  const kind = touchScenery(scene, x, y);
  if (!kind) return;
  const left = Math.max(0, (frame.left - plane.left) / plane.width);
  const top = Math.max(0, (frame.top - plane.top) / plane.height);
  const right = Math.min(1, (frame.right - plane.left) / plane.width);
  const bottom = Math.min(1, (frame.bottom - plane.top) / plane.height);
  const within = (v: number, lo: number, hi: number, pad: number) => {
    const inset = Math.min((hi - lo) / 2, pad);
    return Math.min(hi - inset, Math.max(lo + inset, v));
  };
  // Keep the landing, a crest or part of the flight in view even after a crop.
  if (kind === 'fish') return { kind, x: within(.535, left, right, .092), y: within(.85, top, bottom, .07) };
  if (kind === 'leaves') return { kind, x: within(x, left, right, .05), y: within(y, top, bottom, .08) };
  if (kind === 'birds' || kind === 'meteor') {
    return { kind, x: within(x, left, right, .14), y: within(y, top, bottom, .18) };
  }
  if (kind === 'water') {
    const line = scene === 'lake' ? .8 : scene === 'forest' ? .69 : .84;
    return { kind, x: within(x, left, right, .03), y: within(Math.max(line, y), top, bottom, .051) };
  }
  return { kind, x, y };
}

export function drift(scroll: number, scene: Scene) {
  return Math.min(160, Math.max(0, scroll)) * (scene === 'custom' ? .065 : .115);
}
