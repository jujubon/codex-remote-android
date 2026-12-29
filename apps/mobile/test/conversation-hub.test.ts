import { describe, expect, it } from 'vitest';
import { attentionRank, emptyHub, filterHub, hubItems, runSummary } from '../src/lib/conversationHub';
import type { RemoteThread, RemoteMessage } from '../src/types/protocol';

const now = new Date(2026, 11, 14, 10, 0).getTime();
const thread = (id: string, other: Partial<RemoteThread> = {}) => ({
  id, assistant: 'codex', title: '新对话', preview: '', updatedAt: now / 1000, state: 'idle',
  projectLabel: '重名项目', projectId: 'a', cwd: 'D:/first', ...other,
}) as RemoteThread;
const conversations = hubItems([
  thread('same'), thread('second', { cwd: 'D:/second', updatedAt: now - 86400000 }),
  thread('a', { assistant: 'antigravity', state: 'waiting_input' }),
  thread('child', { parentThreadId: 'same' }),
], {}, [{ id: 'same', title: '脚本', project: '重名项目', state: 'running', updatedAt: now + 5000 }], true);

describe('all conversations', () => {
  it('sorts both time formats, respects assistant boundaries, multi-root projects and local dates', () => {
    expect(conversations.map(c => c.assistant)).toEqual(['copilot', 'codex', 'antigravity', 'codex']);
    expect(new Set(conversations.map(c => c.projectKey)).size).toBe(3);
    const view = { ...emptyHub(), project: conversations[1]!.projectKey };
    expect(filterHub(conversations, view, {}, [], now).map(t => t.id)).toEqual(['same', 'second']);
    expect(filterHub(conversations, { ...view, period: 1 }, {}, [], now).map(t => t.id)).toEqual(['same']);
    expect(filterHub(conversations, { ...emptyHub(), filter: 'attention' }, {}, [], now)[0]?.id).toBe('a');
    expect(filterHub(conversations, { ...emptyHub(), filter: 'running' }, {}, [], now)[0]?.assistant).toBe('copilot');
  });
  it('searches only loaded visible chat text and navigates to the newest matching message', () => {
    const message = (id: string, threadId: string, role = 'user') => ({ id, content: '验证有效', threadId, role }) as RemoteMessage;
    const loaded = { same: [message('1', 'same'), message('2', 'same'), message('3','unrelated'), message('4','same','tool')],
      hidden: [message('5','hidden')] };
    const result = filterHub(conversations, { ...emptyHub(), query: '验证' }, loaded, [], now);
    const duplicate = conversations.map(t => t.assistant === 'codex' && t.id === 'same' ? { ...t, title: '验证' } : t);
    expect(filterHub(duplicate, { ...emptyHub(), query: '验证' }, loaded, [], now)[0]?.messageId).toBe('2');
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ assistant: 'codex', messageId: '2', excerpt: '验证有效' });
  });
  it('shows multiple saved positions, ignores hidden chats and never merges duplicate IDs across assistants', () => {
    const saved = ['a','b','c'].map((messageId,i) => ({ threadId: i === 1 ? 'removed' : 'same',
      assistant: 'codex' as const, messageId, savedAt: now + i }));
    const result = filterHub(conversations, { ...emptyHub(), filter: 'saved' }, {}, saved, now);
    expect(result.map(t => t.messageId)).toEqual(['c','a']);
    expect(result.every(t => t.assistant === 'codex')).toBe(true);
  });
  it('keeps actionable requests above old failures, and never suggests control while offline', () => {
    expect(attentionRank(thread('a'), { kind: 'input', handling: 'phone' })).toBeLessThan(attentionRank(thread('f', { state: 'error' })));
    const t = thread('a', { currentTurnStartedAt: now / 1000 - 300, sharedTurnId: 'shared' });
    expect(runSummary(t, now, true)).toEqual({ control: '桌面共享', label: '已运行 5 分钟 · 刚刚更新' });
    expect(runSummary({ ...t, sharedDetached: true }, now, true).control).toBe('原窗口已断开');
    expect(runSummary(t, now, false).control).toBe('待核验');
    expect(runSummary(t, now, false).label).not.toContain('已运行');
  });
});
