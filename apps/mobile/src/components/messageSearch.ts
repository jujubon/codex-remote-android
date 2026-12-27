import type { RemoteMessage } from '../types/protocol';
import { heartbeatSummary } from '../lib/heartbeat';
import { stripDesktopDirectives } from './Markdown';

export const messageFilters = { all: '全部', timeline: '时间轴', user: '我发的', assistant: '助手', file: '文件', failed: '失败', saved: '收藏' };
export type MessageFilter = keyof typeof messageFilters;

export function messageText(message: RemoteMessage) {
  if (message.role !== 'assistant') return message.content;
  return stripDesktopDirectives(heartbeatSummary(message.content, message.status === 'streaming')?.text ?? message.content);
}

function answer(message: RemoteMessage) {
  return message.role === 'assistant' && message.status === 'complete' && message.itemType !== 'stopped' &&
    (!message.assistantPhase || message.assistantPhase === 'final_answer') && !!message.content.trim();
}

export function messageAnchors(messages: readonly RemoteMessage[], beforeId?: string) {
  const at = beforeId ? messages.findIndex(m => m.id === beforeId) : -1;
  let user: string | undefined;
  let reply: string | undefined;
  for (let i = (at < 0 ? messages.length : at) - 1; i >= 0 && (!user || !reply); --i) {
    const m = messages[i];
    if (m.role === 'user') user ??= m.id;
    else if (answer(m)) reply ??= m.id;
  }
  return { user, reply };
}

function hasFile(message: RemoteMessage) {
  return !!message.attachments?.length || message.toolName === '文件修改' || message.toolName === '本轮 Diff'
    || /file|diff|patch/i.test(message.itemType ?? '') || /^diff --git /m.test(message.content)
    || /!?\[[^\]]*\]\((?:<?\/?[a-z]:[\\/]|<*\/(?!\/)|file:\/\/)/i.test(message.content);
}

export function searchMessages(messages: readonly RemoteMessage[], query: string, filter: MessageFilter, saved: ReadonlySet<string>) {
  const term = query.trim().toLowerCase();
  const results: { message: RemoteMessage; preview: string; match: string }[] = [];
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (filter === 'timeline' && message.role !== 'user' && !answer(message) && message.status !== 'failed') continue;
    if ((filter === 'saved' && !saved.has(message.id)) || (filter === 'failed' && message.status !== 'failed')
      || (filter === 'file' && !hasFile(message)) || ((filter === 'user' || filter === 'assistant') && message.role !== filter)) continue;
    const parts = [message.toolName, ...(message.attachments?.map(file => file.name) ?? []), messageText(message)];
    const content = parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    const position = term ? content.toLowerCase().indexOf(term) : 0;
    if (position < 0) continue;
    const start = Math.max(0, position - 32);
    const end = Math.min(content.length, position + 96);
    results.push({
      message, preview: (start ? '…' : '') + content.slice(start, end) + (end < content.length ? '…' : ''),
      match: content.slice(position, Math.min(end, position + term.length)),
    });
  }
  return results;
}

const reviewPrefix = '请独立复核以下选段，指出需要核实的假设、遗漏和可能的错误。\n\n';
export const reviewLimit = 4000 - reviewPrefix.length;
export function reviewDraft(excerpt: string, instruction = reviewPrefix) {
  const text = excerpt.trim();
  const prefix = instruction.trim();
  const draft = prefix + '\n\n' + text;
  return !text || !prefix || draft.length > 4000 ? '' : draft;
}
