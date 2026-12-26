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
export function touchScenery(name: Panorama, x: number, y: number) {
  if (x < 0 || y < 0 || x > 1 || y > 1) return;
  if (name === 'night' && Math.abs(x - .74) < .061 && y > .22 && y < .68) return 'beacon';
  if (name === 'night') return y > .81 ? 'water' : undefined;
  if (name === 'forest') return y > .64 && x < .63 ? 'water' : undefined;
  return y > .77 && x > .31 ? 'water' : undefined;
}

export function drift(scroll: number, scene: Scene) {
  return Math.min(160, Math.max(0, scroll)) * (scene === 'custom' ? .065 : .115);
}
