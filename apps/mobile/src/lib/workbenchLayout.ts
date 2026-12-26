// Connection, new conversation and attention are fixed outside this preference.
export const workbenchModules = ['running', 'continue', 'usage', 'shortcuts'] as const;
export const workbenchTools = ['todos', 'training', 'mail', 'backup', 'notes'] as const;
export type ModuleId = typeof workbenchModules[number];
export type ToolId = typeof workbenchTools[number];
export type ModuleMode = 'open' | 'collapsed' | 'hidden';
export type WorkbenchModule = { id: ModuleId; mode: ModuleMode };
export type WorkbenchLayout = { modules: WorkbenchModule[]; hiddenTools: ToolId[] };
export const moduleNames: Record<ModuleId, string> = {
  running: '正在运行', continue: '继续任务', usage: '剩余额度', shortcuts: '常用工具',
};
export const toolNames: Record<ToolId, string> = {
  todos: '待办', training: '健身记录', mail: '邮件', backup: '备份与恢复', notes: '备忘录',
};
const storageKey = 'codex.remote.workbench-layout.v1';

export function defaultWorkbenchLayout(): WorkbenchLayout {
  return { modules: workbenchModules.map(id => ({ id, mode: 'open' })), hiddenTools: [] };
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
    return { modules, hiddenTools };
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

export function toggleWorkbenchTool(layout: WorkbenchLayout, id: ToolId): WorkbenchLayout {
  const hidden = layout.hiddenTools;
  return { ...layout, hiddenTools: hidden.includes(id) ? hidden.filter(item => item !== id) : [...hidden, id] };
}
