import { it, expect } from 'vitest';
import { EmqxTraffic } from '../src/emqx-traffic.js';
import { notificationMessages } from '../src/emqx-channel.js';

it('accounts for both broker legs and rolls over per calendar day and month', () => {
  let now = new Date(2026,11,30);
  const meter = new EmqxTraffic(undefined,()=>now);
  meter.packet(2000);
  expect(meter.snapshot().today).toBeGreaterThan(4000);
  now = new Date(2026,11,31);
  expect(meter.snapshot()).toMatchObject({today:0,bytes:4400});
  now = new Date(2027,0,1);
  expect(meter.snapshot()).toMatchObject({today:0,bytes:0,month:'2027-01'});
});
it('does not duplicate streaming content on the background relay', () => {
  const essential = [{type:'approval'},{type:'turn.completed'},{type:'event',method:'mail/changed'},{type:'pong'}];
  expect(notificationMessages([...essential,{type:'event',method:'item/agentMessage/delta'},{type:'thread.history'}])).toEqual(essential);
});
