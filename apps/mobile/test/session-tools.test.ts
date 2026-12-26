import { it, expect } from 'vitest';
import { keepClip, recordRoute, routeSample, type RoutePoint } from '../src/lib/sessionTools';

it('retains only short manual clipboard transfers within the session bound and respects pins', () => {
  const pin = { text: 'pinned', fixed: true };
  let rows = [pin];
  for (let i = 0; i < 30; i++) rows = keepClip(rows, String(i));
  expect(rows.length).toBe(12);
  expect(rows[0]).toEqual(pin);
  expect(keepClip(rows,'pinned')).toBe(rows);
  expect(keepClip(rows,'a'.repeat(4001))).toBe(rows);
  expect(keepClip(rows,'27').filter(r => r.text === '27')).toHaveLength(1);
});
it('keeps observed changes only and never reports old latency offline', () => {
  const stats = { rtt: { local: 18 }, active: 'local' as const };
  const rows: RoutePoint[] = [routeSample(stats, true, 'LAN')];
  expect(recordRoute(rows,routeSample(stats,true,'LAN'))).toBe(rows);
  expect(routeSample(stats,false,'LAN').rtt).toBeUndefined();
  expect(recordRoute(rows,routeSample(stats,false,'LAN'))).toHaveLength(2);
});
