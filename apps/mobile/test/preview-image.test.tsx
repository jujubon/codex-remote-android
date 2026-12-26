import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { movePreviewImage, PreviewImage } from '../src/components/PreviewImage';

const initial = { x: 0, y: 0, scale: 1 };
const start = { x: 25, y: 0, span: 60 };
const size = { width: 300, height: 200, imageWidth: 300, imageHeight: 200 };

it('anchors the pinch to the midpoint and fully recenters at original size', () => {
  const end = { x: 25, y: 10, span: 120 };
  const larger = movePreviewImage(initial, start, end, size);
  expect(larger).toEqual({ x: -25, y: 10, scale: 2 });
  expect(movePreviewImage(larger, end, start, size)).toEqual(initial);
  expect(movePreviewImage(initial, start, { ...end, span: 900 }, size).scale).toBe(5);
});

it('bounds single-finger dragging on each axis, including letterboxed photos', () => {
  const from = { x: 0, y: 0, span: 0 };
  const to = { x: 900, y: -700, span: 0 };
  expect(movePreviewImage(initial, from, to, size)).toEqual(initial);
  expect(movePreviewImage({ ...initial, scale: 2 }, from, to, size)).toEqual({ x: 150, y: -100, scale: 2 });
  expect(movePreviewImage({ ...initial, scale: 2 }, from, to, { ...size, imageWidth: 100 }).x).toBe(0);
});

it('keeps ordinary browsers on the original image markup', () => {
  const markup = () => renderToStaticMarkup(<PreviewImage src="blob:demo" alt="照片" onError={() => {}} />);
  expect(markup()).not.toContain('local-image-viewport');
  vi.stubGlobal('document', { documentElement: { hasAttribute: (key: string) => key === 'data-android-app' } });
  try {
    expect(markup()).toContain('local-image-viewport');
    expect(markup()).toContain('alt="照片"');
  } finally { vi.unstubAllGlobals(); }
});
