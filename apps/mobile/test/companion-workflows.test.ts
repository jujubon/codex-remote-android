import { afterEach, expect, it, vi } from 'vitest';
import { hubItems, type HubItem } from '../src/lib/conversationHub';
import { changeMark, parseMarks } from '../src/lib/threadMarks';
import { issueReason, runningOrder, taskState } from '../src/lib/taskCenter';
import { checkVolumes, parseVolume } from '../src/lib/backupVolumes';
import { applyCenterCommand } from '../src/lib/notificationCenter';
import { hostActivationConfirmed, hostCompatibility, verifiedRollbackTarget } from '../src/lib/updates';
import { defaultWorkbenchLayout, parseWorkbenchLayout } from '../src/lib/workbenchLayout';
import { recordRoute, readRouteHistory, saveRouteHistory } from '../src/lib/sessionTools';
import { readReceipts, saveReceipts, similarTransfer } from '../src/lib/fileCenter';
import { messageAnchors, searchMessages } from '../src/components/messageSearch';
import { copilotMessages } from '../src/components/CopilotMessages';
import type { RemoteMessage } from '../src/types/protocol';

afterEach(() => { vi.unstubAllGlobals(); });

it('counts only explicit, saved Copilot completions and distinguishes interrupted, failed and active work', () => {
  const t = { id: 'one', title: 'A', updatedAt: 1813333333000 };
  const [done, failed, unknown, stopped, active] = hubItems([], {}, [
    { ...t, state: 'completed' }, { ...t, state: 'completed', saveFailed: true },
    { ...t }, { ...t, state: 'stopped' }, { ...t, state: 'running', startedAt: t.updatedAt - 1000 },
  ], true);
  expect(taskState(done!)).toBe('completed');
  expect(taskState(failed!)).toBe('issue');
  expect(issueReason(failed!)).toBe('未保存');
  expect(taskState(unknown!)).toBeUndefined();
  expect(taskState(stopped!)).toBeUndefined();
  expect(taskState(active!)).toBe('active');
  expect(taskState({ ...done!, at: t.updatedAt + 1 })).toBeUndefined();
  expect(issueReason(done!, { id: 1, threadId: t.id, kind: 'quota', at: t.updatedAt, read: false })).toBe('额度受限');
});

it('places longest known active runtimes first, never inventing durations from last activity', () => {
  const task = (id: string, startedAt?: number, running = true) => ({ id, running, startedAt, at: 10 }) as HubItem;
  expect([task('idle', 1, false), task('unknown'), task('short', 6), task('long', 2)]
    .sort(runningOrder).map(t => t.id)).toEqual(['long', 'short', 'unknown', 'idle']);
});

it('marks only exact visible events, excluding collisions, later arrivals and other threads', () => {
  const at = Date.now();
  const a = { threadId: 'x', id: 1, kind: 'input' as const, at, read: false };
  const snapshot = { events: [a, { ...a, at: at + 1 }, { ...a, threadId: 'y' },
    { ...a, id: 2 }, { ...a, kind: 'failed' as const }], preferences: [] };
  const selected = applyCenterCommand(snapshot, { action: 'read', selected: [a], through: at + 2 }, at + 2);
  expect(selected.events.map(e => e.read)).toEqual([true, false, false, false, false]);
  expect(applyCenterCommand(snapshot, { action: 'read', through: at, selected: [] }, at).events.some(e => e.read)).toBe(false);
  expect(applyCenterCommand(snapshot, { action: 'read', through: at }, at).events.map(e => e.read))
    .toEqual([true, false, true, true, true]);
});

