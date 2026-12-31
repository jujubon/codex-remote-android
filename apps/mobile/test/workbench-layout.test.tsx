import { afterEach, expect, test, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  availableWorkbenchTools, defaultWorkbenchLayout, moveModule, moveWorkbenchTool, parseWorkbenchLayout, readWorkbenchLayout,
  setModuleMode, toggleWorkbenchTool, workbenchModules, workbenchTools, writeWorkbenchLayout,
} from '../src/lib/workbenchLayout';
import { WorkbenchScreen } from '../src/components/WorkbenchScreen';

afterEach(() => vi.unstubAllGlobals());

const full = { mail: true, notes: true };
const limited = { mail: false, notes: false };

test('repairs malformed preferences, deduplicates known modules and appends missing modules', () => {
  for (const value of [null, '{', 'false', '{"modules":null}']) {
    expect(parseWorkbenchLayout(value)).toEqual(defaultWorkbenchLayout());
  }
  const repaired = parseWorkbenchLayout(JSON.stringify({
    modules: [null, { id: 'attention', mode: 'hidden' }, { id: 'usage', mode: 'collapsed' },
      { id: 'usage', mode: 'hidden' }, { id: 'continue', mode: 'other' }],
    hiddenTools: ['mail', 'connection', 'mail', '__proto__'],
  }));
  expect(repaired.modules.map(item => item.id)).toEqual(['usage', 'continue', 'running', 'shortcuts']);
  expect(repaired.modules.map(item => item.mode)).toEqual(['collapsed', 'open', 'open', 'open']);
  expect(repaired.hiddenTools).toEqual(['mail']);
  expect(repaired.toolOrder).toEqual(workbenchTools);
});

test('moves whole modules, retains their mode, saves locally and restores defaults', () => {
  const memory = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (id: string) => memory.get(id), setItem: (id: string, value: string) => memory.set(id, value) });
  const layout = defaultWorkbenchLayout();
  expect(moveModule(layout, 'running', -1)).toBe(layout);
  expect(moveModule(layout, 'shortcuts', 1)).toBe(layout);
  const moved = moveModule(setModuleMode(layout, 'usage', 'collapsed'), 'usage', -1);
  expect(moved.modules[1]).toEqual({ id: 'usage', mode: 'collapsed' });
  expect(layout.modules.map(item => item.id)).toEqual(workbenchModules);
  const sorted = moveWorkbenchTool(moved, 'notes', -1, full);
  const custom = toggleWorkbenchTool(sorted, 'backup');
  expect(writeWorkbenchLayout(custom)).toBe(true);
  expect(readWorkbenchLayout()).toEqual(custom);
  expect(toggleWorkbenchTool(custom, 'backup')).toEqual(sorted);
  writeWorkbenchLayout(defaultWorkbenchLayout());
  expect(readWorkbenchLayout()).toEqual(layout);
});

test('storage unavailability preserves a usable default and exposes failed writes', () => {
  vi.stubGlobal('localStorage', { getItem: () => { throw Error('blocked'); }, setItem: () => { throw Error('full'); } });
  expect(readWorkbenchLayout()).toEqual(defaultWorkbenchLayout());
  expect(writeWorkbenchLayout(defaultWorkbenchLayout())).toBe(false);
});

function render(layout = defaultWorkbenchLayout(), canCreate = true, availability = full,
  overrides: Partial<ComponentProps<typeof WorkbenchScreen>> = {}) {
  vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(layout) });
  const noop = () => {};
  return renderToStaticMarkup(<WorkbenchScreen phase="connected" detail="" threads={[]} attention={{}}
    mailTasks={[{ id: 'fake', title: '审批样例', state: 'pending', mailbox: 'qq', receivedAt: 1 }]}
    quotas={{ codex: { panel: null }, antigravity: { panel: null } }} canCreate={canCreate} codexReady
    scrollPosition={{ current: 0 }} onConnection={noop} onNew={noop} onSettings={noop} onReconnect={noop}
    onThread={noop} onCopilot={noop} onAssistant={noop} onTraining={noop} onMail={availability.mail ? noop : undefined} onTodos={noop} onNotes={availability.notes ? noop : undefined} {...overrides} />);
}

test('even a fully hidden layout retains signposts, new conversation, actions and recovery entry', () => {
  const layout = workbenchModules.reduce((current, id) => setModuleMode(current, id, 'hidden'), defaultWorkbenchLayout());
  const html = render(layout);
  for (const text of ['电脑已连接', '待你处理', '审批样例', '新对话', '自定义工作台布局']) expect(html).toContain(text);
  expect(html).not.toContain('dock-module-toggle');
});

