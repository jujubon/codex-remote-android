// Connection, new conversation and attention are fixed outside this preference.
export const workbenchModules = ['running', 'continue', 'usage', 'shortcuts'] as const;
export const workbenchTools = ['todos', 'training', 'mail', 'backup', 'notes'] as const;
export type ModuleId = typeof workbenchModules[number];
export type ToolId = typeof workbenchTools[number];
export type ModuleMode = 'open' | 'collapsed' | 'hidden';
export type WorkbenchModule = { id: ModuleId; mode: ModuleMode };
export type WorkbenchLayout = { quotaLayout?: 'stack' | 'reverse'; modules: WorkbenchModule[]; toolOrder: ToolId[]; hiddenTools: ToolId[] };
export type ToolAvailability = { mail: boolean; notes: boolean };
export const moduleNames: Record<ModuleId, string> = {
  running: '正在运行', continue: '继续任务', usage: '剩余额度', shortcuts: '常用工具',
};
export const toolNames: Record<ToolId, string> = {
  todos: '待办', training: '健身记录', mail: '邮件', backup: '备份与恢复', notes: '备忘录',
};
const storageKey = 'codex.remote.workbench-layout.v1';

export function defaultWorkbenchLayout(): WorkbenchLayout {
  return { modules: workbenchModules.map(id => ({ id, mode: 'open' })), toolOrder: [...workbenchTools], hiddenTools: [] };
}

export function parseWorkbenchLayout(raw: string | null): WorkbenchLayout {
  if (!raw) return defaultWorkbenchLayout();
  try {
    const data = JSON.parse(raw);
    if (!Array.isArray(data?.modules)) return defaultWorkbenchLayout();
    const modules: WorkbenchModule[] = [];
    const remaining = new Set<ModuleId>(workbenchModules);
    for (const item of data.modules) {
      if (!remaining.delete(item?.id)) continue;
      modules.push({ id: item.id, mode: item.mode === 'hidden' || item.mode === 'collapsed' ? item.mode : 'open' });
    }
    for (const id of remaining) modules.push({ id, mode: 'open' });
    const hiddenTools = workbenchTools.filter(id => Array.isArray(data.hiddenTools) && data.hiddenTools.includes(id));
    // The v1 preference originally stored only visibility. Fill missing entries in the original order.
    const toolOrder: ToolId[] = [];
    const missingTools = new Set<ToolId>(workbenchTools);
    if (Array.isArray(data.toolOrder)) {
      for (const id of data.toolOrder) if (missingTools.delete(id)) toolOrder.push(id);
    }
    toolOrder.push(...missingTools);
    const quotaLayout = data.quotaLayout;
    return { modules, toolOrder, hiddenTools,
      ...(quotaLayout === 'stack' || quotaLayout === 'reverse' ? { quotaLayout } : {}) };
  } catch { return defaultWorkbenchLayout(); }
}

export function readWorkbenchLayout() {
  try { return parseWorkbenchLayout(localStorage.getItem(storageKey)); }
  catch { return defaultWorkbenchLayout(); }
}

export function writeWorkbenchLayout(layout: WorkbenchLayout) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(layout));
    return true;
  } catch { return false; }
}

export function moveModule(layout: WorkbenchLayout, id: ModuleId, step: -1 | 1) {
  const modules = layout.modules.slice();
  const index = modules.findIndex(module => module.id === id);
  const next = index + step;
  if (index < 0 || next < 0 || next >= modules.length) return layout;
  [modules[index], modules[next]] = [modules[next]!, modules[index]!];
  return { ...layout, modules };
}

export function setModuleMode(layout: WorkbenchLayout, id: ModuleId, mode: ModuleMode): WorkbenchLayout {
  return { ...layout, modules: layout.modules.map(module => module.id === id ? { id, mode } : module) };
}

export function availableWorkbenchTools(layout: WorkbenchLayout, { mail, notes }: ToolAvailability) {
  return layout.toolOrder.filter(id => {
    if (id === 'mail') return mail;
    if (id === 'notes' || id === 'backup') return notes;
    return true;
  });
}

export function moveWorkbenchTool(layout: WorkbenchLayout, id: ToolId, step: -1 | 1, availability: ToolAvailability) {
  // Skip tools unavailable in this session without moving or losing their saved slots.
  const tools = availableWorkbenchTools(layout, availability);
  const index = tools.indexOf(id);
  const neighbor = tools[index + step];
  if (index < 0 || !neighbor) return layout;
  const toolOrder = layout.toolOrder.slice();
  const from = toolOrder.indexOf(id);
  const to = toolOrder.indexOf(neighbor);
  toolOrder[from] = neighbor;
  toolOrder[to] = id;
  return { ...layout, toolOrder };
}

export function toggleWorkbenchTool(layout: WorkbenchLayout, id: ToolId): WorkbenchLayout {
  const hidden = layout.hiddenTools;
  return { ...layout, hiddenTools: hidden.includes(id) ? hidden.filter(item => item !== id) : [...hidden, id] };
}

// Reuse the arrow moves so device-specific hidden slots survive drag reordering.
export function reorderWorkbench(layout: WorkbenchLayout, kind: 'modules' | 'tools', from: number, to: number,
  availability: ToolAvailability) {
  const modules = kind === 'modules';
  const tools = availableWorkbenchTools(layout, availability);
  const size = modules ? layout.modules.length : tools.length;
  if (![from, to].every(index => Number.isInteger(index) && index >= 0 && index < size)) return layout;
  const step = from < to ? 1 : -1;
  let result = layout;
  for (let i = from; i !== to; i += step) {
    result = modules ? moveModule(result, layout.modules[from]!.id, step)
      : moveWorkbenchTool(result, tools[from]!, step, availability);
  }
  return result;
}
