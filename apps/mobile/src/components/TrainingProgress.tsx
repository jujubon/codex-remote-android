import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { trainingDuration, trainingPartLabel, trainingSetLabel, workStats, type SavedWorkout, type TrainingExercise,
  type TrainingTemplates, type Workout } from '../lib/training';
import { improvements, muscleWeeks, personalBests, replacementChoices } from '../lib/workoutProgress';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { requestSheetClose } from '../lib/sheetClose';

export function ReplacementSheet({ workout, item, templates, previous, onSwap, onClose }: {
  workout: Workout; item: TrainingExercise; templates: TrainingTemplates; previous: ReadonlyMap<string, TrainingExercise>;
  onSwap: (choice: Pick<TrainingExercise, 'id' | 'name' | 'bodyweight'>) => Promise<void>; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [name, setName] = useState('');
  const [bodyweight, setBodyweight] = useState(item.bodyweight);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const choices = useMemo(() => replacementChoices(templates, previous, workout), [templates, previous, workout]);
  const query = name.trim().toLowerCase();
  const visible = choices.filter(choice => choice.name.toLowerCase().includes(query)).slice(0, 12);
  const remaining = item.sets.filter(set => set.completedAt === null).length;
  useEffect(() => { dialog.current?.showModal(); }, []);
  async function submit() {
    if (!query || pending) return;
    setPending(true);
    setError('');
    const match = choices.find(choice => choice.name.trim().toLowerCase() === query && choice.bodyweight === bodyweight);
    try {
      await onSwap({ id: match?.id ?? crypto.randomUUID(), name: match?.name ?? name.trim(), bodyweight });
      dialog.current?.close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '本次替换未保存，请重试。');
      setPending(false);
    }
  }
  return <AssistantSettingsSheet dialogRef={dialog} titleId={titleId} title="仅本次替换" closeLabel="取消替换"
    dirty={Boolean(name.trim()) || bodyweight !== item.bodyweight}
    className="training-template-sheet" locked={pending} onClosed={onClose}
    footer={<div className="training-template-actions">
      <button type="button" className="secondary-button" disabled={pending} onClick={() => requestSheetClose(dialog.current)}>取消</button>
      <button type="button" className="primary-button" disabled={pending || !query} onClick={() => void submit()}>替换剩余 {remaining} 组</button>
    </div>}>
    <div className="training-swap">
      <p>「{item.name}」未完成的 {remaining} 组将清空重填，沿用组歇。已完成的组和模板不变。</p>
      <input type="text" aria-label="替换动作名称" maxLength={60} value={name} disabled={pending}
        onChange={event => setName(event.target.value)} placeholder="搜索动作或填写新名称" />
      <label className="training-checkbox"><input type="checkbox" checked={bodyweight} disabled={pending}
        onChange={event => setBodyweight(event.target.checked)} />自重动作</label>
      {error && <p className="form-error" role="alert">{error}</p>}
      {visible.map(choice => <button key={choice.id} type="button" disabled={pending}
        onClick={() => { setName(choice.name); setBodyweight(choice.bodyweight); setError(''); }}>
        <span>{choice.name}</span><small>{choice.bodyweight ? '自重' : '负重'}</small>
      </button>)}
    </div>
  </AssistantSettingsSheet>;
}

const shortDate = (date: string) => Number(date.slice(5, 7)) + '/' + Number(date.slice(8));

export function SessionTrends({ history, onReview }: { history: SavedWorkout[]; onReview: () => void }) {
  const latest = history.at(-1)!;
  const previous = history.slice(0, -1);
  const recent = previous.filter(entry => entry.part === latest.part).slice(-4);
  const last = recent.at(-1);
  const series = [...recent, latest].map(session => ({
    id: session.id, date: session.date, sets: workStats(session.exercises).sets,
  }));
  const peak = Math.max(1, ...series.map(item => item.sets));
  const stats = workStats(latest.exercises);
  const delta = last ? stats.sets - workStats(last.exercises).sets : undefined;
  const records = improvements(latest, personalBests(previous));
  return <section className="training-card training-progress-card" aria-label="本次训练趋势">
    <div className="training-section-heading">
      <h3>{trainingPartLabel[latest.part]}日 · {stats.sets} 个工作组</h3>
      <button type="button" className="training-text-button" onClick={onReview}>查看分析</button>
    </div>
    <p>{trainingDuration(latest.endedAt - latest.startedAt)} · {delta === undefined ? '第一次记录这个部位' :
      delta === 0 ? '与上次工作组数持平' : '比上次' + (delta > 0 ? '多 ' : '少 ') + Math.abs(delta) + ' 组'}</p>
    {last && <ol className="training-session-chart" aria-label="同部位近期工作组数">
      {series.map(session => <li key={session.id}>
        <small>{shortDate(session.date)}</small>
        <span className="training-bar-track" aria-hidden="true"><i style={{ height: session.sets * 100 / peak + '%' }} /></span>
        <strong>{session.sets} 组</strong>
      </li>)}
    </ol>}
    {records.map(({ name, set, old }) => <div key={set.id} className="training-record-line">
      <strong>{name} · 刷新个人最佳</strong>
      <span>{trainingSetLabel(old.set)} → {trainingSetLabel(set)}</span>
    </div>)}
  </section>;
}

export function MuscleProgress({ history, end }: { history: SavedWorkout[]; end: string }) {
  const { weeks, rows } = useMemo(() => muscleWeeks(history, end), [history, end]);
  const records = useMemo(() => [...personalBests(history, end).values()].sort((a, b) =>
    b.date.localeCompare(a.date)), [history, end]);
  const [showAll, setShowAll] = useState(false);
  if (!records.length) return null;
  return <section className="training-card training-progress-card" aria-label="肌群训练量和个人最佳">
    <div className="training-section-heading"><h3>肌群工作组</h3><small>截至 {shortDate(end)} 的 5 周</small></div>
    <table className="training-heat" aria-label="每周肌群工作组数">
      <thead><tr><th scope="col">周一</th>{weeks.map(start =>
        <th scope="col" key={start}>{shortDate(start)}</th>)}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.label}><th scope="row">{row.label}</th>
        {row.counts.map((count, index) => <td key={weeks[index]}
          data-strength={count === 0 ? 0 : count < 5 ? 1 : count < 10 ? 2 : count < 15 ? 3 : 4}>{count || '—'}</td>)}
      </tr>)}</tbody>
    </table>
    <p>按主要肌群估算，无法识别的动作归入当天部位。颜色越深组数越多，不含热身。</p>
    <h3>个人最佳</h3>
    <p>同一动作按负重方式分开比较。重量越大越好，辅助重量越小越好，同重量或自重比较次数。</p>
    {records.slice(0, showAll ? undefined : 3).map(({ name, date, set }) => <div key={set.id} className="training-record-line">
      <strong>{name}</strong><span>{trainingSetLabel(set)} · {date}</span>
    </div>)}
    {records.length > 3 && <button type="button" className="training-text-button" aria-expanded={showAll}
      onClick={() => setShowAll(value => !value)}>{showAll ? '收起' : '查看全部 ' + records.length + ' 项'}</button>}
  </section>;
}
