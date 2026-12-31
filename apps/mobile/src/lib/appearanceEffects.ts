import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { Visuals } from './scenes';
import { setPowerSaving } from './connectionPacing';
import './appearance-effects.css';

export type EffectLevel = 'quiet' | 'live' | 'immersive';
export type EffectLimit = 'system' | 'saver' | 'battery' | null;
type Battery = EventTarget & { level: number; charging: boolean };
type PowerSource = { getBattery?: () => Promise<Battery> };
type Hint = { low: boolean; saver: boolean };
type PowerBridge = {
  setLaunchAppearance(options: { theme: string; sunrise: string; sunset: string; mode: string; color: string }): Promise<void>;
  getState(): Promise<Hint>;
  addListener(name: 'change', cb: (hint: Hint) => void): Promise<PluginListenerHandle>;
};
const nativePower = registerPlugin<PowerBridge>('MotionPower');

export function rememberLaunchAppearance(theme: string, { sunrise, sunset }: Visuals, mode: string, color: string) {
  return nativePower.setLaunchAppearance({ theme, sunrise, sunset, mode, color });
}

export function effectLevel(visual: Pick<Visuals, 'motion' | 'immersive'>, limit: EffectLimit = null): EffectLevel {
  return !visual.motion || limit ? 'quiet' : visual.immersive ? 'immersive' : 'live';
}

// Event driven, with no polling, persistence or native permission request.
export function observeEffectLimit(onChange: (limit: EffectLimit) => void,
  reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)'),
  source: PowerSource = navigator as PowerSource,
  native: Pick<PowerBridge, 'getState' | 'addListener'> | undefined = Capacitor.isPluginAvailable('MotionPower') ? nativePower : undefined) {
  let stopped = false;
  let battery: Battery | undefined;
  let hint: Hint | undefined;
  let subscription: PluginListenerHandle | undefined;
  function refresh() {
    if (stopped) return;
    const low = hint?.low ?? (battery?.charging === false && battery.level <= 0.2);
    setPowerSaving(!!hint?.saver || !!low);
    onChange(reduced?.matches ? 'system' : hint?.saver ? 'saver' : low ? 'battery' : null);
  }
  reduced?.addEventListener?.('change', refresh);
  refresh();
  function browserPower() {
    // Some WebViews expose the method but deny access in this context.
    return Promise.resolve().then(() => stopped ? undefined : source.getBattery?.()).then(value => {
      if (!value || stopped) return;
      battery = value;
      battery.addEventListener('chargingchange', refresh);
      battery.addEventListener('levelchange', refresh);
      refresh();
    }).catch(() => undefined);
  }
  if (native) {
    // A change may overtake the initial bridge reply. Keep the freshest observation.
    void native.addListener('change', value => { hint = value; refresh(); }).then(async handle => {
      if (stopped) return handle.remove();
      subscription = handle;
      const initial = await native.getState();
      if (!hint) { hint = initial; refresh(); }
    }).catch(browserPower);
  } else void browserPower();
  return () => {
    stopped = true;
    void subscription?.remove().catch(() => undefined);
    reduced?.removeEventListener?.('change', refresh);
    battery?.removeEventListener('chargingchange', refresh);
    battery?.removeEventListener('levelchange', refresh);
  };
}

let running: (() => void) | undefined;
export function stopThemeEffect() {
  running?.();
  running = undefined;
}

export function reflectEffects(root: HTMLElement, visual: Visuals, limit: EffectLimit) {
  const level = effectLevel(visual, limit);
  root.dataset.effects = level;
  root.dataset.effectLimited = String(!!limit);
  root.dataset.motion = level === 'quiet' ? 'off' : 'on';
  if (level === 'quiet') stopThemeEffect();
}

function allowed() {
  return !document.hidden && document.documentElement.dataset.motion === 'on'
    && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

// Keep only the outgoing panorama for the crossfade. Never snapshot UI, text or dialogs.
export function beginDaylightFade() {
  stopThemeEffect();
  if (!allowed()) return;
  const root = document.documentElement;
  const art = document.querySelector<HTMLElement>('.dock-horizon');
  const image = root.style.getPropertyValue('--scene-image');
  if (art && image && image !== 'none') {
    for (const name of retired) art.style.setProperty('--previous-' + name, root.style.getPropertyValue('--scene-' + name));
    art.dataset.previous = root.dataset.scene;
  }
  root.dataset.themeFade = '';
  const timeout = window.setTimeout(stopThemeEffect, 600);
  running = () => {
    window.clearTimeout(timeout);
    delete root.dataset.themeFade;
    if (art) {
      delete art.dataset.previous;
      for (const name of retired) art.style.removeProperty('--previous-' + name);
    }
  };
}
const retired = ['image', 'x', 'y', 'zoom', 'light', 'blur', 'opacity'];

export type ThemePoint = { x: number; y: number };
export function revealTheme(point: ThemePoint) {
  stopThemeEffect();
  if (!allowed()) return;
  let wave: HTMLElement | undefined;
  let timer: number;
  const clear = () => {
    window.clearTimeout(timer);
    wave?.remove();
  };
  running = clear;
  // The layout sheet may still be leaving the browser's top layer. Nothing waits on this effect.
  const sheet = document.querySelector<HTMLDialogElement>('dialog.dock-layout-sheet:not([open])');
  const exiting = sheet?.getAnimations?.().filter(animation => animation.playState === 'running') ?? [];
  timer = window.setTimeout(stopThemeEffect, 450);
  void Promise.allSettled(exiting.map(animation => animation.finished)).then(() => {
    if (running !== clear) return;
    if (!allowed() || document.querySelector('dialog[open]')) { stopThemeEffect(); return; }
    const x = Math.max(0, Math.min(window.innerWidth, point.x));
    const y = Math.max(0, Math.min(window.innerHeight, point.y));
    const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
    wave = document.createElement('div');
    wave.setAttribute('aria-hidden', 'true');
    wave.className = 'theme-wave';
    wave.style.setProperty('--wave-x', x + 'px');
    wave.style.setProperty('--wave-y', y + 'px');
    wave.style.setProperty('--wave-scale', String(radius / 64));
    document.body.appendChild(wave);
    window.clearTimeout(timer);
    timer = window.setTimeout(stopThemeEffect, 600);
  });
}
