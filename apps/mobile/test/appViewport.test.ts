import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { configureAppViewport } from '../src/lib/appViewport';
import appConfig from '../capacitor.config';

function fixture() {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const metas = [...html.matchAll(/<meta name="viewport" content="([^"]+)"/g)];
  expect(metas).toHaveLength(1);
  const initial = metas[0]![1]!;
  const meta = { content: initial };
  const dataset: Record<string, string> = {};
  const page = { documentElement: { dataset }, querySelector: (name: string) =>
    name === 'meta[name="viewport"]' ? meta : null } as unknown as Document;
  return { page, meta, dataset, initial };
}

it('locks only the native Android page scale, without duplicating keyboard and safe-area settings', () => {
  const { page, meta, dataset } = fixture();
  configureAppViewport('android', page);
  expect(dataset.androidApp).toBe('');
  const first = meta.content;
  configureAppViewport('android', page);
  expect(meta.content).toBe(first);
  expect(first.split(', ')).toEqual(['width=device-width', 'initial-scale=1', 'viewport-fit=cover',
    'interactive-widget=resizes-content', 'minimum-scale=1', 'maximum-scale=1', 'user-scalable=no']);
  expect(appConfig.android?.zoomEnabled).toBe(false);
});

it.each(['web', 'ios'])('keeps the default viewport and pinch behavior on %s', platform => {
  const { page, meta, dataset, initial } = fixture();
  configureAppViewport(platform, page);
  expect(dataset.androidApp).toBeUndefined();
  expect(meta.content).toBe(initial);
  expect(initial).not.toMatch(/maximum-scale|user-scalable/);
});
