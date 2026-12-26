import { useEffect, useRef, useState } from 'react';
import { ConfirmationDialog } from './ConfirmationDialog';
import { TrashIcon } from './Icons';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { privateJournal, photoUrl, type Note } from '../lib/privateNotes';
import { savePersonalTodo } from '../lib/personalTodos';
import { notePhotoPrompt, organizeNote } from '../lib/noteActions';
import type { Assistant } from '../types/protocol';
import { closeDialogForHandoff } from '../lib/dialogMotion';

export type NoteHandoff = { canCodex?: boolean; canPhoto?: boolean;
  onDraft?: (assistant: Assistant, prompt: string, file?: File) => void };

export function NoteActions({ note, onClose, onDraft, canCodex, canPhoto }: NoteHandoff & {
  note: Note; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const initialLabel = (note.title || note.text.split('\n')[0] || '跟进备忘录').slice(0, 120);
  const [label, setLabel] = useState(initialLabel);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [selection, setSelection] = useState(note.text);
  const [photo, setPhoto] = useState<{ id: string; data: string }>();
  const draft = organizeNote(selection);
  const unsavedTitle = !saved && label !== initialLabel;
  const [next, setNext] = useState<{ assistant: Assistant; prompt: string; file?: File }>();
  useEffect(() => { dialog.current?.showModal(); }, []);

  async function act(action: () => Promise<void>) {
    if (busy) return;
    setFeedback(''); setBusy(true);
    try { await action(); } catch { setFeedback('操作未完成，请检查本机存储后重试。'); }
    finally { setBusy(false); }
  }
  function handoff(assistant: Assistant, prompt: string, file?: File) {
    if (unsavedTitle || (assistant !== 'codex' && selection !== note.text)) {
      setNext({ assistant, prompt, file });
      return;
    }
    openDraft(assistant, prompt, file);
  }
  function openDraft(assistant: Assistant, prompt: string, file?: File) {
    if (!dialog.current?.open || !onDraft) return;
    closeDialogForHandoff(dialog.current);
    onDraft(assistant, prompt, file);
  }

  return <AssistantSettingsSheet titleId="note-actions" title="使用这条备忘" dialogRef={dialog}
    dirty={unsavedTitle || selection !== note.text}
    className="notes-sheet" closeLabel="返回备忘录" locked={busy} onClosed={onClose}>
    <div className="notes-form">
      <label>待办标题<input value={label} maxLength={120} disabled={busy || saved} onChange={e => setLabel(e.target.value)} /></label>
      <button type="button" className="primary-button" disabled={busy || saved || !label.trim()}
        onClick={() => void act(async () => {
          const result = await savePersonalTodo({ title: label.trim(), done: false, noteId: note.id });
          setSaved(true); setFeedback(result.notice || '已保存到手机，可从待办返回原备忘。');
        })}>{saved ? '已加入待办' : '创建带来源的待办'}</button>
      {feedback && <p role="status">{feedback}</p>}
      {note.text && onDraft && canCodex && <>
        <label>交给 Codex 的文字<textarea rows={4} disabled={busy} value={selection} onChange={e => setSelection(e.target.value)} /></label>
        <small>{!draft && selection.trim() ? '请缩短选段。' : ''}只带入此处文字和整理指令，确认发送后才交给助手。</small>
        <button type="button" className="secondary-button" disabled={!draft || busy}
          onClick={() => draft && handoff('codex', draft)}>预览整理草稿</button>
      </>}
      {note.photos.length > 0 && onDraft && canPhoto && <>
        <strong>提取照片文字</strong>
        <small>仅在确认发送时将所选照片交给 Antigravity。需要支持图片的模型，请先核对隐私内容。</small>
        <div className="note-photo-choices">
          {note.photos.map(({ id }, index) => <button type="button" className="secondary-button" key={id}
            aria-pressed={id === photo?.id} disabled={busy} onClick={() => void act(async () => {
              setPhoto(undefined);
              const { data } = await privateJournal.photo({ noteId: note.id, photoId: id });
              setPhoto({ id, data });
            })}>照片 {index + 1}</button>)}
        </div>
        {photo && <>
          <img className="note-preview-photo" alt="待识别的照片" src={photoUrl(photo.data)} />
          <button type="button" className="secondary-button" disabled={busy} onClick={() => void act(async () => {
            const blob = await (await fetch(photoUrl(photo.data))).blob();
            handoff('antigravity', notePhotoPrompt, new File([blob], 'note-photo.jpg', { type: 'image/jpeg' }));
          })}>预览图片识别草稿</button>
        </>}
      </>}
    </div>
    {next && <ConfirmationDialog title="放弃未带入的内容？" icon={<TrashIcon />} tone="danger"
      disabled={busy || !onDraft} confirmLabel="放弃并预览" onClose={() => setNext(undefined)}
      onConfirm={() => openDraft(next.assistant, next.prompt, next.file)}>
      <p>{[unsavedTitle && '待办标题', next.assistant !== 'codex' && selection !== note.text && '编辑过的文字']
        .filter(Boolean).join('和')}尚未保存，打开草稿后会丢失。取消可继续编辑。</p>
    </ConfirmationDialog>}
  </AssistantSettingsSheet>;
}
