import type { RemoteThread, RemoteMessage } from '../types/protocol';
import type { CopilotOverview } from '../components/CopilotScreen';
import type { AssistantPage } from '../components/AssistantSwitcher';
import type { AttentionTarget } from './attention';

export type HubFilter = 'all' | 'running' | 'attention' | 'saved';
export type HubPosition = {
  pinnedOnly?: boolean; sort?: 'priority' | 'duration' | 'recent'; reason?: string;
  task?: 'pending' | 'active' | 'completed' | 'issue' | 'later' | 'star';
  query: string; assistant: AssistantPage | 'all'; filter: HubFilter;
  project: string; period: number; scroll: number; visible: number;
};
export const emptyHub = (): HubPosition => ({
  query: '', assistant: 'all', filter: 'all', project: '', period: 0, scroll: 0, visible: 40,
});
export type HubItem = {
  id: string; assistant: AssistantPage; title: string; detail: string; at: number;
  unread?: number; startedAt?: number; completedAt?: number; reason?: string;
  project: string; projectKey: string; running: boolean; waiting: boolean; issue?: boolean; status: string;
};
type Bookmark = { assistant: AssistantPage; threadId: string; messageId: string; savedAt: number };
export type HubResult = HubItem & { messageId?: string; excerpt?: string };
export const assistantNames = { codex: 'Codex', antigravity: 'Antigravity', copilot: 'Copilot' };
export const epochMs = (v: number) => v < 1e12 ? v * 1000 : v;

export function elapsed(at: number, now: number) {
  const mins = Math.max(0, Math.floor((now - epochMs(at)) / 60_000));
  if (!mins) return '不到 1 分钟';
  if (mins < 60) return mins + ' 分钟';
  if (mins < 1440) return Math.floor(mins / 60) + ' 小时' + (mins % 60 ? ' ' + mins % 60 + ' 分钟' : '');
  return Math.floor(mins / 1440) + ' 天';
}

export function runSummary(thread: RemoteThread, now: number, connected: boolean) {
  const control = !connected ? '待核验' : thread.sharedTurnId ? (thread.sharedDetached ? '原窗口已断开' : '桌面共享')
    : thread.mobileManaged ? '手机托管' : thread.assistant === 'antigravity' ? '运行中' : '桌面运行';
  const started = thread.currentTurnStartedAt;
  const time = connected && started && started > 0 ? '已运行 ' + elapsed(started, now) : '';
  const recent = thread.updatedAt > 0 && epochMs(thread.updatedAt) <= now
    ? now - epochMs(thread.updatedAt) < 60_000 ? '刚刚更新' : elapsed(thread.updatedAt, now) + '前更新' : '';
  return { control, label: [time, recent].filter(Boolean).join(' · ') };
}

export function attentionRank(t: RemoteThread, a?: AttentionTarget) {
  if (a && (a.kind === 'approval' || a.kind === 'input')) return a.handling === 'phone' ? 0 : 1;
  if (t.state === 'waiting_input' || t.state === 'waiting_approval') return 1;
  return a?.kind === 'queue' ? 2 : 3;
}

export function hubProject(t: RemoteThread) {
    const assistant = t.assistant ?? 'codex';
    const root = t.projectRoot || t.cwd || '';
    const project = t.projectless ? '' : t.projectLabel || root.split(/[\\/]/).filter(Boolean).at(-1) || '';
    return { project: project || '无项目',
      projectKey: JSON.stringify([assistant, t.projectless ? null : t.projectId || root.toLowerCase() || null]),
    };
}