test('workbench opens the new conversation dialog from a single button and respects creation permissions', () => {
  const html = render();
  const buttons = html.match(/<button class="primary-button dock-new"[^>]*>.*?<\/button>/g);
  expect(buttons).toHaveLength(1);
  expect(buttons?.[0]).toContain('aria-haspopup="dialog"');
  expect(buttons?.[0]).toContain('</svg>新对话</button>');
  expect(buttons?.[0]).not.toContain('disabled');
  expect(html).not.toContain('新对话使用的助手');
  expect(render(defaultWorkbenchLayout(), false)).toMatch(/<button class="primary-button dock-new"[^>]*disabled/);
});

test('v1 preferences keep the original order, invalid or incomplete tool IDs are repaired', () => {
  const v1 = { modules: [{ id: 'usage', mode: 'hidden' }], hiddenTools: ['training'] };
  const layout = parseWorkbenchLayout(JSON.stringify(v1));
  expect(layout.toolOrder).toEqual(['todos', 'training', 'mail', 'backup', 'notes']);
  expect(layout.hiddenTools).toEqual(['training']);
  expect(layout.modules[0]).toEqual({ id: 'usage', mode: 'hidden' });
  const repaired = parseWorkbenchLayout(JSON.stringify({ ...v1, toolOrder: ['notes', null, 'notes', 'bad', 'mail', '__proto__'] }));
  expect(repaired.toolOrder).toEqual(['notes', 'mail', 'todos', 'training', 'backup']);
  expect(parseWorkbenchLayout(JSON.stringify({ ...v1, toolOrder: 'mail' }))).toEqual(layout);
});

test('moving a tool skips unavailable slots without losing them or exposing them on a limited device', () => {
  const layout = parseWorkbenchLayout(JSON.stringify({ modules: [], toolOrder: ['training', 'notes', 'mail', 'todos', 'backup'] }));
  expect(availableWorkbenchTools(layout, limited)).toEqual(['training', 'todos']);
  expect(moveWorkbenchTool(layout, 'training', -1, limited)).toBe(layout);
  expect(moveWorkbenchTool(layout, 'todos', 1, limited)).toBe(layout);
  expect(moveWorkbenchTool(layout, 'notes', 1, limited)).toBe(layout);
  const next = moveWorkbenchTool(layout, 'todos', -1, limited);
  expect(availableWorkbenchTools(next, full)).toEqual(['todos', 'notes', 'mail', 'training', 'backup']);
  expect(availableWorkbenchTools(next, { mail: true, notes: false })).toEqual(['todos', 'mail', 'training']);
  expect(availableWorkbenchTools(next, { mail: false, notes: true })).toEqual(['todos', 'notes', 'training', 'backup']);
  expect(layout.toolOrder[0]).toBe('training');
  const html = render(next, true, limited).split('id="dock-shortcuts-content"')[1]!;
  expect(html).not.toContain('备忘录');
  expect(html).not.toContain('备份与恢复');
  expect(html).not.toContain('<strong>邮件</strong>');
});

test('screen follows saved tool order and preserves hidden items in place when re-enabled', () => {
  const custom = moveWorkbenchTool(defaultWorkbenchLayout(), 'mail', -1, full);
  const hidden = toggleWorkbenchTool(custom, 'mail');
  expect(render(hidden)).not.toContain('<strong>邮件</strong>');
  const html = render(toggleWorkbenchTool(hidden, 'mail'));
  expect(html.indexOf('<strong>邮件</strong>')).toBeGreaterThan(html.indexOf('<strong>待办</strong>'));
  expect(html.indexOf('<strong>邮件</strong>')).toBeLessThan(html.indexOf('健身记录'));
  const empty = toggleWorkbenchTool(toggleWorkbenchTool(custom, 'todos'), 'training');
  expect(render(empty, true, limited)).toContain('选择常用工具');
  expect(render(custom)).not.toContain('选择常用工具');
});

test('module order follows DOM focus order and collapsed panels become inert', () => {
  const html = render(toggleWorkbenchTool(moveModule(setModuleMode(defaultWorkbenchLayout(), 'usage', 'collapsed'), 'usage', -1), 'backup'));
  expect(html.indexOf('id="dock-usage"')).toBeLessThan(html.indexOf('id="dock-continue"'));
  expect(html).toMatch(/aria-controls="dock-usage-content" aria-expanded="false"/);
  expect(html).toMatch(/id="dock-usage-content" inert=""/);
  expect(html).not.toContain('备份与恢复');
  expect(html).toContain('备忘录');
});

