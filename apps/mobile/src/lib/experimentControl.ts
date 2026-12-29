import type { ExperimentInventory, ExperimentItem, ExperimentOperation, ExperimentRequest, ExperimentSource } from '@codex-mobile/protocol';

export const origins = { local: '本机', remote: '远端', fleet: '调度' };
export const labels = { pause: '暂停实验', resume: '继续实验', hold: '暂停后续', allow: '允许后续', end: '结束实验' };
export const effects = {
  pause: '到达安全点后暂停这次运行，保留原进程。不会停止对话。',
  resume: '复核安全点后在原进程继续计算。后续实验组仍按原设置执行。',
  hold: '启动下一组前暂停等待。不会改变当前实验的运行或暂停状态。',
  allow: '允许原进程启动后续组。若正在等待，下一组可立即开始。已暂停的当前实验仍需单独继续。',
  end: '到达安全点后结束这次运行和它的后续组。无法在这里重新启动。不会结束对话或其他实验。',
};

export type Selection = { row: ExperimentItem; op: ExperimentOperation };
export type Submitted = { id: string; receipt: string; op: ExperimentOperation; message: string };

export function canSelect(data: ExperimentInventory, row: ExperimentItem) {
  return data.available && !data.incomplete && data.source !== 'fleet' && row.source === data.source &&
    row.kind === 'cooperative' && row.active && !row.pending && ['running', 'paused', 'waiting'].includes(row.state) &&
    /^[a-f0-9]{32}$/.test(row.id) && /^[a-f0-9]{64}$/.test(row.target ?? '') && data.rows.includes(row);
}

export function confirmedExperiment(data: ExperimentInventory, source: ExperimentSource, { row, op }: Selection, typed: string): ExperimentRequest | undefined {
  if (source === 'fleet' || data.source !== source || !canSelect(data, row) || !row.target ||
    !Object.hasOwn(labels, op) || !row.actions.includes(op) || (op === 'end' && typed !== '结束')) return;
  return { source, id: row.id, target: row.target, op, confirmed: true, ...(op === 'end' ? { endConfirmation: typed } : {}) };
}

export function submissionStatus(data?: ExperimentInventory, sent?: Submitted) {
  if (!sent) return '';
  const item = data?.rows.find(row => row.id === sent.id);
  if (!item || item.receipt !== sent.receipt) return item?.pending || !data ? sent.message : '请求已提交，尚未核对到对应回执。请刷新原实验。';
  return item.applied ? '已确认「' + labels[sent.op] + '」 · ' + item.badge : '上次操作未执行。' + item.advice;
}
