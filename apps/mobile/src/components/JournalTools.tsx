import { useEffect, useRef, useState } from 'react';
import { privateJournal, type Note, type NoteText } from '../lib/privateNotes';
import { writePhoneClipboard } from '../lib/deviceTools';
import { CopyIcon, TrashIcon } from './Icons';
import { ConfirmationDialog } from './ConfirmationDialog';

export function noteForCopy(note: Pick<Note, 'title' | 'text'>) {
  return note.text.trim() ? note.text : note.title;
}

export function CopyNote({ note, compact }: { note: Note; compact?: boolean }) {
  const [status, setStatus] = useState('');
  const text = noteForCopy(note);
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(''), 2000);
    return () => clearTimeout(timer);
  }, [status]);
  if (!text.trim()) return null;
  return <button type="button" className={compact ? 'nav-icon-button note-copy' : 'note-copy'}
    aria-label={status || '复制' + (note.text.trim() ? '正文' : '标题') + (compact ? ' · ' + (note.title || note.date) : '')}
    onClick={() => void writePhoneClipboard(text).then(() => setStatus('已复制'), () => setStatus('复制失败'))}>
    {!status && <CopyIcon aria-hidden="true" />}<span role="status">{status || (compact ? '' : '复制')}</span>
  </button>;
}

const when = (t: number) => new Date(t).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' });

export function useJournalShelf(enabled: boolean, reload: number) {
  const [state, setState] = useState<{ revision: number; drafts: NoteText[]; trash: Note[]; error: string }>();
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void Promise.allSettled([privateJournal.list({ trash: true }), privateJournal.journalShelf({ operation: 'drafts' })])
      .then(([removed, texts]) => {
        if (!live) return;
        const trash = removed.status === 'fulfilled' ? removed.value.notes : [];
        const missing = texts.status === 'rejected' || removed.status === 'rejected' || texts.value.skipped;
        const drafts = texts.status === 'fulfilled' && removed.status === 'fulfilled' ? texts.value.items : [];
        setState({ revision: reload, trash,
          drafts: drafts.filter(d => !trash.some(t => t.id === d.id)).sort((a, b) => b.editedAt - a.editedAt),
          error: missing ? '部分恢复记录未能读取。' : '' });
      });
    return () => { live = false; };
  }, [enabled, reload]);
  return { loading: enabled && state?.revision !== reload, drafts: state?.drafts ?? [],
    trash: state?.trash ?? [], error: state?.error ?? '' };
}

export function JournalRecovery({ shelf, refresh, recover }: {
  shelf: ReturnType<typeof useJournalShelf>; refresh: () => void; recover: (text: NoteText) => void;
}) {
  const { trash, drafts } = shelf;
  const [failure, setFailure] = useState('');
  const error = failure || shelf.error;
  const [target, setTarget] = useState<{ id: string; draft: boolean }>();
  if (shelf.loading) return null;
  return <>
    {(drafts.length > 0 || trash.length > 0 || error) && <details className="note-shelf">
      <summary>草稿 {drafts.length} · 回收站 {trash.length}</summary>
      {error && <button type="button" onClick={() => { setFailure(''); refresh(); }}>{error} 重新读取</button>}
      {drafts.map(d => <div key={d.id}><button type="button" onClick={() => recover(d)}>
        <strong>继续编辑 · {d.title || d.text.slice(0, 18) || '无标题'}</strong><small>{when(d.editedAt)} · 文字草稿</small>
      </button><button type="button" aria-label="丢弃草稿" onClick={() => setTarget({ id: d.id, draft: true })}><TrashIcon /></button></div>)}
      {trash.map(t => <div key={t.id}><span>{t.title || t.text.slice(0, 18) || '照片备忘'}</span>
        <button type="button" onClick={() => void privateJournal.journalShelf({ operation: 'restore', id: t.id })
          .then(refresh, () => setFailure('暂时无法恢复。'))}>恢复</button>
        <button aria-label="彻底删除" type="button" onClick={() => setTarget({ id: t.id, draft: false })}><TrashIcon /></button>
      </div>)}
    </details>}
    {target && <ConfirmationDialog title={target.draft ? '丢弃这份文字草稿？' : '彻底删除这条备忘？'} tone="danger"
      icon={<TrashIcon />} confirmLabel={target.draft ? '丢弃草稿' : '彻底删除'} onClose={() => setTarget(undefined)}
      onConfirm={async () => {
        if (target.draft) await privateJournal.journalShelf({ operation: 'discard', id: target.id });
        else await privateJournal.remove({ id: target.id });
        refresh();
      }}>
      <p>{target.draft ? '已保存的备忘不受影响。' : '同时删除附带的照片、草稿和文字版本，此操作无法撤销。'}</p>
    </ConfirmationDialog>}
  </>;
}

