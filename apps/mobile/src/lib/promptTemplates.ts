export type PromptTemplate = { id: string; title: string; text: string };
export const reviewPrompts = [
  { id: 'review', title: '独立复核', text: '请独立复核以下选段，指出需要核实的假设、遗漏和可能的错误。' },
  { id: 'code', title: '代码审查', text: '请审查以下代码或方案。按风险列出问题、触发条件和能验证修复的最小测试。只给建议，不执行命令。' },
  { id: 'paper', title: '科研复核', text: '请作为独立审稿人检查以下材料。区分实验事实与推断，找出对照不足、可能的数据泄漏和替代解释，给出优先验证项。' },
  { id: 'plan', title: '拆解任务', text: '请根据下面的目标，列出可执行步骤、依赖条件和每步的验收方法。' },
];
const key = 'rovedock.prompts.v1';
type Store = Pick<Storage, 'getItem' | 'setItem'>;
function parse(store: Store) {
  const list: unknown = JSON.parse(store.getItem(key) ?? '[]');
  if (!Array.isArray(list) || !list.every(row => row && typeof row.id === 'string' && row.id.startsWith('local:')
    && typeof row.title === 'string' && typeof row.text === 'string')) throw new Error('常用指令读取失败，原记录已保留。');
  return list as PromptTemplate[];
}

export function customPrompts(store?: Store): PromptTemplate[] {
  try { return parse(store ?? localStorage); } catch { return []; }
}

export function savePrompt(input: PromptTemplate, remove = false, store: Store = localStorage) {
  const existing = parse(store);
  const { id } = input;
  const title = input.title.trim(), text = input.text.trim();
  if (!id.startsWith('local:') || !title || title.length > 40 || !text || text.length > 3000)
    throw new Error('请检查名称和指令长度。');
  const next = existing.filter(t => t.id !== id);
  if (!remove) next.unshift({ id, title, text });
  if (next.length > 60) throw new Error('最多保存 60 条自定义指令。');
  store.setItem(key, JSON.stringify(next));
  return next;
}

export function appendPrompt(value: string, prompt: string, limit = 4000) {
  const result = value + (value && !value.endsWith('\n') ? '\n' : '') + prompt;
  return result.length <= limit ? result : undefined;
}

// Mask common paths in the editable handoff preview. Do not alter the original message.
export function reviewSelection(text: string) {
  return text.replace(/(?:file:\/\/\/|(?<![\w])[A-Za-z]:[\\/]|\\\\[^\\\s]+\\|(?<![\w/])\/(?:Users|home|mnt|var|tmp|private|storage|sdcard|data|root)\/)[^\r\n，。；、！？"'<>|\x60]+/gi, '〔本地路径已隐藏〕');
}