export function hubItems(threads: RemoteThread[], attention: Record<string, AttentionTarget>,
  copilot: CopilotOverview['threads'], connected: boolean): HubItem[] {
  const list: HubItem[] = threads.filter(t => !t.parentThreadId || attention[t.id]).map(t => {
    const assistant = t.assistant ?? 'codex';
    const target = attention[t.id];
    const status = target?.kind === 'input' || t.state === 'waiting_input' ? '待回复'
      : target?.kind === 'approval' || t.state === 'waiting_approval' ? '待审批' : target?.kind === 'queue' ? '待处理'
      : t.state === 'error' ? '执行异常' : t.state === 'quota_limited' ? '额度受限' : '';
    const running = t.state === 'running';
    return { assistant, id: t.id, title: t.title.trim() || t.preview.trim().slice(0, 100) || '未命名对话',
      unread: t.unread, detail: t.preview, at: epochMs(t.updatedAt), ...hubProject(t),
      startedAt: t.currentTurnStartedAt ? epochMs(t.currentTurnStartedAt) : undefined,
      reason: t.state === 'quota_limited' ? '额度受限' : undefined,
      running, waiting: Boolean(status),
      issue: !target && (t.state === 'error' || t.state === 'quota_limited'), status: status || (running ? connected ? '进行中' : '待核验' : '') };
  });
  for (const t of copilot ?? []) {
    list.push({ assistant: 'copilot', id: t.id, title: t.title || '未命名对话', detail: '', at: epochMs(t.updatedAt),
      project: t.project || '无项目', projectKey: JSON.stringify(['copilot', t.project || null]),
      startedAt: t.startedAt ? epochMs(t.startedAt) : undefined,
      completedAt: t.state === 'completed' && !t.saveFailed ? epochMs(t.updatedAt) : undefined,
      running: t.state === 'running', waiting: t.state === 'failed' || !!t.saveFailed, issue: t.state === 'failed' || !!t.saveFailed,
      reason: t.saveFailed ? '未保存' : t.state === 'failed' ? '回复失败' : undefined,
      status: t.state === 'running' ? connected ? '回复中' : '待核验' : t.saveFailed ? '未保存' : t.state === 'failed' ? '回复失败' : '' });
  }
  return list.sort((a, b) => b.at - a.at);
}

function excerpt(content: string, query: string) {
  const at = query ? content.toLowerCase().indexOf(query) : 0;
  if (at < 0) return;
  const offset = Math.max(0, at - 12);
  return (offset ? '…' : '') + content.slice(offset, offset + 96).replace(/\s+/g, ' ');
}

type HubSearch = Omit<HubPosition, 'visible' | 'scroll'>;
export function filterHub(items: HubItem[], position: HubSearch, messages: Record<string, RemoteMessage[]>,
  saved: Bookmark[], now: number): HubResult[] {
  const { assistant, project, period, filter } = position;
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (period) start.setDate(start.getDate() - period + 1);
  const q = position.query.trim().toLowerCase();
  const results: HubResult[] = [];
  const savedByThread = new Map<string, Bookmark[]>();
  if (filter === 'saved') for (const bookmark of saved) {
    if (period && bookmark.savedAt < start.getTime()) continue;
    const key = bookmark.assistant + ':' + bookmark.threadId;
    const group = savedByThread.get(key);
    if (group) group.push(bookmark);
    else savedByThread.set(key, [bookmark]);
  }
  for (const t of items) {
    if (assistant !== 'all' && t.assistant !== assistant || project && t.projectKey !== project ||
        filter === 'running' && !t.running || filter === 'attention' && !t.waiting) continue;
    const bookmarks = filter === 'saved' ? savedByThread.get(t.assistant + ':' + t.id) : undefined;
    if (filter === 'saved' ? !bookmarks : period && t.at < start.getTime()) continue;
    if (!q && !bookmarks) { results.push(t); continue; }
    const labelMatch = !q || [t.title, t.project, assistantNames[t.assistant]].some(v => v.toLowerCase().includes(q));
    const rows = t.assistant === 'copilot' ? [] : messages[t.id] ?? [];
    if (bookmarks) {
      const byId = new Map<string, RemoteMessage>();
      for (const row of rows) if (row.threadId === t.id && !byId.has(row.id)) byId.set(row.id, row);
      for (const bookmark of bookmarks) {
        const message = byId.get(bookmark.messageId);
        const text = message && excerpt(message.content, labelMatch ? '' : q);
        if (labelMatch || text) results.push({ ...t, at: bookmark.savedAt, messageId: bookmark.messageId, excerpt: text || '打开原对话查看收藏位置' });
      }
      continue;
    }
    let hit: HubResult | undefined;
    for (let i = rows.length - 1; i >= 0; --i) {
      const msg = rows[i]!;
      if (msg.threadId !== t.id || (msg.role !== 'user' && msg.role !== 'assistant')) continue;
      const text = excerpt(msg.content, q);
      if (text) { hit = { ...t, messageId: msg.id, excerpt: text }; break; }
    }
    if (hit) results.push(hit);
    else if (labelMatch) results.push(t);
    else {
      const text = excerpt(t.detail, q);
      if (text) results.push({ ...t, excerpt: text });
    }
  }
  return filter === 'saved' ? results.sort((a, b) => b.at - a.at) : results;
}
