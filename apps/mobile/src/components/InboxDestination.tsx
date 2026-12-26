import { useEffect, useId, useRef, useState } from 'react';
import type { RemoteThread } from '../types/protocol';
import type { InboxFile } from '../lib/deviceTools';
import { attachmentLimit } from '../lib/fileCenter';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { SearchField } from './SearchField';
import { closeDialogForHandoff } from '../lib/dialogMotion';
import './file-center.css';

export function InboxDestination({ files, threads, allowAntigravity, connected, onSelect, onClose }: {
  files: InboxFile[]; threads: RemoteThread[]; allowAntigravity: boolean; connected: boolean;
  onSelect: (threadId: string) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(12);
  const reason = allowAntigravity && attachmentLimit(files, true);
  const matches = threads.filter(thread => !thread.parentThreadId
    && (thread.assistant !== 'antigravity' || (allowAntigravity && !reason))
    && [thread.title, thread.projectLabel, thread.cwd].some(value => value?.toLowerCase().includes(query.trim().toLowerCase())))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <AssistantSettingsSheet dialogRef={dialog} titleId={useId()} title="选择目标对话" closeLabel="取消选择" onClosed={onClose}>
    <div className="file-destination">
      <details><summary>已选 {files.length} 项，放入草稿后手动发送</summary>
        {files.map(file => <small key={file.id}>{file.fileName}</small>)}
      </details>
      {reason && <p>{reason}</p>}
      <SearchField value={query} label="搜索目标对话" placeholder="搜索项目或对话" onChange={term => { setQuery(term); setLimit(12); }} />
      {!connected && <p role="status">电脑已断开，恢复连接后可选择对话。</p>}
      {!matches.length && <p>没有匹配且可接收附件的对话。</p>}
      {matches.slice(0, limit).map(thread => <button type="button" key={thread.id} disabled={!connected} onClick={() => {
        closeDialogForHandoff(dialog.current);
        onSelect(thread.id);
      }}>
        <strong>{thread.title || '未命名对话'}</strong>
        <small>{thread.assistant === 'antigravity' ? 'Antigravity' : 'Codex'} · {thread.projectless ? '无项目对话' : thread.projectLabel || thread.cwd || '无项目对话'}</small>
      </button>)}
      {matches.length > limit && <button type="button" className="secondary-button" onClick={() => setLimit(limit + 12)}>更多对话</button>}
    </div>
  </AssistantSettingsSheet>;
}
