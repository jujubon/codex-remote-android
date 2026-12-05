import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { TrainingGoal } from '@codex-mobile/protocol';
import { trainingGoals, type BodyMeasurement, type TrainingProfile } from '../lib/trainingPersonalData';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { AssistantSelect } from './AssistantSelect';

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
        goal: goal || undefined, shareWithAnalysis });
      dialog.current?.close();
    } catch { setError('档案暂时无法保存，请重试。'); }
    finally { setSaving(false); }
  }

  return <AssistantSettingsSheet dialogRef={dialog} titleId={headingId} title="训练档案" closeLabel="关闭训练档案"
    className="training-template-sheet" onClosed={onClose} locked={saving}
    footer={<div className="training-template-actions training-personal-actions">
      <button className="primary-button" type="submit" form={formId} disabled={saving}>{saving ? '正在保存…' : '保存档案'}</button>
    </div>}>
    <form className="training-personal-form" id={formId} onSubmit={event => void save(event)}>
      <div className="training-personal-fields">
        <label>性别<AssistantSelect aria-label="性别" value={sex} onValueChange={value => setSex(value as typeof sex)}>
          <option value="">未填写</option><option value="male">男</option><option value="female">女</option>
        </AssistantSelect></label>
        <label>身高（cm）<input type="number" inputMode="decimal" min="50" max="280" step="0.1" value={height}
          placeholder="选填" enterKeyHint="next" onChange={event => setHeight(event.target.value)} /></label>
        <label>训练起始月份<input type="month" value={startedMonth} min="1920-01" max={today.slice(0, 7)}
          onChange={event => setStartedMonth(event.target.value)} /></label>
        <label>训练目标<AssistantSelect aria-label="训练目标" value={goal} onValueChange={value => setGoal(value as TrainingGoal | '')}>
          <option value="">先不设置</option>
          {Object.entries(trainingGoals).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </AssistantSelect></label>
      </div>
      <div className="training-personal-privacy">
        <button className="training-ai-switch computer-control-switch" type="button" role="switch"
          aria-checked={shareWithAnalysis} disabled={saving} onClick={() => setShareWithAnalysis(value => !value)}>
          <span>用于 AI 分析</span><span className="computer-control-track" aria-hidden="true" />
        </button>
        <p>资料保存在手机。开启并保存后，Antigravity 可使用训练目标、训练经验及周月体重和腰围摘要。</p>
      </div>
      {error && <p className="training-review-error" role="alert">{error}</p>}
    </form>
  </AssistantSettingsSheet>;
}

export function TrainingMeasurementSheet({ today, measurements, onSave, onClose }: {
  today: string; measurements: BodyMeasurement[]; onSave: (entry: BodyMeasurement) => Promise<void>; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const formId = useId();
  const [date, setDate] = useState(today);
  const todayRecord = measurements.find(item => item.date === today);
  const [weight, setWeight] = useState(todayRecord?.weightKg?.toString() ?? '');
  const [waist, setWaist] = useState(todayRecord?.waistCm?.toString() ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);

  function selectDate(value: string) {
    const record = measurements.find(item => item.date === value);
    setDate(value);
    setWeight(record?.weightKg?.toString() ?? '');
    setWaist(record?.waistCm?.toString() ?? '');
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const weightKg = weight === '' ? undefined : Number(weight);
    const waistCm = waist === '' ? undefined : Number(waist);
    if (!date || date > today || (weightKg === undefined && waistCm === undefined)) {
      setError('请选择日期，并至少填写体重或腰围中的一项。');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave({ date, weightKg, waistCm });
      dialog.current?.close();
    } catch { setError('记录暂时无法保存，请重试。'); }
    finally { setSaving(false); }
  }

  return <AssistantSettingsSheet dialogRef={dialog} titleId={headingId} title="记体重／腰围" closeLabel="关闭身体记录"
    className="training-template-sheet" onClosed={onClose} locked={saving}
    footer={<div className="training-template-actions training-personal-actions">
      <button className="primary-button" type="submit" form={formId} disabled={saving}>{saving ? '正在保存…' : '保存记录'}</button>
    </div>}>
    <form className="training-personal-form" id={formId} onSubmit={event => void save(event)}>
      <div className="training-personal-fields">
        <label className="training-measurement-date">记录日期<input type="date" value={date} required max={today}
          onChange={event => selectDate(event.target.value)} /></label>
        <label>体重（kg）<input type="number" inputMode="decimal" min="10" max="500" step="0.1" value={weight} placeholder="选填"
          enterKeyHint="next" onChange={event => setWeight(event.target.value)} /></label>
        <label>腰围（cm）<input type="number" inputMode="decimal" min="20" max="350" step="0.1" value={waist} placeholder="选填"
          enterKeyHint="done" onChange={event => setWaist(event.target.value)} /></label>
      </div>
      {error && <p className="training-review-error" role="alert">{error}</p>}
    </form>
  </AssistantSettingsSheet>;
}
