export type Mode = 'light' | 'dark';
export type Scene = 'lake' | 'forest' | 'night' | 'classic' | 'custom';
export type Material = 'solid' | 'soft' | 'glass';
export type SceneView = {
  name: Scene;
  x: number;
  y: number;
  zoom: number;
  blur: number;
  brightness: number;
  opacity: number;
};
export type Visuals = {
  light: SceneView;
  dark: SceneView;
  sunrise: string;
  sunset: string;
  material: Material;
  autoColor: boolean;
  motion: boolean;
  immersive: boolean;
  backdrop: boolean;
  wallpaperLayout?: 'fade' | 'full';
  chat: boolean;
};
// Preserve the previous off switch and the framing of a user's own photo.
export function pageBackground(visual: Visuals, view: SceneView) {
  if (!visual.backdrop || view.name === 'classic' || !view.opacity) return 'plain';
  return visual.wallpaperLayout ?? (view.name === 'custom' ? 'full' : 'fade');
}
export const sceneNames = { lake: '紫霞山湖', night: '星夜灯塔', forest: '晨曦森林', classic: '经典纯净', custom: '自定义壁纸' };
export const createView = (name: Scene): SceneView => ({
  name, x: 50, y: name === 'custom' || name === 'night' ? 50 : 75, zoom: 100, blur: 0, brightness: 100, opacity: 100,
});
export const defaultVisuals: Visuals = {
  light: createView('forest'), dark: createView('night'),
  sunrise: '07:00', sunset: '19:00', material: 'soft', autoColor: true, motion: true, immersive: false, backdrop: true, chat: false,
};
function bounded(value: unknown, fallback: number, min: number, max: number) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, Math.round(value))) : fallback;
}
function parseView(value: Partial<SceneView> | undefined, fallback: SceneView): SceneView {
  if (!value || typeof value.name !== 'string' || !Object.hasOwn(sceneNames, value.name)) return fallback;
  const view = createView(value.name);
  return { name: value.name, x: bounded(value.x, view.x, 0, 100), y: bounded(value.y, view.y, 0, 100),
    zoom: bounded(value.zoom, 100, 100, 250), blur: bounded(value.blur, 0, 0, 16),
    brightness: bounded(value.brightness, 100, 40, 155), opacity: bounded(value.opacity, 100, 0, 100) };
}
export const validTime = (s: unknown): s is string => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
export function parseVisuals(value?: Partial<Visuals>, defaults = defaultVisuals): Visuals {
  const ok = validTime(value?.sunrise) && validTime(value.sunset) && value.sunrise !== value.sunset;
  return {
    light: parseView(value?.light, defaults.light), dark: parseView(value?.dark, defaults.dark),
    sunrise: ok ? value.sunrise! : defaults.sunrise, sunset: ok ? value.sunset! : defaults.sunset,
    material: value?.material === 'solid' || value?.material === 'glass' ? value.material : 'soft',
    autoColor: value?.autoColor !== false, motion: value?.motion !== false,
    immersive: value?.motion !== false && value?.immersive === true,
    backdrop: value?.backdrop !== false, chat: value?.chat === true,
    wallpaperLayout: value?.wallpaperLayout === 'fade' || value?.wallpaperLayout === 'full' ? value.wallpaperLayout : undefined,
  };
}
export function clockMode({ sunrise, sunset }: Visuals, now: Date): Mode {
  const time = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
  const day = sunrise < sunset ? time >= sunrise && time < sunset : time >= sunrise || time < sunset;
  return day ? 'light' : 'dark';
}
export function artUrl(name: Scene, custom?: string) {
  if (name === 'classic') return 'none';
  if (name === 'custom') return custom ? 'url("' + custom + '")' : 'none';
  return 'url("/themes/' + name + '.webp")';
}

// Discard highlights, shadows and near-grey pixels before selecting the strongest hue.
export function extractHue(pixels: Uint8ClampedArray): number {
  const bins = Array.from({ length: 36 }, () => 0);
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    if (pixels[i + 3] < 128 || d < 22 || max < 45 || min > 218) continue;
    const h = max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    bins[(Math.round(h * 6) + 36) % 36] += d;
  }
  const peak = Math.max(...bins);
  return peak ? bins.indexOf(peak) * 10 : 260;
}
export function sceneVariables(view: SceneView, url?: string): Record<string, string> {
  return {
    '--scene-image': artUrl(view.name, url), '--scene-x': view.x + '%', '--scene-y': view.y + '%',
    '--scene-zoom': String(view.zoom / 100), '--scene-blur': view.blur + 'px',
    '--scene-light': String(view.brightness / 100), '--scene-opacity': String(view.opacity / 100),
  };
}
export function photoColors(hue: number, mode: Mode) {
  const dark = mode === 'dark';
  const color = (s: number, l: number) => 'hsl(' + hue + ' ' + s + '% ' + l + '%)';
  // Limit lightness independently of the source image so button labels stay readable.
  return {
    '--accent': color(60, dark ? 80 : 29), '--blue': color(60, dark ? 80 : 29),
    '--action-fill': color(60, 29), '--accent-soft': color(dark ? 32 : 48, dark ? 23 : 93),
    '--bg': color(20, dark ? 9 : 97), '--header-start': color(20, dark ? 12 : 99),
    '--surface-subtle': color(18, dark ? 17 : 95), '--surface-pressed': color(20, dark ? 21 : 90),
  };
}
