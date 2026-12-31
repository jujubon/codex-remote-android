import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core';
import { useSyncExternalStore } from 'react';
import { beginDaylightFade, observeEffectLimit, reflectEffects, rememberLaunchAppearance, stopThemeEffect, type EffectLimit } from './appearanceEffects';
import { clockMode, createView, defaultVisuals, pageBackground, parseVisuals, photoColors, sceneVariables, type Mode, type Visuals } from './scenes';
import { loadWallpapers, storePhotos, wallpaperState, type PhotoChanges } from './wallpaper';

export type ThemePref = 'clock' | 'system' | 'light' | 'dark';
export type ThirdTab = 'tasks' | 'training' | 'todos' | 'notes' | 'mail';
export type Appearance = { theme: ThemePref; accent: 'ink' | 'violet' | 'teal' | 'blue'; density: 'normal' | 'compact';
  third: ThirdTab; haptics: boolean; visuals?: Visuals };
export const defaultAppearance: Appearance = { theme: 'clock', accent: 'violet', density: 'normal', third: 'training', haptics: true };
export const appearanceKey = 'rovedock.appearance.v2';
const manualVisuals = { ...defaultVisuals, light: createView('lake') };
export function defaultsForTheme(theme: ThemePref): Visuals {
  return theme === 'clock' ? defaultVisuals : manualVisuals;
}
export function parseAppearance(text: string | null): Appearance {
  try {
    const v = JSON.parse(text ?? '{}');
    const theme: ThemePref = v.theme === 'dark' || v.theme === 'light' || v.theme === 'system' ? v.theme : 'clock';
    return {
      theme,
      accent: v.accent === 'blue' || v.accent === 'teal' || v.accent === 'ink' ? v.accent : 'violet',
      third: v.third === 'tasks' || v.third === 'notes' || v.third === 'todos' || v.third === 'mail' ? v.third : 'training',
      density: v.density === 'compact' ? 'compact' : 'normal', haptics: v.haptics !== false,
      ...(v.visuals && typeof v.visuals === 'object' ? { visuals: parseVisuals(v.visuals, defaultsForTheme(theme)) } : {}),
    };
  } catch { return defaultAppearance; }
}
export function availableTab(tab: ThirdTab, mail: boolean, notes: boolean): ThirdTab {
  return (tab === 'mail' && !mail) || (tab === 'notes' && !notes) ? 'training' : tab;
}
export function themeMode(pref: ThemePref, systemDark: boolean, now = new Date(), visuals = defaultVisuals): Mode {
  if (pref === 'clock') return clockMode(visuals, now);
  return pref === 'system' ? (systemDark ? 'dark' : 'light') : pref;
}
export function visualsFor(prefs: Appearance): Visuals {
  if (prefs.visuals) return prefs.visuals;
  const defaults = defaultsForTheme(prefs.theme);
  return prefs.accent === 'violet' ? defaults : { ...defaults, autoColor: false };
}
let current = defaultAppearance;
let limit: EffectLimit = null;
let display: Mode = 'light';
const subscribers = new Set<() => void>();
function subscribe(fn: () => void) {
  subscribers.add(fn);
  return () => { subscribers.delete(fn); };
}
export function useAppearance() {
  return useSyncExternalStore(subscribe, () => current, () => defaultAppearance);
}
export function useEffectLimit() {
  return useSyncExternalStore(subscribe, () => limit, () => null);
}
export function useDisplayMode() {
  return useSyncExternalStore(subscribe, () => display, () => 'light' as const);
}
function resolveMode() {
  return themeMode(current.theme, window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false,
    new Date(), visualsFor(current));
}
// Decode only the active background. Keep the normal startup surface while
// configuration and artwork load in parallel, with a deadline for blocked storage.
let preparingScene = false;
let readingPhotos = false;
let paintRevision = 0;
export function useInitialSceneReady() {
  return useSyncExternalStore(subscribe, () => !preparingScene, () => true);
}

async function warmScene(mode: Mode, view: Visuals[Mode], photos: Promise<void>) {
  if (view.name === 'classic' || !view.opacity) return;
  if (view.name === 'custom') await photos;
  const url = view.name === 'custom' ? wallpaperState().urls[mode] : '/themes/' + view.name + '.webp';
  if (!url) return;
  const image = new Image();
  image.src = url;
  await image.decode();
}

export function launchColor(rgb: string, mode: Mode) {
  const channels = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(rgb);
  return channels ? '#' + channels.slice(1).map(n => Number(n).toString(16).padStart(2, '0')).join('')
    : mode === 'dark' ? '#101218' : '#f7f6fa';
}

