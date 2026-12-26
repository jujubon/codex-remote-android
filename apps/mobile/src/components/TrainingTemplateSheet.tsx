import { useEffect, useId, useRef, useState } from 'react';
import { defaultTrainingSets, type ExerciseTemplate } from '../lib/training';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { ChevronDownIcon, ChevronUpIcon, PlusIcon, TrashIcon } from './Icons';

type EditableExercise = Omit<ExerciseTemplate, 'sets' | 'reps' | 'rest'> & {
  sets: string;
  reps: string;
  rest: string;
};

export function TrainingTemplateSheet({ title, exercises, onSave, onClose }: {
  title: string;
  exercises: ExerciseTemplate[];
  onSave: (exercises: ExerciseTemplate[]) => Promise<void>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const formId = useId();
  const addedId = useRef<string>(undefined);
  const [draft, setDraft] = useState<EditableExercise[]>(() => exercises.map(item => ({
    ...item, sets: String(item.sets), reps: item.reps === null ? '' : String(item.reps), rest: String(item.rest),
  })));
  const [original] = useState(draft);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => { dialog.current?.showModal(); }, []);

  function addExercise() {
    const id = crypto.randomUUID();
    addedId.current = id;
    setDraft(current => [...current, { id, name: '', sets: String(defaultTrainingSets), reps: '', rest: '90', bodyweight: false }]);
  }

  function patch(id: string, change: Partial<EditableExercise>) {
    setDraft(current => current.map(item => item.id === id ? { ...item, ...change } : item));
  }

  function move(index: number, delta: number) {
    setDraft(current => {
      const next = [...current];
      const target = index + delta;
      if (!next[index] || !next[target]) return current;
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });
  }

  async function save() {
    if (saving) return;
    setError('');
    const next = draft.map(item => ({ ...item, name: item.name.trim(), sets: Number(item.sets),
      reps: item.reps.trim() ? Number(item.reps) : null, rest: Number(item.rest) }));
    if (!next.length || next.some(item => !item.name || item.sets < 1 || item.sets > 99 || !Number.isInteger(item.sets)
      || (item.reps !== null && (!Number.isInteger(item.reps) || item.reps < 1))
      || !Number.isInteger(item.rest) || item.rest < 0 || item.rest > 3600)) {
      setError('请检查动作名称、组数、目标次数和组歇时间。');
      return;
    }
    setSaving(true);
    try { await onSave(next); dialog.current?.close(); }
    catch { setError('模板暂时无法保存，请重试。'); }
    finally { setSaving(false); }
  }

  return <AssistantSettingsSheet dialogRef={dialog} titleId={titleId} title={title}
    dirty={draft !== original && JSON.stringify(draft) !== JSON.stringify(original)}
    closeLabel="关闭训练模板" onClosed={onClose} className="training-template-sheet" locked={saving}
    footer={<div className="training-template-actions">
      <button className="secondary-button" type="button" disabled={saving} onClick={addExercise}><PlusIcon />添加动作</button>
      <button className="primary-button" type="submit" form={formId} disabled={saving}>{saving ? '正在保存…' : '保存模板'}</button>
    </div>}>
    <form id={formId} className="training-template-form" onSubmit={event => { event.preventDefault(); void save(); }}>
      {draft.map((item, index) => <fieldset key={item.id} className="training-template-item" disabled={saving}>
        <div className="training-template-title">
          <input aria-label={`第 ${index + 1} 个动作名称`} value={item.name} maxLength={60}
            ref={node => {
              if (node && addedId.current === item.id) {
                addedId.current = undefined;
                node.focus();
              }
            }}
            placeholder="动作名称" required onChange={event => patch(item.id, { name: event.target.value })} />
          <div className="training-reorder">
            <button type="button" className="nav-icon-button" disabled={index === 0} aria-label="上移动作" onClick={() => move(index, -1)}><ChevronUpIcon /></button>
            <button type="button" className="nav-icon-button" disabled={index === draft.length - 1} aria-label="下移动作" onClick={() => move(index, 1)}><ChevronDownIcon /></button>
            <button type="button" className="nav-icon-button" disabled={draft.length === 1} aria-label="移出模板" onClick={() => setDraft(current => current.filter(value => value.id !== item.id))}><TrashIcon /></button>
          </div>
        </div>
        <div className="training-template-fields">
          <label>组数<input type="number" inputMode="numeric" required min="1" max="99" value={item.sets} onChange={event => patch(item.id, { sets: event.target.value })} /></label>
          <label>目标次数<input type="number" inputMode="numeric" min="1" value={item.reps} placeholder="选填" onChange={event => patch(item.id, { reps: event.target.value })} /></label>
          <label>组歇（秒）<input type="number" inputMode="numeric" required min="0" max="3600" value={item.rest} onChange={event => patch(item.id, { rest: event.target.value })} /></label>
        </div>
        <label className="training-checkbox"><input type="checkbox" checked={item.bodyweight}
          onChange={event => patch(item.id, { bodyweight: event.target.checked })} />自重动作</label>
      </fieldset>)}
      {error && <p className="form-error" role="alert">{error}</p>}
    </form>
  </AssistantSettingsSheet>;
}
