import { expect, it } from 'vitest';
import { parseAppearance, availableTab } from '../src/lib/appearance';
import { hubItems, type HubItem } from '../src/lib/conversationHub';
import { lastAlerts, taskState } from '../src/lib/taskCenter';
import { changeMark, clearThreadMarks, parseMarks } from '../src/lib/threadMarks';
import type { RemoteMessage, RemoteThread } from '../src/types/protocol';

const at = 1813333333000;
const event = { kind: 'completed', at, threadId: 'x', read: true, id: 1 } as const;
const thread = { id: 'x', title: '工作', preview: '', cwd: 'tmp', state: 'idle', updatedAt: at / 1000 } as RemoteThread;
const item = hubItems([thread], {}, undefined, true)[0] as HubItem;
const answer = { role: 'assistant', createdAt: at, assistantPhase: 'final_answer', status: 'complete' } as RemoteMessage;

it('prefers current actions over stale, read, or failed notices', () => {
  expect(taskState(item)).toBeUndefined();
  expect(taskState(item, event)).toBe('completed');
  expect(taskState({ ...item, at: at + 1 }, event)).toBeUndefined();
  expect(taskState({ ...item, running: true }, event)).toBe('active');
  const error = { ...thread, state: 'error' } as const;
  expect(taskState(hubItems([error], {}, [], true)[0]!, event)).toBe('issue');
  for (const kind of ['input','approval','queue'] as const)
    expect(taskState(hubItems([error], { x: { kind } }, [], true)[0]!, event)).toBe('pending');
  expect(taskState(item, lastAlerts([{ ...event, at: at + 1, kind: 'failed' }, event]).get('x'))).toBe('issue');
});
it('never borrows another account’s completion or infers a result from commentary', () => {
  expect(taskState({ ...item, assistant: 'copilot' }, event, [answer])).toBeUndefined();
  expect(taskState(item, undefined, [answer])).toBe('completed');
  expect(taskState(item, undefined, [{ ...answer, assistantPhase: 'commentary' }])).toBeUndefined();
  expect(taskState(item, event, [{ ...answer, role: 'user', createdAt: at + 5 }])).toBeUndefined();
});
it('preserves earlier colour choices and offers task navigation offline', () => {
  expect(parseAppearance(null).accent).toBe('violet');
  for (const accent of ['violet', 'teal', 'blue', 'ink'])
    expect(parseAppearance(JSON.stringify({ accent, third: 'tasks' }))).toMatchObject({ accent, third: 'tasks' });
  expect(availableTab('tasks', false, false)).toBe('tasks');
});
it('keeps marks local to a pairing and login, clears related logins only, stores no content', () => {
  const db = new Map<string,string>();
  const storage = { getItem: (k: string) => db.get(k), setItem: (k: string,v: string) => db.set(k,v),
    key: (i: number) => [...db.keys()][i], get length() { return db.size; }, removeItem: (k: string) => db.delete(k) } as Storage;
  expect(() => changeMark('', 'x','star', undefined, storage)).toThrow();
  changeMark('a','x','star',undefined,storage);
  const key = storage.key(0)!;
  storage.setItem(key,JSON.stringify([{ ...parseMarks(storage.getItem(key))[0], content: 'private' }]));
  changeMark('a','x','later',at,storage);
  changeMark('a','x','later',at + 1,storage);
  expect(storage.getItem(key)).not.toContain('private');
  expect(parseMarks(storage.getItem(key))).toMatchObject([{ id:'x', kind:'later', until:at + 1 },{ id:'x',kind:'star' }]);
  changeMark('a','x','later',undefined,storage);
  expect(parseMarks(storage.getItem(key))).toHaveLength(1);
  for (const scope of ['a:copilot:b','a:copilot:c','ab']) changeMark(scope,'x','star',undefined,storage);
  clearThreadMarks('a',storage);
  expect(db.size).toBe(1);
  expect(storage.key(0)).toBe(key + 'b');
  clearThreadMarks(undefined,storage);
  expect(db.size).toBe(0);
});