it('keeps navigation anchors and the timeline free of commentary, ongoing streams and stopped replies', () => {
  const first = copilotMessages('x', { id: 'a', text: 'question', response: 'answer', state: 'completed' });
  const stopped = copilotMessages('x', { id: 'b', text: 'another', response: 'partial', state: 'stopped' });
  const messages: RemoteMessage[] = [...first, ...stopped, { ...first[1]!, assistantPhase: 'commentary', id: 'thinking' },
    { ...first[1]!, status: 'streaming', id: 'inflight' }];
  expect(messageAnchors(messages)).toEqual({ user: 'user:b', reply: 'assistant:a' });
  expect(messageAnchors(messages, 'assistant:a')).toEqual({ user: 'user:a', reply: undefined });
  expect(searchMessages(messages, '', 'timeline', new Set()).map(r => r.message.id))
    .toEqual(['user:b', 'assistant:a', 'user:a']);
  expect(searchMessages(messages, 'partial', 'all', new Set())).toHaveLength(1);
});

it('can pin and unpin without disturbing favorites or the saved quota layout', () => {
  const values = new Map<string, string>();
  const storage = { getItem: (k: string) => values.get(k), setItem: (k: string, v: string) => values.set(k,v) } as unknown as Storage;
  for (const kind of ['star','pin','pin'] as const) changeMark('device', 'x', kind, undefined, storage);
  expect(parseMarks([...values.values()][0]!).map(m => m.kind)).toEqual(['star']);
  for (const quotaLayout of ['stack','reverse','other']) {
    const layout = parseWorkbenchLayout(JSON.stringify({ ...defaultWorkbenchLayout(), quotaLayout }));
    expect(layout.quotaLayout).toBe(quotaLayout === 'other' ? undefined : quotaLayout);
  }
});

it('identifies the installed and offered mobile version separately', () => {
  expect(hostCompatibility('2.10.4', '2.14.0', true)).toContain('Copilot');
  expect(hostCompatibility('2.14.0', '2.14.0', true)).toContain('满足');
  expect(hostCompatibility('2.14.0', '2.14.0', false)).toContain('连接电脑');
  expect(hostCompatibility('2.14.0', '2.14.1', true)).toContain('共享服务');
  expect(hostCompatibility('2.14.1', '2.14.1', true)).toContain('满足');
  expect(hostCompatibility('2.14.0', '2.14.0', true,
    { version: '3.1.0', url: '', minimumHost: '3.0.0' })).toContain('手机 3.1.0');
});

it('stores bounded diagnostics without addresses or raw errors and ignores expired or unrelated receipts', () => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { setItem: (k: string, v: string) => data.set(k, v), getItem: (k: string) => data.get(k) });
  const at = Date.now();
  const route = { name: '主线路', at, rtt: 20 };
  const rows = recordRoute([route], { ...route, rtt: 52 });
  expect(rows).toHaveLength(1);
  saveRouteHistory('x', [...rows, { at, name: '未连接', note: 'error at https://example.invalid' },
    { at, name: 'https://example.invalid' }, { ...route, at: at - 8 * 86400000 }]);
  expect(readRouteHistory('x')).toEqual([{ ...route, rtt: 52 }, { name: '未连接', at }]);
  expect(readRouteHistory('y')).toEqual([]);
  expect(JSON.stringify([...data.values()])).not.toContain('example.invalid');
  const record = { direction: 'upload' as const, name: 'photo.png', size: 4, at, confirmed: true };
  saveReceipts('x', [record, { ...record, at: at - 15 * 86400000 }]);
  expect(readReceipts('x')).toEqual([record]);
  const file = { direction: 'upload' as const, value: new File(['only'], 'PHOTO.PNG') };
  expect(similarTransfer(file, [], readReceipts('x'))).toBe(true);
  expect(similarTransfer(file, [], [{ ...record, confirmed: false }])).toBe(false);
  expect(similarTransfer(file, [], [{ ...record, direction: 'download' }])).toBe(false);
  expect(similarTransfer(file, [], readReceipts('y'))).toBe(false);
});

