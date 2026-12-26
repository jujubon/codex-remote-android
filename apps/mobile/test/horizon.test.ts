import { expect, it } from 'vitest';
import { activeTime, drift, locateEffect, season, touchScenery } from '../src/lib/horizon';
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
  expect(touchScenery('night', .5, .44)).toBe('meteor');
  expect(touchScenery('night', .74, .58)).toBe('beacon');
  expect(touchScenery('night', .51, .79)).toBe('water');
  expect(touchScenery('lake', .41, .725)).toBe('sail');
  expect(touchScenery('lake', .41, .845)).toBe('sail');
  expect(touchScenery('lake', .68, .41)).toBe('birds');
  expect(touchScenery('lake', .1, .82)).toBeUndefined();
  expect(touchScenery('forest', .87, .82)).toBe('fish');
  expect(touchScenery('forest', .636, .67)).toBe('fish');
  expect(touchScenery('forest', .67, .41)).toBe('leaves');
  expect(touchScenery('forest', .35, .68)).toBe('water');
  expect(touchScenery('lake', .415, .9)).toBe('water');
  expect(touchScenery('lake', 1.02, .9)).toBeUndefined();
  expect(touchScenery('forest', .23, NaN)).toBeUndefined();
});
const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height });
it('maps the transformed painting once and ignores clicks outside the actual frame', () => {
  const frame = rect(12, 80, 320, 110);
  const plane = rect(-230, -56, 800, 264);
  expect(locateEffect('lake', 97, 132, plane, frame)?.kind).toBe('sail');
  expect(locateEffect('lake', 96, 79, plane, frame)).toBeUndefined();
  expect(locateEffect('lake', 96, 191, plane, frame)).toBeUndefined();
  expect(locateEffect('lake', 336, 116, plane, frame)).toBeUndefined();
  expect(locateEffect('lake', 102, 131, rect(0, 0, 0, 0), frame)).toBeUndefined();
  expect(locateEffect('night', 155, 81, rect(12, 106, 320, 106), frame)?.kind).toBe('meteor');
});
it('keeps the effect in the visible part of the cropped lake and pier', () => {
  const frame = rect(0, 0, 350, 100);
  const right = rect(-640, -192, 1000, 330);
  const fish = locateEffect('forest', 201, 62, right, frame)!;
  expect(fish.kind).toBe('fish');
  expect(fish.x * right.width + right.left).toBeGreaterThan(60);
  expect(fish.y * right.height + right.top).toBeLessThan(100);
  const crest = locateEffect('lake', 202, 99, right, frame)!;
  expect(crest.kind).toBe('water');
  expect(crest.y * right.height + right.top).toBeLessThan(99);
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
