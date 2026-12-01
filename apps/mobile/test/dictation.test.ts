import { expect, test } from 'vitest';
import { appendDictation, wavDictation } from '../src/lib/dictation';

test('dictation keeps the draft and respects the remaining input space', () => {
  expect(appendDictation('先看这段', '  然后看看截图。 ')).toBe('先看这段 然后看看截图。');
  expect(appendDictation('abc', 'def', 6)).toBe('abc de');
  expect(appendDictation('abc', 'def', 3)).toBe('abc');
});

test('encodes mono 16 kHz WAV and caps recordings at 30 seconds', async () => {
  const samples = new Float32Array(480_010);
  samples.set([-1, 1, 0.5]);
  const bytes = await wavDictation(samples).arrayBuffer();
  expect(bytes.byteLength).toBe(960_044);
  const view = new DataView(bytes);
  expect(view.getUint32(24, true)).toBe(16_000);
  expect(view.getUint16(22, true)).toBe(1);
  expect(view.getUint32(40, true)).toBe(960_000);
  expect(view.getInt16(44, true)).toBe(-32768);
  expect(view.getInt16(46, true)).toBe(32767);
});
