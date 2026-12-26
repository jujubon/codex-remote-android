import { afterEach, expect, it, vi } from 'vitest';
import { anchoredScroll, cardClip, conversationCardKey, taskScrollContainer, visibleBounds } from '../src/lib/conversationCard';

afterEach(() => vi.unstubAllGlobals());

it('matches only a card belonging to its assistant, without exposing raw IDs in the selector', () => {
  const id = 'private-thread"] [class="other';
  const keys = (['codex', 'antigravity', 'copilot'] as const).map(assistant => conversationCardKey(assistant, id));
  expect(new Set(keys).size).toBe(3);
  for (const key of keys) expect(key).toMatch(/^[a-z]+-[a-z0-9]+$/);
  expect(conversationCardKey('codex', id)).toBe(keys[0]);
});

it('limits the expanding shape to the visible row and the destination viewport', () => {
  const viewport = { top: 90, bottom: 600, left: 10, right: 310 };
  const screen = { top: 0, bottom: 640, left: 20, right: 300 };
  const card = { top: 44, bottom: 120, left: 12, right: 306 };
  expect(visibleBounds(card, viewport)).toEqual({ ...card, top: 90 });
  expect(cardClip(visibleBounds(card, viewport)!, screen)).toBe('inset(90px 0px 520px 0px round 15px)');
  expect(visibleBounds({ ...card, top: 610, bottom: 680 }, viewport)).toBeUndefined();
  expect(cardClip({ ...card, bottom: -10 }, screen)).toBeUndefined();
});

it('preserves the visual anchor when new rows arrive or a task moves to another group', () => {
  expect(anchoredScroll(220, 210, 210, 900)).toBe(220);
  expect(anchoredScroll(220, 355, 210, 900)).toBe(365);
  expect(anchoredScroll(220, -140, 210, 900)).toBe(0);
  expect(anchoredScroll(220, 955, 210, 550)).toBe(550);
});

it('uses the correct scroll container on short screens', () => {
  const layout = {} as HTMLElement;
  const list = { parentElement: layout } as HTMLElement;
  vi.stubGlobal('getComputedStyle', () => ({ overflowY: 'visible' }));
  expect(taskScrollContainer(list)).toBe(layout);
  vi.stubGlobal('getComputedStyle', () => ({ overflowY: 'auto' }));
  expect(taskScrollContainer(list)).toBe(list);
});