export function JournalVersions({ note, apply }: { note: Note; apply: (text: NoteText) => void }) {
  const [entries, setEntries] = useState<NoteText[]>([]);
  const [error, setError] = useState('');
  const [choice, setChoice] = useState<NoteText>();
  return <details className="note-shelf" onToggle={event => {
    if (event.currentTarget.open) void privateJournal.journalShelf({ operation: 'history', id: note.id })
      .then(({ items }) => { setEntries(items); setError(''); }).catch(() => setError('没有读到历史版本，请重试。'));
  }}>
    <summary>文字版本</summary>
    <small>{error || (entries.length ? '最近 5 个版本，仅还原标题和正文。' : '还没有更早的版本。')}</small>
    {entries.map((text, i) => <button type="button" key={i} onClick={() => setChoice(text)}>
      {when(text.editedAt)} · {text.title || text.text.slice(0, 25) || '无标题'}
    </button>)}
    {choice && <ConfirmationDialog title="用此版本替换正在编辑的文字？" confirmLabel="载入编辑器"
      icon={<CopyIcon />} onClose={() => setChoice(undefined)} onConfirm={async () => apply(choice)}>
      <p>{choice.title}</p><p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{choice.text.slice(0, 360)}{choice.text.length > 360 ? '…' : ''}</p>
      <p>保留当前照片，点保存后才会修改原备忘。</p>
    </ConfirmationDialog>}
  </details>;
}

// Save text only in the app-private journal, never Web Storage. Serialize
// writes so a late background flush cannot bring back a discarded draft.
export function useJournalDraft(original: Note, draft: Note, recovered: boolean) {
  const [retry, setRetry] = useState(0);
  const [hint, setHint] = useState('');
  const writes = useRef(Promise.resolve());
  const stopped = useRef(false);
  const wrote = useRef(recovered);
  useEffect(() => {
    if (draft.kind !== 'note') return;
    const changed = original.title !== draft.title || original.text !== draft.text;
    if (!changed && !wrote.current) { setHint(''); return; }
    let live = true;
    let done = false;
    const save = () => {
      if (done || stopped.current) return;
      done = true;
      if (changed) wrote.current = true;
      const { id, title, text } = draft;
      writes.current = writes.current.then(() => changed
        ? privateJournal.journalShelf({ operation: 'draft', id, draft: { id, title, text, editedAt: Date.now() } })
        : privateJournal.journalShelf({ operation: 'discard', id }))
        .then(() => { if (live) setHint(changed ? '文字草稿已暂存到手机' : ''); })
        .catch(() => { if (live) setHint('自动暂存失败，请手动保存或复制正文。'); });
    };
    setHint('正在暂存文字…');
    const timer = window.setTimeout(save, 650);
    const background = () => { if (document.hidden) save(); };
    document.addEventListener('visibilitychange', background);
    return () => { live = false; clearTimeout(timer); document.removeEventListener('visibilitychange', background); };
  }, [original, draft.id, draft.kind, draft.text, draft.title, retry]);
  return { hint, pause: () => { stopped.current = true; return writes.current; },
    resume: () => { stopped.current = false; setRetry(n => n + 1); },
    discard: async () => {
      stopped.current = true;
      await writes.current;
      if (original.kind === 'note' && wrote.current) await privateJournal.journalShelf({ operation: 'discard', id: original.id });
    } };
}
