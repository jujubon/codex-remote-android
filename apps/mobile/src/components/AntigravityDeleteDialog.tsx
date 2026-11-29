import { ConfirmationDialog } from './ConfirmationDialog';
import { TrashIcon } from './Icons';

export interface AntigravityDeleteTarget {
  id: string;
  title: string;
}

export function AntigravityDeleteDialog({ target, disabled, onDelete, onClose }: {
  target: AntigravityDeleteTarget;
  disabled: boolean;
  onDelete: (id: string) => Promise<void>;
  onClose: () => void;
}) {
  return <ConfirmationDialog title="删除 Antigravity 对话？" icon={<TrashIcon />} tone="danger"
    confirmLabel="删除对话" pendingLabel="正在删除…" disabled={disabled} onClose={onClose} onConfirm={() => onDelete(target.id)}>
    <p>将从 App 的同步记录中删除「<strong>{target.title}</strong>」。</p>
    <p>电脑上的 Antigravity CLI 原始会话可通过 <code>/resume</code> 查看。</p>
    {disabled && <p role="status">请连接电脑，并等待当前对话结束。</p>}
  </ConfirmationDialog>;
}
