import { expect, it } from 'vitest';
import { activeTime, drift, season, touchScenery } from '../src/lib/horizon';
import { releasedPull, verticalPull } from '../src/components/PullToSync';

it('limits scrolling and ambient effects even when a panorama is left open', () => {
  expect(drift(-140, 'lake')).toBe(0);
  expect(drift(2000, 'night')).toBe(drift(160, 'night'));
  expect(drift(75, 'custom')).toBeLessThan(drift(75, 'lake'));
  expect(activeTime.live).toBeLessThan(8000);
  expect(activeTime.immersive).toBeLessThan(23000);
});
it('distinguishes dock, shore, sky, water and beacon after normalising the crop', () => {
  expect(touchScenery('night', .74, .44)).toBe('beacon');
  expect(touchScenery('night', .74, .84)).toBe('water');
  expect(touchScenery('night', .5, .44)).toBeUndefined();
  expect(touchScenery('lake', .1, .82)).toBeUndefined();
  expect(touchScenery('forest', .87, .82)).toBeUndefined();
  expect(touchScenery('forest', .35, .68)).toBe('water');
  expect(touchScenery('lake', .415, .9)).toBe('water');
  expect(touchScenery('lake', 1.02, .9)).toBeUndefined();
});
it('limits seasonal details by local date', () => {
  expect(season(new Date(2026, 11, 31))).toBe('snow');
  expect(season(new Date(2027, 0, 1))).toBe('fireworks');
  expect(season(new Date(2027, 3, 15))).toBe('petals');
  expect(season(new Date(2027, 8, 1))).toBeUndefined();
});
it('only syncs when the same finger finishes a deliberate pull from the top', () => {
  const start = { identifier: 1, clientX: 30, clientY: 80 } as Touch;
  const end = (x: number, y: number, id = 1) => [{ identifier: id, clientX: x, clientY: y }] as unknown as TouchList;
  expect(verticalPull(21, 100, 0)).toBe(100);
  expect(verticalPull(78, 37, 0)).toBeNull();
  expect(verticalPull(0, -12, 0)).toBeNull();
  expect(releasedPull(start, 93, end(30, 173), 0)).toBe(true);
  expect(releasedPull(start, 93, end(30, 120), 0)).toBe(false);
  expect(releasedPull(start, 93, end(190, 175), 0)).toBe(false);
  expect(releasedPull(start, 93, end(30, 173, 2), 0)).toBe(false);
  expect(releasedPull(start, 93, end(30, 173), 10)).toBe(false);
  expect(releasedPull(start, 23, end(30, 173), 0)).toBe(false);
});
