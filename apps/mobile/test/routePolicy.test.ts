import { expect, it } from 'vitest';
import { budget, parseMode, preferRelay } from '../src/lib/routePolicy';

it('reserves scarce traffic and reacts to early overuse', () => {
  const meter = { month:'2026-12', day:4, today:1800, bytes:300000000 };
  expect(budget(meter,new Date(2026,11,4)).tier).toBe(1);
  expect(budget(meter,new Date(2026,11,29)).tier).toBe(0);
  expect(budget(meter,new Date(2027,0,1)).used).toBe(0);
  expect([500,750,900,950].map(mb=>budget({...meter,bytes:mb*1000000},new Date(2026,11,20)).tier))
    .toEqual([1,2,3,4]);
});
it('prefers a meaningful speed gain, respects caps and explicit choices', () => {
  expect(preferRelay(320,65,'smart',0)).toBe(true);
  expect(preferRelay(85,65,'smart',0)).toBe(false);
  expect(preferRelay(85,65,'fast',0)).toBe(true);
  expect(preferRelay(190,75,'smart',1)).toBe(false);
  expect(preferRelay(500,65,'smart',2)).toBe(false);
  expect(preferRelay(650,65,'smart',2)).toBe(true);
  expect(preferRelay(850,65,'fast',3)).toBe(false);
  expect(preferRelay(850,65,'save',0)).toBe(false);
  expect(parseMode('unknown')).toBe('smart');
});
