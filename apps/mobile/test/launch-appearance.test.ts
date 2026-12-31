import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, test } from 'vitest';
import { appearanceKey, launchColor, parseAppearance, themeMode, visualsFor } from '../src/lib/appearance';

const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const primer = index.match(/<script>([\s\S]*?)<\/script>/)![1]!;

function firstFrame(text: string | null, now: Date, matches = false, denied = false) {
  const root = { dataset: {} as Record<string, string>, style: {} as { colorScheme?: string } };
  const loads: string[] = [];
  runInNewContext(primer, {
    Date: class extends Date { constructor() { super(now.valueOf()); } },
    document: { documentElement: root, createElement: () => ({}), querySelector: () => ({}),
      head: { appendChild: (link: { href: string }) => loads.push(link.href) } },
    localStorage: { getItem(key: string) {
      if (denied) throw Error('storage unavailable');
      return key === appearanceKey ? text : null;
    } },
    matchMedia: () => ({ matches }),
  });
  return { root, loads };
}

test('the pre-paint palette agrees with the app for clock, system and manual themes', () => {
  for (const text of [null, '{', 'null', JSON.stringify({theme:'system'}), JSON.stringify({theme:'light', accent:'ink'}),
    JSON.stringify({ theme: 'dark', visuals: { dark: { name: 'custom' } } }),
    JSON.stringify({ theme: 'clock', visuals: { sunrise: '22:00', sunset: '05:00', autoColor: false } }),
    JSON.stringify({ theme: 'clock', visuals: { sunrise: '99:00', sunset: '14:40', dark: { name: 'bad' } } })]) {
    const pref = parseAppearance(text);
    const visual = visualsFor(pref);
    for (const hour of [4, 5, 7, 17, 19, 22]) {
      const now = new Date(2026, 11, 31, hour);
      const system = hour % 2 === 0;
      const mode = themeMode(pref.theme, system, now, visual);
      const { root, loads } = firstFrame(text, now, system);
      const scene = visual[mode].name;
      expect(root.style.colorScheme).toBe(mode);
      expect(root.dataset).toMatchObject({ theme: mode, scene,
        accent: visual.autoColor ? (scene === 'forest' ? 'teal' : 'violet') : pref.accent,
        tone: visual.autoColor ? 'auto' : 'manual' });
      expect(loads).toEqual(['custom', 'classic'].includes(scene) ? [] : ['/themes/' + scene + '.webp']);
    }
  }
});

test('blocked storage and untrusted scene names fall back to local artwork', () => {
  const now = new Date(2026, 11, 31, 23);
  expect(firstFrame(null, now, false, true).loads).toEqual(['/themes/night.webp']);
  const text = JSON.stringify({ visuals: { dark: { name: 'https://invalid.example/photo' } } });
  expect(firstFrame(text, now).loads).toEqual(['/themes/night.webp']);
});

test('native launch colour is opaque and always has a mode-specific fallback', () => {
  expect(launchColor('rgb(20, 19, 36)', 'dark')).toBe('#141324');
  expect(launchColor('rgb(0, 8, 251)', 'dark')).toBe('#0008fb');
  expect(launchColor('transparent', 'light')).toBe('#f7f6fa');
  expect(launchColor('', 'dark')).toBe('#101218');
});
