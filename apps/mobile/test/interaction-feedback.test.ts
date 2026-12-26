import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { interactionFeedback } from '../src/lib/interactionFeedback';
import { emptyHub, filterHub, type HubItem } from '../src/lib/conversationHub';
import type { RemoteMessage } from '../src/types/protocol';

const platform = vi.hoisted(() => ({
  native: false, available: true, success: vi.fn(async (_args: { action: string }) => {}),
}));
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => platform.native, isPluginAvailable: () => platform.available },
  registerPlugin: () => ({ success: platform.success }),
}));

const vibrate = vi.fn();
const settings = vi.fn<() => string | null>();
beforeEach(() => {
  platform.native = false;
  platform.available = true;
  settings.mockReturnValue(null);
  vi.stubGlobal('document', { hidden: false });
  vi.stubGlobal('localStorage', { getItem: settings });
  vi.stubGlobal('navigator', { vibrate });
});
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it('reads the appearance setting at action time, avoids hidden pages and keeps feedback brief', () => {
  interactionFeedback('send');
  expect(settings).toHaveBeenCalledWith('rovedock.appearance.v2');
  settings.mockReturnValue(JSON.stringify({ haptics: false }));
  interactionFeedback('switch');
  settings.mockReturnValue(JSON.stringify({ haptics: true }));
  interactionFeedback('copy');
  vi.stubGlobal('document', { hidden: true });
  interactionFeedback('send');
  expect(vibrate.mock.calls.flat()).toEqual([10, 8]);
});

it('uses the existing opt out for a short connection confirmation', () => {
  interactionFeedback('connection');
  settings.mockReturnValue(JSON.stringify({ haptics: false }));
  interactionFeedback('connection');
  expect(vibrate.mock.calls.flat()).toEqual([8]);
});

it('uses only native view feedback on Android, without bypassing disabled or unavailable haptics', async () => {
  platform.native = true;
  interactionFeedback('switch');
  expect(platform.success).toHaveBeenCalledWith({ action: 'switch' });
  settings.mockReturnValue(JSON.stringify({ haptics: false }));
  interactionFeedback('copy');
  expect(platform.success).toHaveBeenCalledTimes(1);
  settings.mockReturnValue(null);
  platform.success.mockRejectedValueOnce(new Error('view closed'));
  interactionFeedback('send');
  platform.available = false;
  interactionFeedback('copy');
  await Promise.resolve();
  expect(platform.success).toHaveBeenCalledTimes(2);
  expect(vibrate).not.toHaveBeenCalled();
});

it('never throws on invalid storage or blocked APIs', () => {
  settings.mockReturnValue('{');
  interactionFeedback('copy');
  settings.mockImplementationOnce(() => { throw new Error('unavailable'); });
  interactionFeedback('switch');
  expect(vibrate).not.toHaveBeenCalled();
  settings.mockReturnValue(null);
  vibrate.mockImplementationOnce(() => { throw new Error('denied'); });
  expect(() => interactionFeedback('send')).not.toThrow();
});

it('does not read message arrays when listing 5,000 threads and only reads bookmarked threads for saved results', () => {
  const now = Date.now();
  const items: HubItem[] = Array.from({ length: 5000 }, (_, index) => ({
    assistant: 'codex', id: String(index), title: '会话', detail: '', at: now, project: '项目',
    projectKey: 'one', running: false, waiting: false, status: '',
  }));
  const saved = Array.from({ length: 200 }, (_, index) => ({
    assistant: 'codex' as const, messageId: String(index), threadId: String(index % 2), savedAt: now + index,
  }));
  const read = vi.fn((_data, id: string) => saved.filter(item => item.threadId === id).map(item =>
    ({ id: item.messageId, threadId: id, content: '片段 ' + item.messageId } as RemoteMessage)));
  const messages = new Proxy<Record<string, RemoteMessage[]>>({}, { get: read });
  expect(filterHub(items, emptyHub(), messages, saved, now)).toHaveLength(5000);
  expect(read).not.toHaveBeenCalled();
  const matches = filterHub(items, { ...emptyHub(), filter: 'saved' }, messages, saved, now);
  expect(read).toHaveBeenCalledTimes(2);
  expect(matches).toHaveLength(200);
  expect(matches.at(0)).toMatchObject({ id: '1', messageId: '199', excerpt: '片段 199' });
});
