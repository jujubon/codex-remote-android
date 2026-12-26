import type { MailTodo } from '@codex-mobile/protocol';

export type MailFilter = 'all' | 'important' | 'deadline';
type MailRow = {
  subject: string; sender: string; receivedAt: number; summary?: string; action?: string;
  deadline?: string; priority: boolean; importance?: string; task?: { state: string };
};
type Deadline = { text: string; source: '主题' | '原文' | '摘要提示'; at?: number };
const dateToken = /(?:20\d{2}年\s*\d{1,2}月\s*\d{1,2}日|20\d{2}([./-])\d{1,2}\1\d{1,2}|\d{1,2}月\d{1,2}日|今天|明天|今日|明日|[本下]?周[一二三四五六日])(?:[ T]*(?:上午|下午|晚上)?\s*\d{1,2}(?:[:：]\d{2}|[点时](?:\d{1,2}分|半)?))?/g;
const dueBefore = /(?:截止(?:时间|日期)?|截至|最迟|不晚于|deadline|due(?:\s+(?:date|by))?|reply by|respond by)\s*(?:为|到|至|是)?\s*[:：]?\s*$/i;
const dueAfter = /^\s*(?:之前|以前|前(?:完成|发送|回复|提交|反馈|报名|确认|交|上传|办理|支付|[，。,\s]|$)|截止|为止)/;
const two = (n: number) => String(n).padStart(2, '0');
export function localDateTime(date: Date) {
  return date.getFullYear() + '-' + two(date.getMonth() + 1) + '-' + two(date.getDate()) +
    'T' + two(date.getHours()) + ':' + two(date.getMinutes());
}

export function tomorrowMorning(now: Date) {
  return localDateTime(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9));
}

// Only accept dates that round-trip in the phone's time zone, including across DST gaps.
export function localTimestamp(value: string) {
  const parts = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)$/.exec(value);
  if (!parts) return undefined;
  const [, year, month, day, hour, minute] = parts.map(Number);
  const d = new Date(year, month - 1, day, hour, minute);
  return localDateTime(d) === value ? d.getTime() : undefined;
}

function parseToken(token: string) {
  const parts = token.replace(/[点时]半$/, ':30').replace(/[点时]$/, ':00').match(/\d+/g)?.map(Number);
  if (!parts || (parts.length !== 3 && parts.length !== 5)) return undefined;
  const [year, month, day, h = 0, minute = 0] = parts;
  const pm = /下午|晚上/.test(token);
  if ((pm || token.includes('上午')) && (h < 1 || h > 12)) return undefined;
  const hour = pm ? h % 12 + 12 : token.includes('上午') ? h % 12 : h;
  return localTimestamp(year + '-' + two(month) + '-' + two(day) + 'T' + two(hour) + ':' + two(minute));
}

// Evidence is a literal excerpt, never a generated date. Keep ambiguous summaries as unsorted hints.
export function mailDeadline(text: string, source: Deadline['source']): Deadline | undefined {
  const field = source === '摘要提示';
  const hint = text.trim();
  if (!hint || (field && /^(?:无|暂无|未提及|未指定|不适用|未知|无明确截止时间|none|null|n\/a)$/i.test(hint))) return;
  let found: Deadline | undefined;
  for (const match of text.matchAll(dateToken)) {
    const token = match[0];
    const before = text.slice(Math.max(0, match.index! - 32), match.index);
    const after = text.slice(match.index! + token.length, match.index! + token.length + 28);
    const lead = dueBefore.exec(before)?.[0] ?? '';
    const tail = dueAfter.exec(after)?.[0] ?? '';
    if (!field && !lead && !tail) continue;
    if (/\d$/.test(before) || /^(?:\d|:|：\d|[-/]\d|\s*(?:Z\b|UTC|GMT|[AP]M\b|[A-Z]{2,4}T\b|[+-]\d\d|北京时间|美东|美西|至\d|到\d|[~～]))/i.test(after)
      || /(?:UTC|GMT|北京时间|美东|美西)\s*$/i.test(before.slice(0, before.length - lead.length))) continue;
    if (!/^20\d{2}/.test(token)) {
      if (!field && !found) found = { source, text: (lead + token + tail).trim() };
      continue;
    }
    const at = parseToken(token);
    if (at === undefined) continue;
    // A range or two distinct dates must be checked in the original message.
    if (found && found.at !== at) return field ? { text: hint, source } : undefined;
    found = { at, source, text: field ? hint : (lead + token + tail).trim() };
  }
  if (field && (!found || Array.from(text.matchAll(dateToken)).length !== 1)) return { text: hint, source };
  return found;
}

export function mailRows<T extends MailRow>(rows: T[], filter: MailFilter, query: string, now: Date) {
  const term = query.trim().toLowerCase();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const results = rows.flatMap(row => {
    const important = row.importance ? row.importance === 'important' : row.priority;
    if (filter === 'important' && !important) return [];
    if (term && ![row.subject, row.sender, row.summary, row.action, row.deadline].join(' ').toLowerCase().includes(term)) return [];
    const deadline = row.importance === 'promotion' ? undefined :
      mailDeadline(row.subject, '主题') ?? mailDeadline(row.deadline ?? '', '摘要提示');
    if (filter === 'deadline' && (!deadline || row.task?.state === 'done')) return [];
    return [{ row, deadline, important }];
  });
  if (filter === 'deadline') {
    // Sort upcoming dates first, then unparsed clues, then expired dates (newest first).
    const order = (at?: number) => at === undefined ? Infinity : at < today ? -at : at;
    results.sort((a, b) => {
      const x = order(a.deadline?.at), y = order(b.deadline?.at);
      return Number(x < 0) - Number(y < 0) || x - y || Number(b.important) - Number(a.important) || b.row.receivedAt - a.row.receivedAt;
    });
  }
  return results;
}

export function todayReplies(tasks: MailTodo[], now: Date) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  const today = (time: number) => time >= start && time < end;
  return tasks.flatMap(task => {
    if (task.state !== 'pending' || !/(?:回复|答复|回信|回邮|\b(?:reply|respond)\b)/i.test(task.title)
      || /(?:无需|不必|请勿|不用|不需|不要|自动|等待|已|免|禁止).{0,8}(?:回复|答复|回信|回邮)|no[- ]?reply|no reply|do not|don't|please ignore|waiting for|auto[- ]?reply|already replied|no response|no need|not required/i.test(task.title)) return [];
    const deadline = mailDeadline(task.deadline ?? '', '摘要提示') ?? mailDeadline(task.title, '主题');
    const due = deadline?.at !== undefined && today(deadline.at);
    if (!due && !today(task.receivedAt)) return [];
    return [{ task, due }];
  }).sort((a, b) => Number(b.due) - Number(a.due) || b.task.receivedAt - a.task.receivedAt);
}