it('checks the encrypted set manifest, accepts legacy single files, and identifies missing or mixed parts', () => {
  const batch = crypto.randomUUID();
  const first = { volume: { batch, index: 1 }, digest: 'a'.repeat(64), createdAt: 55 };
  const last = { volume: { batch, index: 2, previous: [first.digest] }, digest: 'b'.repeat(64), createdAt: 55 };
  expect(checkVolumes([last, first]).partial).toBe(false);
  expect(checkVolumes([last]).message).toContain('缺少第 1');
  expect(checkVolumes([first]).partial).toBe(true);
  expect(checkVolumes([{ ...first, volume: undefined }]).legacy).toBe(true);
  expect(() => checkVolumes([first, first])).toThrow('重复');
  expect(() => checkVolumes([first, { ...last, createdAt: 32 }])).toThrow('不同备份');
  expect(() => checkVolumes([{ ...first, digest: 'c'.repeat(64) }, last])).toThrow('清单不符');
  expect(() => parseVolume({ batch, index: 3, previous: [] })).toThrow();
});

it('accepts only the offered prior companion and requires an exact live activation receipt', () => {
  expect(verifiedRollbackTarget('2.23.0', '2.22.5')).toBe('2.22.5');
  expect(verifiedRollbackTarget('2.23.0', '2.22.3')).toBeUndefined();
  expect(hostCompatibility('2.23.0', '2.23.0', true)).toContain('满足');
  expect(verifiedRollbackTarget('2.23.0', '2.22.4')).toBeUndefined();
  expect(verifiedRollbackTarget('2.22.5', '2.22.4')).toBe('2.22.4');
  expect(verifiedRollbackTarget('2.22.5', '2.22.3')).toBeUndefined();
  expect(hostCompatibility('2.22.5', '2.22.5', true)).toContain('满足');
  expect(verifiedRollbackTarget('2.22.4', '2.22.3')).toBe('2.22.3');
  expect(verifiedRollbackTarget('2.22.4', '2.22.2')).toBeUndefined();
  expect(hostCompatibility('2.22.4', '2.22.4', true)).toContain('满足');
  expect(verifiedRollbackTarget('2.22.3', '2.22.2')).toBe('2.22.2');
  expect(verifiedRollbackTarget('2.22.3', '2.22.1')).toBeUndefined();
  expect(hostCompatibility('2.22.3', '2.22.3', true)).toContain('满足');
  expect(verifiedRollbackTarget('2.22.2', '2.22.1')).toBe('2.22.1');
  expect(verifiedRollbackTarget('2.22.2', '2.22.0')).toBeUndefined();
  expect(hostCompatibility('2.22.2', '2.22.2', true)).toContain('满足');
  expect(verifiedRollbackTarget('2.22.1', '2.22.0')).toBe('2.22.0');
  expect(verifiedRollbackTarget('2.22.1', '2.21.0')).toBeUndefined();
  expect(hostCompatibility('2.22.1', '2.22.1', true)).toContain('满足');
  expect(verifiedRollbackTarget('2.22.0', '2.21.0')).toBe('2.21.0');
  expect(verifiedRollbackTarget('2.22.0', '2.20.0')).toBeUndefined();
  expect(hostCompatibility('2.22.0', '2.22.0', true)).toContain('满足');
  expect(verifiedRollbackTarget('2.21.0', '2.20.0')).toBe('2.20.0');
  expect(verifiedRollbackTarget('2.21.0', '2.19.0')).toBeUndefined();
  expect(verifiedRollbackTarget('2.20.0', '2.19.0')).toBe('2.19.0');
  expect(verifiedRollbackTarget('2.20.0', '2.18.0')).toBeUndefined();
  expect(verifiedRollbackTarget('2.19.0', '2.18.0')).toBe('2.18.0');
  expect(verifiedRollbackTarget('2.19.0', '2.17.0')).toBeUndefined();
  expect(verifiedRollbackTarget('2.18.0', '2.17.0')).toBe('2.17.0');
  expect(verifiedRollbackTarget('2.18.1', '2.17.0')).toBeUndefined();
  expect(verifiedRollbackTarget('2.18.0', '2.16.0')).toBeUndefined();
  expect(verifiedRollbackTarget('2.18.0', undefined)).toBeUndefined();
  expect(hostActivationConfirmed(true, '2.18.0', '2.17.0')).toBe(false);
  expect(hostActivationConfirmed(false, '2.17.0', '2.17.0')).toBe(false);
  expect(hostActivationConfirmed(true, '2.17.0', '2.17.0')).toBe(true);
});