let painted: string[] = [];
function apply() {
  const revision = ++paintRevision;
  const root = document.documentElement;
  const mode = resolveMode();
  display = mode;
  const visual = visualsFor(current);
  const photo = wallpaperState();
  const requested = visual[mode];
  const missing = requested.name === 'custom' && !photo.urls[mode];
  const view = missing && !readingPhotos ? createView('classic') : requested;
  root.dataset.theme = mode;
  root.dataset.scene = view.name;
  root.dataset.accent = visual.autoColor ? (view.name === 'forest' ? 'teal' : 'violet') : current.accent;
  root.dataset.tone = visual.autoColor ? 'auto' : 'manual';
  root.dataset.density = current.density;
  root.dataset.material = visual.material;
  const background = pageBackground(visual, view);
  root.dataset.pageBackdrop = background;
  root.dataset.pageWallpaper = String(background !== 'plain');
  root.dataset.clearArtwork = String(view.brightness === 100 && view.blur === 0);
  reflectEffects(root, visual, limit);
  root.dataset.chatWallpaper = String(visual.chat && view.name !== 'classic' && view.opacity > 0);
  root.style.colorScheme = mode;
  const props = sceneVariables(view, photo.urls[mode]);
  if (view.name === 'custom' && !missing && visual.autoColor) Object.assign(props, photoColors(photo.photos[mode]!.hue, mode));
  for (const key of painted) if (!(key in props)) root.style.removeProperty(key);
  for (const [key, value] of Object.entries(props)) root.style.setProperty(key, value);
  painted = Object.keys(props);
  const color = launchColor(getComputedStyle(document.body).backgroundColor, mode);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
  if (Capacitor.isNativePlatform()) {
    const theme = current.theme;
    void SystemBars.setStyle({
      style: mode === 'dark' ? SystemBarsStyle.Dark : SystemBarsStyle.Light,
    }).catch(() => undefined).then(() => {
      if (revision === paintRevision && !(missing && readingPhotos)) {
        return rememberLaunchAppearance(theme, visual, mode, color);
      }
    }).catch(() => undefined);
  }
  subscribers.forEach(fn => fn());
}
export function initAppearance() {
  try { current = parseAppearance(localStorage.getItem(appearanceKey)); } catch { current = defaultAppearance; }
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  let timer: number | undefined;
  let stopped = false;
  const stopLimits = observeEffectLimit(value => {
    if (limit === value) return;
    limit = value;
    reflectEffects(document.documentElement, visualsFor(current), limit);
    subscribers.forEach(fn => fn());
  });
  const refresh = () => {
    window.clearTimeout(timer);
    if (stopped || document.hidden) { stopThemeEffect(); return; }
    if (resolveMode() !== display) {
      beginDaylightFade();
      apply();
    }
    timer = window.setTimeout(refresh, 60010 - Date.now() % 60000);
  };
  media?.addEventListener('change', refresh);
  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('focus', refresh);
  const mode = resolveMode();
  const view = visualsFor(current)[mode];
  readingPhotos = true;
  preparingScene = view.name !== 'classic' && view.opacity > 0;
  apply();
  refresh();
  const photos = loadWallpapers();
  function reveal() {
    if (stopped || !preparingScene) return;
    preparingScene = false;
    subscribers.forEach(fn => fn());
  }
  const deadline = window.setTimeout(reveal, view.name === 'custom' ? 1000 : 350);
  void warmScene(mode, view, photos).catch(() => undefined).then(() => {
    window.clearTimeout(deadline);
    if (!stopped && view.name === 'custom' && view.opacity && visualsFor(current)[display].name === 'custom') apply();
    reveal();
  });
  void photos.then(() => {
    if (stopped) return;
    readingPhotos = false;
    // The active custom scene is applied after decode above. For a system
    // theme change during startup, also cover the newly selected scene.
    if ((mode !== display || view.name !== 'custom' || !view.opacity) && visualsFor(current)[display].name === 'custom') apply();
  });
  return () => {
    stopped = true;
    ++paintRevision;
    readingPhotos = false;
    window.clearTimeout(deadline);
    preparingScene = false;
    stopLimits();
    stopThemeEffect();
    window.clearTimeout(timer);
    media?.removeEventListener('change', refresh);
    document.removeEventListener('visibilitychange', refresh);
    window.removeEventListener('focus', refresh);
  };
}
export function setAppearance(update: Partial<Appearance>) {
  current = { ...current, ...update };
  apply();
  try { localStorage.setItem(appearanceKey, JSON.stringify(current)); return true; }
  catch { return false; }
}
export async function saveTheme(update: Pick<Appearance, 'theme' | 'accent' | 'visuals'>, edits: PhotoChanges) {
  const before = localStorage.getItem(appearanceKey);
  const next = { ...current, ...update };
  localStorage.setItem(appearanceKey, JSON.stringify(next));
  try { await storePhotos(edits); }
  catch (error) {
    if (before === null) localStorage.removeItem(appearanceKey);
    else localStorage.setItem(appearanceKey, before);
    throw error;
  }
  stopThemeEffect();
  current = next;
  apply();
}
