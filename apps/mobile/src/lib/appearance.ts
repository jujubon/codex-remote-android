import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core';
import { useSyncExternalStore } from 'react';

export type ThemePref = 'system' | 'light' | 'dark';
export type ThirdTab = 'tasks' | 'training' | 'todos' | 'notes' | 'mail';
export type Appearance = { theme: ThemePref; accent: 'ink' | 'violet' | 'teal' | 'blue'; density: 'normal' | 'compact';
  third: ThirdTab; haptics: boolean };
export const defaultAppearance: Appearance = { theme: 'system', accent: 'ink', density: 'normal', third: 'training', haptics: true };
export const appearanceKey = 'rovedock.appearance.v2';
export function parseAppearance(text: string | null): Appearance {
  try {
    const v = JSON.parse(text ?? '{}');
    return {
      theme: v.theme === 'dark' || v.theme === 'light' ? v.theme : 'system',
      accent: v.accent === 'blue' || v.accent === 'teal' || v.accent === 'violet' ? v.accent : 'ink',
      third: v.third === 'tasks' || v.third === 'notes' || v.third === 'todos' || v.third === 'mail' ? v.third : 'training',
      density: v.density === 'compact' ? 'compact' : 'normal', haptics: v.haptics !== false,
    };
  } catch { return defaultAppearance; }
}
export function availableTab(tab: ThirdTab, mail: boolean, notes: boolean): ThirdTab {
  return (tab === 'mail' && !mail) || (tab === 'notes' && !notes) ? 'training' : tab;
}
export function themeMode(pref: ThemePref, systemDark: boolean) {
  return pref === 'system' ? (systemDark ? 'dark' : 'light') : pref;
}

let current = defaultAppearance;
const subscribers = new Set<() => void>();
function subscribe(fn: () => void) {
  subscribers.add(fn);
  return () => { subscribers.delete(fn); };
}
export function useAppearance() {
  return useSyncExternalStore(subscribe, () => current, () => defaultAppearance);
}
function apply() {
  const root = document.documentElement;
  const mode = themeMode(current.theme, window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false);
  root.dataset.theme = mode;
  root.dataset.accent = current.accent;
  root.dataset.density = current.density;
  root.style.colorScheme = mode;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', getComputedStyle(root).getPropertyValue('--bg').trim() || '#f7f6fa');
  if (Capacitor.isNativePlatform()) void SystemBars.setStyle({
    style: mode === 'dark' ? SystemBarsStyle.Dark : SystemBarsStyle.Light,
  }).catch(() => undefined);
}
export function initAppearance() {
  try { current = parseAppearance(localStorage.getItem(appearanceKey)); } catch { current = defaultAppearance; }
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  media?.addEventListener('change', apply);
  apply();
  return () => media?.removeEventListener('change', apply);
}
export function setAppearance(update: Partial<Appearance>) {
  current = { ...current, ...update };
  apply();
  subscribers.forEach(fn => fn());
  try { localStorage.setItem(appearanceKey, JSON.stringify(current)); return true; }
  catch { return false; }
}
