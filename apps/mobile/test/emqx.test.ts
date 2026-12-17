import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { measureEmqx, relayDeviceRequest } from '../src/lib/emqx';

type Frame = { id: string; text: string };
const plugin = vi.hoisted(() => ({
  addListener: vi.fn(),
  connect: vi.fn(async (_options: { id: string }) => {}),
  close: vi.fn(async () => {}),
  send: vi.fn(async (_options: Frame) => {}),
  remove: vi.fn(async () => {}),
}));
vi.mock('@capacitor/core', () => ({ registerPlugin: () => plugin }));

let emit: (frame: Frame) => void;
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', { CONNECTING: 0, OPEN: 1, CLOSED: 3 });
  vi.stubGlobal('window', { setTimeout });
  plugin.addListener.mockImplementation(async (_event, fn) => {
    emit = fn;
    return { remove: plugin.remove };
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('measures only five matching pongs on a separate connection', async () => {
  const result = measureEmqx(new AbortController().signal);
  await vi.advanceTimersByTimeAsync(150);
  const { id } = plugin.connect.mock.calls[0][0];
  emit({ id: 'other', text: '{"type":"welcome"}' });
  expect(plugin.send).not.toHaveBeenCalled();
  emit({ id, text: '[{"type":"welcome"},{"type":"pong","id":"other"}]' });
  expect(relayDeviceRequest({ pairingToken: 'test', serverUrl: 'test' }, 'usage', 'GET', undefined, 50)).toBeUndefined();
  for (let i = 0; i < 5; i++) {
    expect(plugin.send.mock.calls[i][0]).toEqual({ id, text: JSON.stringify({ type: 'ping', id: 'test-' + i }) });
    await vi.advanceTimersByTimeAsync(10 + 10 * i);
    emit({ id, text: JSON.stringify({ type: 'pong', id: 'test-' + i }) });
  }
  await expect(result).resolves.toBe('握手 150 ms · 5 轮平均 30 ms · 最高 50 ms');
  expect(plugin.send).toHaveBeenCalledTimes(5);
  expect(plugin.remove).toHaveBeenCalledOnce();
  expect(plugin.close).toHaveBeenCalledWith({ id });
  expect(vi.getTimerCount()).toBe(0);
});

it('cancels without initiating a connection if the screen exits during registration', async () => {
  const controller = new AbortController();
  const result = measureEmqx(controller.signal);
  controller.abort();
  await expect(result).rejects.toThrow();
  expect(plugin.connect).not.toHaveBeenCalled();
  expect(plugin.remove).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('closes the test socket when the computer never sends a welcome', async () => {
  const result = measureEmqx(new AbortController().signal);
  const check = expect(result).rejects.toThrow('测试超时');
  await vi.advanceTimersByTimeAsync(25000);
  await check;
  expect(plugin.close).toHaveBeenCalledOnce();
  expect(plugin.remove).toHaveBeenCalledOnce();
});
