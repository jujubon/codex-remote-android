import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { TrainingGoal } from '@codex-mobile/protocol';
import { bodyMetrics, trainingGoals, type BodyMeasurement, type TrainingProfile } from '../lib/trainingPersonalData';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { AssistantSelect } from './AssistantSelect';
import { ConfirmationDialog } from './ConfirmationDialog';
import { TrashIcon } from './Icons';

export function TrainingProfileSheet({ profile, today, onSave, onClose }: {
  profile: TrainingProfile; today: string; onSave: (profile: TrainingProfile) => Promise<void>; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const formId = useId();
  const [sex, setSex] = useState<NonNullable<TrainingProfile['sex']> | ''>(profile.sex ?? '');
  const [height, setHeight] = useState(profile.heightCm?.toString() ?? '');
  const [startedMonth, setStartedMonth] = useState(profile.startedMonth ?? '');
  const [goal, setGoal] = useState<TrainingGoal | ''>(profile.goal ?? '');
  const [shareWithAnalysis, setShareWithAnalysis] = useState(profile.shareWithAnalysis);
  const [shareAllMeasurements, setShareAllMeasurements] = useState(Boolean(profile.shareAllMeasurements));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const heightCm = height === '' ? undefined : Number(height);
    if ((heightCm !== undefined && (!Number.isFinite(heightCm) || heightCm < 50 || heightCm > 280)) ||
        (startedMonth && (!/^\d{4}-(0[1-9]|1[0-2])$/.test(startedMonth) || startedMonth > today.slice(0, 7)))) {
      setError('请检查身高和训练起始月份。');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave({ sex: sex || undefined, heightCm, startedMonth: startedMonth || undefined,
        goal: goal || undefined, shareWithAnalysis, shareAllMeasurements: shareWithAnalysis && shareAllMeasurements });
      dialog.current?.close();
    } catch { setError('档案暂时无法保存，请重试。'); }
    finally { setSaving(false); }
  }

  return <AssistantSettingsSheet dialogRef={dialog} titleId={headingId} title="训练档案" closeLabel="关闭训练档案"
    dirty={sex !== (profile.sex ?? '') || height !== (profile.heightCm?.toString() ?? '') || startedMonth !== (profile.startedMonth ?? '')
      || goal !== (profile.goal ?? '') || shareWithAnalysis !== profile.shareWithAnalysis || shareAllMeasurements !== Boolean(profile.shareAllMeasurements)}
    className="training-template-sheet" onClosed={onClose} locked={saving}
    footer={<div className="training-template-actions training-personal-actions">
      <button className="primary-button" type="submit" form={formId} disabled={saving}>{saving ? '正在保存…' : '保存档案'}</button>
    </div>}>
    <form className="training-personal-form" id={formId} onSubmit={event => void save(event)}>
      <div className="training-personal-fields" inert={saving}>
        <label>性别<AssistantSelect disabled={saving} aria-label="性别" value={sex} onValueChange={value => setSex(value as typeof sex)}>
          <option value="">未填写</option><option value="male">男</option><option value="female">女</option>
        </AssistantSelect></label>
        <label>身高（cm）<input type="number" inputMode="decimal" min="50" max="280" step="0.1" value={height}
          placeholder="选填" enterKeyHint="next" onChange={event => setHeight(event.target.value)} /></label>
        <label>训练起始月份<input type="month" value={startedMonth} min="1920-01" max={today.slice(0, 7)}
          onChange={event => setStartedMonth(event.target.value)} /></label>
        <label>训练目标<AssistantSelect disabled={saving} aria-label="训练目标" value={goal} onValueChange={value => setGoal(value as TrainingGoal | '')}>
          <option value="">先不设置</option>
          {Object.entries(trainingGoals).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </AssistantSelect></label>
      </div>
      <div className="training-personal-privacy">
        <button className="training-ai-switch computer-control-switch" type="button" role="switch"
          aria-checked={shareWithAnalysis} disabled={saving} onClick={() => setShareWithAnalysis(value => !value)}>
          <span>用于 AI 分析</span><span className="computer-control-track" aria-hidden="true" />
        </button>
        <p>开启后，综合分析可使用训练目标、训练经验以及周月体重和腰围摘要。</p>
        {shareWithAnalysis && <>
          <button className="training-ai-switch computer-control-switch" type="button" role="switch"
            aria-checked={shareAllMeasurements} disabled={saving} onClick={() => setShareAllMeasurements(value => !value)}>
            <span>纳入全部身体数据</span><span className="computer-control-track" aria-hidden="true" />
          </button>
          <p>开启后，Antigravity 或已启用的 Copilot 后备服务也会收到臂围、胸围，以及所选日期的测量摘要。</p>
        </>}
      </div>
      {error && <p className="training-review-error" role="alert">{error}</p>}
    </form>
  </AssistantSettingsSheet>;
}

export function TrainingMeasurementSheet({ today, initialDate = today, measurements, onSave, onClose }: {
  today: string; initialDate?: string; measurements: BodyMeasurement[]; onSave: (entry: BodyMeasurement) => Promise<void>; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const formId = useId();
  const [date, setDate] = useState(initialDate);
  function valuesFor(day: string) {
    const record = measurements.find(item => item.date === day);
    return Object.fromEntries(bodyMetrics.map(({ key }) => [key, record?.[key]?.toString() ?? '']));
  }
  const [values, setValues] = useState(() => valuesFor(initialDate));
  const dirty = JSON.stringify(values) !== JSON.stringify(valuesFor(date));
  const [pendingDay, setPendingDay] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);

  function selectDate(value: string) {
    setDate(value);
    setValues(valuesFor(value));
    setError('');
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const entry: BodyMeasurement = { date };
    for (const { key, min, max, label } of bodyMetrics) {
      if (!values[key]?.trim()) continue;
      const number = Number(values[key]);
      if (!Number.isFinite(number) || number < min || number > max) {
        setError(`请检查${label}。`);
        return;
      }
      entry[key] = number;
    }
    if (!date || date > today || !bodyMetrics.some(({ key }) => entry[key] !== undefined)) {
      setError('请选择日期，并至少填写一项身体数据。');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave(entry);
      dialog.current?.close();
    } catch { setError('记录暂时无法保存，请重试。'); }
    finally { setSaving(false); }
  }

  return <AssistantSettingsSheet dialogRef={dialog} titleId={headingId} title="记录身体数据" closeLabel="关闭身体数据"
    dirty={dirty}
    className="training-template-sheet" onClosed={onClose} locked={saving}
    footer={<div className="training-template-actions training-personal-actions">
      <button className="primary-button" type="submit" form={formId} disabled={saving}>{saving ? '正在保存…' : '保存记录'}</button>
    </div>}>
    <form className="training-personal-form" id={formId} onSubmit={event => void save(event)}>
      <div className="training-personal-fields" inert={saving}>
        <label className="training-measurement-date">记录日期<input type="date" disabled={saving} value={date} required max={today}
          onChange={event => dirty ? setPendingDay(event.target.value) : selectDate(event.target.value)} /></label>
        {bodyMetrics.map(({ key, label, unit, min, max }, index) => <label key={key}>{label}（{unit}）
          <input type="number" inputMode="decimal" min={min} max={max} step="0.1" disabled={saving} value={values[key] ?? ''} placeholder="选填"
            enterKeyHint={index === bodyMetrics.length - 1 ? 'done' : 'next'}
            onChange={event => setValues(current => ({ ...current, [key]: event.target.value }))} />
        </label>)}
      </div>
      {error && <p className="training-review-error" role="alert">{error}</p>}
    </form>
    {pendingDay !== undefined && <ConfirmationDialog title="放弃更改并切换日期？" icon={<TrashIcon />} tone="danger"
      confirmLabel="放弃并切换" onClose={() => setPendingDay(undefined)} onConfirm={() => selectDate(pendingDay)}>
      <p>当前日期尚未保存的身体数据会丢失。</p>
    </ConfirmationDialog>}
  </AssistantSettingsSheet>;
}
