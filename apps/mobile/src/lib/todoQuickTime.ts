import { localDateTime, localTimestamp } from './mailPriority';

export type TodoTimeSuggestion = { source: string; time: string; defaultTime: boolean };

const digits = '零一二三四五六七八九';
function numberOf(value: string) {
  if (/^\d+$/.test(value)) return Number(value);
  const text = value.replace('两', '二');
  if (text.length === 1 && text !== '十') return digits.indexOf(text);
  const parts = /^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/.exec(text);
  if (!parts) return NaN;
  return (parts[1] ? digits.indexOf(parts[1]) : 1) * 10 + (parts[2] ? digits.indexOf(parts[2]) : 0);
}

const dayPattern = /(?:\d{4}年)?\d{1,2}月\d{1,2}[日号]|\d{4}[-/]\d{1,2}[-/]\d{1,2}|[今明后][天日早晚]|[下本这]?(?:周|星期)[一二三四五六日天]/g;
const periodPattern = /早上|清晨|上午|中午|下午|傍晚|晚上|夜里|凌晨/g;
const clockPattern = /([\d零一二两三四五六七八九十]+)\s*(?:[:：](\d+)|[点时](半|[\d零一二两三四五六七八九十]+分?)?)/g;
const durationPattern = /(?:半|[\d一二两三四五六七八九十]+)\s*(?:个?小时|分钟|天)后/g;
const pad = (value: number) => String(value).padStart(2, '0');

// Suggestions never mutate a title or reminder. Stick to one unambiguous
// phone-local date and time, and label an inferred clock time as a proposal.
export function suggestTodoTime(title: string, now: Date): TodoTimeSuggestion | undefined {
  if (!title || /每天|每周|每月|每个?星期|工作日|每隔|美东|美西|北京时间|时区|UTC|GMT|\b[ap]m\b|[上下]下周|大后天|(?:不|取消|无需|别)提醒/i.test(title)) return;
  const days = [...title.matchAll(dayPattern)];
  // Mask the date without shifting offsets. The last character of 周一 can
  // otherwise be mistaken for part of the hour in 周一九点.
  const clocks = [...title.replace(dayPattern, day => ' '.repeat(day.length)).matchAll(clockPattern)];
  const periods = [...title.matchAll(periodPattern)];
  const durations = [...title.matchAll(durationPattern)];
  if (durations.length) {
    if (durations.length !== 1 || days.length || clocks.length || periods.length) return;
    const match = durations[0];
    const before = title.slice(0, match.index);
    if (/[-.\d+]$/.test(before) || /小时|分钟/.test(before)) return;
    const source = match[0];
    const hours = source.includes('小时');
    const amount = source.startsWith('半') && hours ? .5 : numberOf(source.split(/(?:\s|个|小时|分钟|天)/)[0]);
    if (!Number.isFinite(amount) || amount <= 0) return;
    const target = new Date(now);
    if (source.includes('天')) {
      if (amount > 365) return;
      target.setDate(target.getDate() + amount);
    } else {
      const minutes = amount * (hours ? 60 : 1);
      if (minutes > 7 * 24 * 60) return;
      target.setTime(target.getTime() + minutes * 60_000);
    }
    return { source, time: localDateTime(target), defaultTime: false };
  }
  if (days.length > 1 || clocks.length > 1 || periods.length > 1 || (!days.length && !clocks.length)) return;
  const day = days[0]?.[0] ?? '';
  const clock = clocks[0];
  const tokens = [days[0], periods[0], clock].filter(Boolean);
  let start = tokens[0].index!;
  let end = start;
  for (const token of tokens) {
    if (token.index! < end || !/^[\sT]*$/.test(title.slice(end, token.index))) return;
    end = token.index! + token[0].length;
  }
  const source = title.slice(start, end);
  if (/[\d.周月年:/-]$/.test(title.slice(0, start)) ||
      /^(?:\d|[:：]\d|分|[~～]|[-到至]\s*\d|[aApP][mM])/.test(title.slice(end).trimStart())) return;
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
  if (/^\d/.test(day)) {
    const parts = day.match(/\d+/g)!.map(Number);
    const [year, month, dayNumber] = parts.length === 3 ? parts : [now.getFullYear(), ...parts];
    date.setFullYear(year, month - 1, dayNumber);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== dayNumber) return;
  } else if (day.includes('周') || day.includes('星期')) {
    const weekday = '一二三四五六日'.indexOf(day.at(-1)!.replace('天', '日')) + 1;
    let offset = weekday - (date.getDay() || 7);
    if (day.startsWith('下') || (offset < 0 && !/^[本这]/.test(day))) offset += 7;
    date.setDate(date.getDate() + offset);
  } else if (day) {
    date.setDate(date.getDate() + '今明后'.indexOf(day[0]));
  }
  const period = periods[0]?.[0] ?? (day.endsWith('晚') ? '晚上' : day.endsWith('早') ? '早上' : '');
  if (periods.length && /[早晚]$/.test(day)) return;
  if (!clock && /^(?:[上下早晚中凌清夜傍]|[一二两三四五六七八九十]+[点时])/.test(title.slice(end).trimStart())) return;
  let hour = period === '中午' ? 12 : period === '下午' ? 15 : /傍晚|晚上|夜里/.test(period) ? 19 : 9;
  let minute = 0;
  if (clock) {
    if (/^心/.test(title.slice(end)) && clock[0].endsWith('点')) return;
    if (clock[2] && clock[2].length !== 2) return;
    hour = numberOf(clock[1]);
    minute = clock[3] === '半' ? 30 : numberOf((clock[2] || clock[3] || '0').replace('分', ''));
    if (period) {
      if (hour > 12 || hour < 0) return;
      if (/下午|傍晚|晚上|夜里/.test(period)) {
        if (!hour || hour === 12) return;
        hour += 12;
      } else if (period === '中午') {
        if (hour === 1 || hour === 2) hour += 12;
        else if (hour < 11) return;
      } else if (period === '凌晨' && hour === 12) hour = 0;
    }
  } else if (period === '凌晨') return;
  const time = localDateTime(date).slice(0, 11) + pad(hour) + ':' + pad(minute);
  const timestamp = localTimestamp(time);
  if (!timestamp || timestamp <= now.getTime()) return;
  return { time, source, defaultTime: !clock };
}
