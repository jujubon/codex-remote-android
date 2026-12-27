import { expect, it } from 'vitest';
import { parseAppearance, themeMode, visualsFor } from '../src/lib/appearance';
import { artUrl, clockMode, createView, defaultVisuals, extractHue, pageBackground, parseVisuals, photoColors, sceneVariables } from '../src/lib/scenes';

it('adapts older backgrounds without changing private photos, hidden artwork or chat preferences', () => {
  const photo = createView('custom');
  const older = parseVisuals({ backdrop:true, chat:false });
  for (const scene of ['forest','lake','night'] as const) expect(pageBackground(older, createView(scene))).toBe('fade');
  expect(pageBackground(older, photo)).toBe('full');
  expect(pageBackground({ ...older, backdrop:false }, photo)).toBe('plain');
  expect(pageBackground(older, createView('classic'))).toBe('plain');
  expect(pageBackground(older, { ...photo, opacity:0 })).toBe('plain');
  for (const wallpaperLayout of ['fade','full','unknown']) {
    const saved = parseAppearance(JSON.stringify({ theme:'clock', visuals:{ wallpaperLayout, chat:true } }));
    const restored = visualsFor(parseAppearance(JSON.stringify(saved)));
    expect(restored.chat).toBe(true);
    expect(pageBackground(restored, photo)).toBe(wallpaperLayout === 'fade' ? 'fade' : 'full');
    expect(pageBackground(restored, restored.dark)).toBe(wallpaperLayout === 'full' ? 'full' : 'fade');
  }
});

const at = (h: number, m: number) => new Date(2026, 0, 1, h, m);
it('uses local daylight boundaries independent of the system theme', () => {
  const initial = parseAppearance(null);
  expect(initial.theme).toBe('clock');
  const scenes = visualsFor(initial);
  expect(scenes.light.name).toBe('forest');
  expect(scenes.dark.name).toBe('night');
  expect(themeMode(initial.theme, false, at(6, 59))).toBe('dark');
  expect(themeMode(initial.theme, true, at(7, 0))).toBe('light');
  expect(themeMode(initial.theme, true, at(18, 59))).toBe('light');
  expect(themeMode(initial.theme, false, at(19, 0))).toBe('dark');
  const custom = { ...scenes, sunrise: '22:00', sunset: '05:00' };
  expect(clockMode(custom, at(0, 30))).toBe('light');
  expect(clockMode(custom, at(5, 0))).toBe('dark');
  expect(themeMode('system', true, at(12, 0))).toBe('dark');
});
it('uses the forest only for the automatic day default and retains saved choices', () => {
  const read = (theme: string, visuals?: unknown) => visualsFor(parseAppearance(JSON.stringify({ theme, visuals })));
  expect(read('clock', { motion: false }).light.name).toBe('forest');
  for (const mode of ['system', 'light', 'dark']) {
    expect(read(mode).light.name).toBe('lake');
    expect(read(mode, { chat: true }).light.name).toBe('lake');
  }
  const saved = read('clock', { light: { name: 'lake', zoom: 125 }, dark: { name: 'custom' } });
  expect(saved.light).toMatchObject({ name: 'lake', zoom: 125 });
  expect(saved.dark.name).toBe('custom');
});
it('keeps page backgrounds and conversation wallpaper independent across restarts', () => {
  expect(parseVisuals({ motion:false })).toMatchObject({ backdrop:true, chat:false });
  for (const backdrop of [false, true]) for (const chat of [false, true]) {
    const stored = JSON.stringify({ theme:'clock', visuals:{ backdrop, chat, material:'glass' } });
    const settings = parseAppearance(stored);
    expect(visualsFor(parseAppearance(JSON.stringify(settings)))).toMatchObject({ backdrop, chat, material:'glass' });
  }
});
it('keeps navigation, haptics, manual colours and display modes from 2.6', () => {
  const raw = { theme:'light', density:'compact', accent:'ink', haptics:false, third:'tasks' };
  const legacy = parseAppearance(JSON.stringify(raw));
  expect(legacy).toEqual(raw);
  expect(visualsFor(legacy).autoColor).toBe(false);
});
it('can choose different scenes, safely parse limited crop values and reject foreign URLs', () => {
  const settings = parseAppearance(JSON.stringify({ visuals: {
    sunrise: '22:00', sunset: '22:00', material: 'glass', chat: true, motion:false,
    light: { name: 'custom', x: -4, y: 33.4, opacity: 120, zoom: 500, blur: 92, url: 'https://example.invalid' },
    dark: { name: '__proto__' },
  }}));
  const scenes = visualsFor(settings);
  expect(scenes.sunrise).toBe('07:00');
  expect(scenes.light).toMatchObject({ name:'custom', x:0, y:33, opacity:100, zoom:250, blur:16 });
  expect(scenes.dark).toEqual(defaultVisuals.dark);
  expect(JSON.stringify(scenes)).not.toContain('https');
  expect(artUrl('custom')).toBe('none');
  expect(artUrl('classic')).toBe('none');
  expect(sceneVariables(scenes.light,'blob:local')['--scene-image']).toBe('url("blob:local")');
  expect(parseVisuals({ sunrise:'09:90' })).toEqual(defaultVisuals);
});
it('extracts a colour from saturated pixels and uses different contrast for text and fill', () => {
  expect(extractHue(new Uint8ClampedArray([40,180,40,255,255,0,0,0]))).toBe(120);
  expect(extractHue(new Uint8ClampedArray([28,28,28,255]))).toBe(260);
  expect(photoColors(200,'dark')['--accent']).not.toBe(photoColors(200,'dark')['--action-fill']);
});
