import { it, expect } from 'vitest';
import { parseAppearance, defaultAppearance, availableTab, themeMode } from '../src/lib/appearance';

it('defaults to the system and keeps the third tab available on every device', () => {
  expect(parseAppearance('{bad')).toEqual(defaultAppearance);
  expect(parseAppearance('{"theme":"unknown","third":"passwords","haptics":null}')).toEqual(defaultAppearance);
  expect(availableTab('mail', false, true)).toBe('training');
  expect(availableTab('notes', true, false)).toBe('training');
  expect(availableTab('todos', false, false)).toBe('todos');
  expect(themeMode('system',true)).toBe('dark');
  expect(themeMode('light',true)).toBe('light');
  expect(themeMode('dark',false)).toBe('dark');
});
it('keeps preferences across a restart without adding unknown fields', () => {
  const value = { theme: 'dark', accent: 'teal', density: 'compact', third: 'notes', haptics: false };
  expect(parseAppearance(JSON.stringify({ ...value, accidental: 'text' }))).toEqual(value);
});
