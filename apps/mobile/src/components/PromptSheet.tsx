import { useEffect, useId, useRef, useState } from 'react';
import { appendPrompt, customPrompts, reviewPrompts, savePrompt, type PromptTemplate } from '../lib/promptTemplates';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { EditIcon, PlusIcon } from './Icons';
import './prompt-sheet.css';

export function PromptSheet({ value, onChange, onClose }: {
  value: string; onChange: (text: string) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [local, setLocal] = useState(() => customPrompts());
  const [edit, setEdit] = useState<PromptTemplate>();
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const existing = local.find(item => item.id === edit?.id);
  const dirty = !!edit && (edit.title !== (existing?.title ?? '') || edit.text !== (existing?.text ?? ''));
  useEffect(() => { dialog.current?.showModal(); }, []);
  function change(next?: PromptTemplate) {
    setEdit(next);
    setDeleting(false);
    setError('');
  }
  function save(item: PromptTemplate, remove = false) {
    try {
      setLocal(savePrompt(item, remove));
      change();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败，请检查本机存储。');
    }
  }
  return <AssistantSettingsSheet titleId={useId()} title={edit ? existing ? '编辑指令' : '新建指令' : '常用指令'}
    dialogRef={dialog} closeLabel="关闭常用指令" dirty={dirty} onClosed={onClose}>
    <div className="prompt-library">
      {error && <p role="alert">{error}</p>}
      {edit ? <>
        <label>名称<input value={edit.title} maxLength={40} placeholder="例如，实验复核"
          onChange={event => change({ ...edit, title: event.target.value })} /></label>
        <label>指令内容<textarea rows={6} value={edit.text} maxLength={3000}
          onChange={event => change({ ...edit, text: event.target.value })} /></label>
        <small>指令仅保存在本机，三个助手共用。请勿填写密钥或密码。</small>
        <div className="prompt-actions">
          <button type="button" className="secondary-button" onClick={() => change()}>取消</button>
          <button type="button" className="primary-button" disabled={!edit.title.trim() || !edit.text.trim()}
            onClick={() => save(edit)}>保存指令</button>
        </div>
        {existing && <button type="button" className="prompt-remove"
          onClick={() => deleting ? save(existing, true) : setDeleting(true)}>
          {deleting ? '确认删除这条指令' : '删除指令'}</button>}
      </> : <>
        <div className="prompt-actions">
          <button type="button" className="secondary-button" onClick={() => change({ id: 'local:' + crypto.randomUUID(), title: '', text: '' })}>
            <PlusIcon /> 新建</button>
          <button type="button" className="secondary-button" disabled={!value.trim() || value.trim().length > 3000}
            onClick={() => change({ id: 'local:' + crypto.randomUUID(), title: '', text: value.trim() })}>从当前草稿创建</button>
        </div>
        <small>点选后追加到输入框，确认后才发送。</small>
        {[...local, ...reviewPrompts].map(t => <div key={t.id} className="prompt-row">
          <button type="button" onClick={() => {
            const text = appendPrompt(value, t.text);
            if (text === undefined) { setError('追加后将超过 4000 字，请先缩短草稿。'); return; }
            onChange(text);
            dialog.current?.close();
          }}><strong>{t.title}</strong><span>{t.text}</span></button>
          {t.id.startsWith('local:') && <button className="nav-icon-button" aria-label={'编辑 ' + t.title}
            type="button" onClick={() => change(t)}><EditIcon /></button>}
        </div>)}
      </>}
    </div>
  </AssistantSettingsSheet>;
}
