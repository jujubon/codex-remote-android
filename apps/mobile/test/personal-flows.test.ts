import { afterEach, describe, expect, it, vi } from 'vitest';
import { AndroidEntryGate } from '../src/hooks/useAndroidEntryNavigation';
import { AndroidEntryBarrier } from '../src/hooks/androidEntryBarrier';
import { guardSheetClose } from '../src/lib/sheetClose';
import { saveBackup } from '../src/lib/saveBackup';
import { suggestTodoTime } from '../src/lib/todoQuickTime';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('local quick time proposals', () => {
  const now = new Date(2026, 11, 31, 12, 15);
  it.each([
    ['下周一九点例会', '2027-01-04T09:00'],
    ['明天上午 9 点吃饭', '2027-01-01T09:00'],
    ['明天下午三点半 看牙', '2027-01-01T15:30'],
    ['明早 9:20 交材料', '2027-01-01T09:20'],
    ['后天晚上七点取件', '2027-01-02T19:00'],
    ['下周一上午十点开会', '2027-01-04T10:00'],
    ['本周日 15：40 还书', '2027-01-03T15:40'],
    ['今天17:30寄件', '2026-12-31T17:30'],
    ['2028年2月29日中午一点', '2028-02-29T13:00'],
    ['2027-03-20 16:30', '2027-03-20T16:30'],
    ['半小时后出门', '2026-12-31T12:45'],
    ['十五分钟后查收', '2026-12-31T12:30'],
    ['2小时后复查', '2026-12-31T14:15'],
  ])('%s', (text, time) => {
    expect(suggestTodoTime(text, now)).toMatchObject({ time, defaultTime: false });
    expect(now.getHours()).toBe(12);
  });
  it('makes a date-only suggestion distinguishable from a literal time', () => {
    expect(suggestTodoTime('明天取件', now)).toEqual({ source: '明天', time: '2027-01-01T09:00', defaultTime: true });
  });
  it.each(['明天或后天开会', '明天早上七点到八点', '2027-02-29 18:00', '今天上午9点', '明天25点', '明天9:60',
    '每天8点', '北京时间晚上7点', '1.5小时后', '0分钟后', '周六9:00-10:00', '不要提醒', '不提醒明天三点', '上午10点'])('ignores ambiguous, invalid or past input %s',
    text => expect(suggestTodoTime(text, now)).toBeUndefined());
});

function setup() {
  const dialogs: HTMLDialogElement[] = [];
  let changed = () => {};
  const close = vi.fn();
  const add = () => {
    const dialog = { open: true, hasAttribute: () => false,
      close() { close(); dialog.open = false; } } as unknown as HTMLDialogElement;
    dialogs.unshift(dialog);
    return dialog;
  };
  vi.stubGlobal('document', {
    body: {}, hidden: false, addEventListener: vi.fn(), removeEventListener: vi.fn(), querySelector: () => null,
    querySelectorAll: () => dialogs.filter(d => d.open),
  });
  vi.stubGlobal('MutationObserver', class {
    constructor(callback: (records: unknown[]) => void) {
      changed = () => callback([{ type: 'attributes', attributeName: 'data-confirming' }]);
    }
    observe() {}
    disconnect() {}
  });
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => setTimeout(fn, 10));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  const gate = new AndroidEntryGate(new AndroidEntryBarrier());
  const open = vi.fn();
  gate.update(true, open, 'A');
  return { gate, open, close, add, tick: () => { changed(); vi.advanceTimersByTime(15); } };
}

it('keeps an editor and all its children mounted until explicit dismissal, then opens only the latest tap', () => {
  const { gate, open, close, add, tick } = setup();
  const editor = add(), child = add();
  const discard = vi.fn(() => false);
  guardSheetClose(editor, discard);
  gate.notification({ threadId: 'one' });
  gate.notification({ threadId: 'two', action: 'openInput:question' });
  expect(close).not.toHaveBeenCalled();
  expect(discard).not.toHaveBeenCalled();
  child.close(); tick();
  expect(open).not.toHaveBeenCalled();
  editor.close(); tick(); tick();
  expect(open).toHaveBeenCalledExactlyOnceWith({ kind: 'thread', id: 'two', target: { kind: 'input', id: 'question' } });
});

it('requests confirmation at most once and drops an old notification on pairing change', () => {
  const { gate, open, add, tick } = setup();
  const editor = add();
  const discard = vi.fn(() => false);
  guardSheetClose(editor, discard);
  gate.notification({ threadId: 'before' });
  tick(); tick();
  expect(discard).toHaveBeenCalledTimes(1);
  gate.update(true, open, 'B');
  editor.close(); tick();
  expect(open).not.toHaveBeenCalled();
});

it('closes an ordinary dialog before jumping and local entries do not need a remote connection', () => {
  const { gate, open, add, tick } = setup();
  const modal = add();
  gate.update(false, open, 'A');
  gate.local({ kind: 'training' });
  expect(modal.open).toBe(false);
  expect(open).not.toHaveBeenCalled();
  tick();
  expect(open).toHaveBeenCalledExactlyOnceWith({ kind: 'training' });
});

it('does not treat an anchor click as a completed web export', async () => {
  vi.useFakeTimers();
  const click = vi.fn();
  vi.stubGlobal('window', { setTimeout });
  vi.stubGlobal('document', { createElement: () => ({ click }) });
  await expect(saveBackup('test.json', '{}')).resolves.toBe('requested');
  expect(click).toHaveBeenCalledTimes(1);
  vi.runAllTimers();
});