test('the original continue section keeps the conversation link in its saved position', () => {
  const layout = defaultWorkbenchLayout();
  const threads = [{ id: 'a', title: '正在整理数据', preview: '', updatedAt: Date.now(), state: 'running' as const,
    unread: 0, cwd: 'project', modelProvider: 'test', parentThreadId: null, agentNickname: null, agentRole: null, source: null }];
  for (const visible of [layout, setModuleMode(layout, 'running', 'collapsed'), setModuleMode(layout, 'running', 'hidden')]) {
    const html = render(visible, true, full, { threads });
    expect(html.match(/全部对话/g)).toHaveLength(1);
    expect(html).toContain('dock-continue-content');
    expect(html.indexOf('id="dock-continue"')).toBeLessThan(html.indexOf('全部对话'));
    expect(html).toContain('继续任务');
  }
  expect(render(setModuleMode(layout, 'continue', 'hidden'), true, full, { threads })).not.toContain('全部对话');
  expect(render(layout, true, full, { threads: [{ ...threads[0]!, state: 'idle' }] })).toContain('dock-continue-content');
});

test('quota cards stay separate and keep timestamps on each available limit', () => {
  const now = Math.floor(Date.now() / 60000) * 60000;
  const codex = { panel: null, checkedAt: now };
  const snapshot = (checkedAt: number) => render(undefined, true, full,
    { quotas: { codex, antigravity: { panel: null, checkedAt } } });
  const sameMinute = snapshot(now + 1);
  expect(sameMinute).toContain('class="dock-quota-grid"');
  expect(sameMinute.match(/class="dock-quota-card"/g)).toHaveLength(2);
  expect(sameMinute.match(/class="dock-checked"/g)).toHaveLength(3);
  expect(snapshot(0).match(/class="dock-checked"/g)).toHaveLength(2);
  expect(render(undefined, true, full, { phase: 'offline', quotas: { codex, antigravity: { panel: null } } })).not.toContain('class="dock-checked"');
  expect(snapshot(now - 60000).match(/class="dock-checked"/g)).toHaveLength(3);
  expect(snapshot(now - 360000)).toContain('待刷新');
});

test('a connecting workbench reserves the Copilot row without enabling it or showing prior data', () => {
  const stale = { panel: null, percent: 73, checkedAt: Date.now() };
  const quotas = { codex: stale, antigravity: stale, copilot: { ...stale, disabled: true } };
  for (const phase of ['connecting', 'reconnecting', 'offline'] as const) {
    const html = render(undefined, false, full, { phase, quotas });
    expect(html.match(/class="dock-quota-button"/g)).toHaveLength(4);
    expect(html).toMatch(/disabled=""[^>]*aria-label="Copilot，暂时无法读取"/);
    expect(html.match(/class="dock-check-space"/g)).toHaveLength(4);
    expect(html).not.toMatch(/73%|dock-checked|scaleX\(0.73/);
  }
});

test('the two provider readings fill the same rows together, keeping zero and unlimited distinct', () => {
  const now = Date.now();
  const codex = { panel: null, percent: 42, checkedAt: now };
  const antigravity = { panel: null, percent: 0, checkedAt: now };
  const copilot = { panel: null, unlimited: true, checkedAt: now };
  for (const loading of ['antigravity', 'copilot'] as const) {
    const html = render(undefined, true, full, { quotas: {
      codex, antigravity: { ...antigravity, pending: loading === 'antigravity' },
      copilot: { ...copilot, pending: loading === 'copilot' },
    } });
    expect(html).toContain('42%');
    expect(html.match(/aria-busy="true" aria-label="(?:Copilot|Antigravity)，正在读取额度"/g)).toHaveLength(2);
    expect(html).not.toMatch(/>0%<|不限额/);
    expect(html.match(/class="dock-checked"/g)).toHaveLength(2);
  }
  const loaded = render(undefined, true, full, { quotas: { codex, antigravity, copilot } });
  expect(loaded).toContain('>0%<');
  expect(loaded).toContain('>不限额<');
  expect(loaded.match(/class="dock-checked"/g)).toHaveLength(4);
  const unavailable = render(undefined, true, full, { quotas: { codex, antigravity } });
  expect(unavailable).not.toContain('aria-label="Copilot，');
  expect(unavailable).toContain('>0%<');
});
