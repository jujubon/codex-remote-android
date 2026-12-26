import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MailTodo } from '@codex-mobile/protocol';
import { localTimestamp, mailDeadline, mailRows, todayReplies, tomorrowMorning } from '../src/lib/mailPriority';
import { saveMailReminder } from '../src/lib/mailReminder';
import { MailPersonalReminder } from '../src/components/MailFocus';

const storage = vi.hoisted(() => new Map<string, string>());
const update = vi.hoisted(() => vi.fn());
const request = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/deviceTools', () => ({ deviceRequest: request }));
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => 'android' },
  registerPlugin: () => ({ update, refresh: async () => {}, getStatus: async () => ({ exact: true, banner: true }) }) }));
vi.mock('@capacitor/local-notifications', () => ({ LocalNotifications: {
  checkPermissions: async () => ({ display: 'granted' }),
} }));
vi.mock('@capacitor/preferences', () => ({ Preferences: {
  get: async ({ key }: { key: string }) => ({ value: storage.get(key) ?? null }),
  set: async ({ key, value }: { key: string; value: string }) => { storage.set(key, value); },
} }));

const now = new Date(2026, 11, 31, 12);
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  storage.clear();
  vi.clearAllMocks();
});
afterEach(() => vi.useRealTimers());

test('only links explicit deadline cues to literal date evidence', () => {
  expect(mailDeadline('会议时间：2026年12月31日 14:00', '原文')).toBeUndefined();
  expect(mailDeadline('请于 2026年12月31日下午3:30 前提交意见', '原文')).toEqual({
    source: '原文', text: '2026年12月31日下午3:30 前提交', at: new Date(2026, 11, 31, 15, 30).getTime(),
  });
  expect(mailDeadline('Deadline: 2028-02-29 11:50', '主题')?.at).toBe(new Date(2028, 1, 29, 11, 50).getTime());
  expect(mailDeadline('截止：2027-01-01，截止：2027-02-01', '原文')).toBeUndefined();
  expect(mailDeadline('截止：明天下午4点', '原文')).toEqual({ text: '截止：明天下午4点', source: '原文' });
  expect(mailDeadline('截止：2027年1月2日晚上7点半', '主题')?.at).toBe(new Date(2027, 0, 2, 19, 30).getTime());
  expect(mailDeadline('无明确截止时间', '摘要提示')).toBeUndefined();
});

test.each(['2027-02-29', '2027-01-01T19:00Z', '2027-01-01 09:15 UTC', '2027-01-01 25:00',
  '明天', '2027-01-01 至 2027-02-02', '03/04/25'])('keeps ambiguous deadline as text only: %s', input => {
  expect(mailDeadline(input, '摘要提示')).toEqual({ source: '摘要提示', text: input });
});

test('preserves chronological and legacy important lists, prioritizes active deadlines without mutating rows', () => {
  const base = { sender: 'test', priority: false, receivedAt: now.getTime() };
  const rows = [
    { ...base, subject: '截止 2027-01-02', priority: true },
    { ...base, subject: '截止 2027-01-01', priority: true, importance: 'normal' },
    { ...base, subject: '无截止', importance: 'important' },
    { ...base, subject: '归档', deadline: '2026-12-31', task: { state: 'done' } },
    { ...base, subject: '促销', deadline: '2026-12-31', importance: 'promotion' },
    { ...base, subject: '过期', deadline: '2026-12-01' },
  ];
  expect(mailRows(rows, 'all', '', now).map(i => i.row)).toEqual(rows);
  expect(mailRows(rows, 'important', '', now).map(i => i.row)).toEqual([rows[0], rows[2]]);
  expect(mailRows(rows, 'deadline', '', now).map(i => i.row)).toEqual([rows[1], rows[0], rows[5]]);
  expect(mailRows(rows, 'deadline', '2027-01-02', now).map(i => i.row)).toEqual([rows[0]]);
});

test('digest counts explicit pending replies, including older tasks due today across accounts', () => {
  const item: MailTodo = { id: 'a', mailbox: 'qq', state: 'pending', title: '回复意见', receivedAt: now.getTime() };
  const old = { ...item, receivedAt: +new Date(2026, 11, 30, 23, 59) };
  const rows = todayReplies([item, { ...old, id: 'b', mailbox: 'csu', deadline: '2026/12/31' }, old,
    { ...item, state: 'review' }, { ...item, state: 'done' }, { ...item, title: '无需回复' },
    { ...item, title: 'Do not reply' }, { ...item, title: '提交文件' }], now);
  expect(rows.map(i => [i.task.id, i.due])).toEqual([['b', true], ['a', false]]);
});

test('reader shows literal evidence without storing body or contacting services', () => {
  const html = renderToStaticMarkup(<MailPersonalReminder mail={{ subject: '材料', body: '正文内容，截止：2027年1月5日' }} />);
  expect(html).toContain('截止：2027年1月5日');
  expect(html).toContain('明早 9 点');
  expect(html).not.toContain('正文内容');
  expect(request).not.toHaveBeenCalled();
  expect(storage.size).toBe(0);
});

test('explicit phone reminders preserve local clock across years and prevent duplicate schedules', async () => {
  const tomorrow = tomorrowMorning(now);
  expect(tomorrow).toBe('2027-01-01T09:00');
  expect(localTimestamp(tomorrow)).toBe(+new Date(2027, 0, 1, 9));
  for (const time of ['2026-12-31T12:00', '2027-02-29T12:00', '']) {
    expect((await saveMailReminder('回复', time)).error).toBeTruthy();
  }
  expect(storage.size).toBe(0);
  expect((await saveMailReminder('回复', tomorrow)).notice).toContain('09:00');
  expect((await saveMailReminder(' 回复 ', tomorrow)).error).toContain('已有');
  expect((await saveMailReminder('读邮件')).notice).toContain('个人待办');
  expect(update).toHaveBeenCalledTimes(1);
  expect(request).not.toHaveBeenCalled();
});
