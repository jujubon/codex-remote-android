import { useState } from 'react';
import type { TransferDesk } from '../hooks/useTransferDesk';
import { TrashIcon } from './Icons';
import { ConfirmationDialog } from './ConfirmationDialog';

export function TransferLog({ desk }: { desk: TransferDesk }) {
  const [confirm, setConfirm] = useState(false);
  return <>
    {desk.warning && <small role="alert">{desk.warning}</small>}
    {desk.receipts.length > 0 && <details className="transfer-log">
      <summary>传输历史 · {desk.receipts.length}</summary>
      <p>本机最多显示近 14 天的 40 条记录。重试可使用队列里保留的文件，重启后需重新选择。</p>
      <ol>{desk.receipts.map((item, index) => <li key={index}>
        <span>{item.direction === 'upload' ? '发送' : '下载'} · {item.name}</span>
        <small>{new Date(item.at).toLocaleString('zh-CN')} · {item.confirmed ? '已完成' : '未确认'}</small>
      </li>)}</ol>
      <button type="button" className="dock-link" onClick={() => setConfirm(true)}>清空记录</button>
    </details>}
    {confirm && <ConfirmationDialog title="清空传输历史？" confirmLabel="清空记录" icon={<TrashIcon />} tone="danger"
      onConfirm={async () => desk.clear()} onClose={() => setConfirm(false)}>
      <p>只清除这台电脑在本机的传输记录。文件和队列会保留。</p>
    </ConfirmationDialog>}
  </>;
}
