import { afterEach, expect, it, vi } from 'vitest';
import { parseAppearance, visualsFor } from '../src/lib/appearance';
import {
  beginDaylightFade, effectLevel, observeEffectLimit, reflectEffects, revealTheme, stopThemeEffect, type EffectLimit,
} from '../src/lib/appearanceEffects';
import { defaultVisuals, parseVisuals } from '../src/lib/scenes';

const tick = () => new Promise<void>(resolve => queueMicrotask(() => queueMicrotask(() => queueMicrotask(resolve))));
function media(matches = false) {
  return Object.assign(new EventTarget(), { matches }) as MediaQueryList & { matches: boolean };
}

it('preserves old motion choices and defaults to live, never enabling immersive implicitly', () => {
  const read = (value: unknown) => visualsFor(parseAppearance(JSON.stringify({ visuals:value })));
  expect(effectLevel(read(undefined))).toBe('live');
  expect(effectLevel(read({ motion:true }))).toBe('live');
  expect(effectLevel(read({ motion:false }))).toBe('quiet');
  expect(effectLevel(read({ motion:true, immersive:'true' }))).toBe('live');
  expect(read({ motion:false, immersive:true })).toMatchObject({ motion:false, immersive:false });
  expect(effectLevel(read({ motion:true, immersive:true }))).toBe('immersive');
});

it('temporarily quiets immersive and restores it on charge, with system reduction taking priority', async () => {
  const prefs = parseVisuals({ motion:true, immersive:true });
  const root = { dataset:{} } as HTMLElement;
  const system = media();
  const battery = Object.assign(new EventTarget(), { level:0.2, charging:false });
  const reasons: EffectLimit[] = [];
  const stop = observeEffectLimit(reason => {
    reasons.push(reason);
    reflectEffects(root, prefs, reason);
  }, system, { getBattery:async () => battery });
  expect(root.dataset).toEqual({ motion:'on', effects:'immersive', effectLimited:'false' });
  await tick();
  expect(root.dataset).toEqual({ motion:'off', effects:'quiet', effectLimited:'true' });
  system.matches = true; system.dispatchEvent(new Event('change'));
  battery.charging = true; battery.dispatchEvent(new Event('chargingchange'));
  expect(root.dataset.effects).toBe('quiet');
  system.matches = false; system.dispatchEvent(new Event('change'));
  expect(root.dataset.effects).toBe('immersive');
  battery.charging = false; battery.dispatchEvent(new Event('chargingchange'));
  battery.level = 0.4; battery.dispatchEvent(new Event('levelchange'));
  stop();
  battery.level = 0.1; battery.dispatchEvent(new Event('levelchange'));
  system.matches = true; system.dispatchEvent(new Event('change'));
  expect(reasons).toEqual([null, 'battery', 'system', 'system', null, 'battery', null]);
  expect(prefs).toMatchObject({ motion:true, immersive:true });
});

it('uses Android power saver even on charge, ignores a stale initial response and detaches', async () => {
  const reasons: EffectLimit[] = [];
  const remove = vi.fn(async () => {});
  let notify!: (state: { saver: boolean; low: boolean }) => void;
  let resolve!: typeof notify;
  const stop = observeEffectLimit(value => reasons.push(value), media(), {}, {
    addListener: async (_, listener) => { notify = listener; return { remove }; },
    getState: () => new Promise(done => { resolve = done; }),
  });
  await tick();
  notify({ saver: true, low: false });
  resolve({ saver: false, low: false });
  await tick();
  notify({ saver: false, low: true });
  notify({ saver: false, low: false });
  stop();
  notify({ saver: true, low: true });
  expect(reasons).toEqual([null, 'saver', 'battery', null]);
  expect(remove).toHaveBeenCalledOnce();
});

it('supports unavailable, rejected and late battery information without losing system accessibility', async () => {
  for (const source of [{}, { getBattery:() => { throw Error(); } }, { getBattery:() => Promise.reject(Error()) }]) {
    const system = media(true);
    const changed = vi.fn();
    const stop = observeEffectLimit(changed, system, source);
    await tick();
    expect(changed).toHaveBeenCalledWith('system');
    stop();
  }
  const changed = vi.fn();
  const stop = observeEffectLimit(changed, media(), { getBattery:async () =>
    Object.assign(new EventTarget(), { level:0.01, charging:false }) });
  await Promise.resolve();
  stop();
  await tick();
  expect(changed).toHaveBeenCalledTimes(1);
});

afterEach(() => {
  stopThemeEffect();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('cancels transitions when quiet, never replays a stale ripple, and leaves no detached overlays', async () => {
  vi.useFakeTimers();
  const root = { dataset:{ motion:'on', scene:'lake' }, style:{ getPropertyValue:() => 'none' } } as unknown as HTMLElement;
  const appendChild = vi.fn();
  const remove = vi.fn();
  const setProperty = vi.fn();
  vi.stubGlobal('window', { innerWidth:320, innerHeight:600, setTimeout, clearTimeout });
  vi.stubGlobal('document', { hidden:false, documentElement:root, querySelector:() => null,
    createElement:() => ({ style:{ setProperty }, setAttribute:vi.fn(), remove }), body:{ appendChild } });
  beginDaylightFade();
  expect(root.dataset.themeFade).toBe('');
  reflectEffects(root, defaultVisuals, 'battery');
  expect(root.dataset.effectLimited).toBe('true');
  expect(root.dataset.themeFade).toBeUndefined();
  revealTheme({ x:5, y:5 });
  await Promise.resolve();
  expect(appendChild).not.toHaveBeenCalled();
  reflectEffects(root, defaultVisuals, null);
  expect(root.dataset.effectLimited).toBe('false');
  revealTheme({ x:20, y:20 });
  revealTheme({ x:190, y:590 });
  await Promise.resolve();
  expect(appendChild).toHaveBeenCalledTimes(1);
  expect(setProperty).toHaveBeenCalledWith('--wave-x', '190px');
  vi.advanceTimersByTime(650);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});
