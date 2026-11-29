import { useEffect, useState, type ChangeEvent } from 'react';
import { completedSets, makeTrainingSet, trainingDuration, trainingPartLabel, trainingSetLabel, type SavedWorkout,
  type TrainingExercise, type TrainingLoad, type TrainingRest, type TrainingSet, type Workout } from '../lib/training';
import { CheckIcon, ChevronDownIcon, PlusIcon, TrashIcon } from './Icons';

export type SetEdits = Partial<Pick<TrainingSet, 'reps' | 'weight' | 'load' | 'warmup'>>;
const loadLabels: Record<TrainingLoad, string> = { weight: '负重', bodyweight: '自重', added: '额外负重', assistance: '辅助重量' };
const bodyweightModes = ['bodyweight', 'added', 'assistance'] as const;

function parsedNumber(event: ChangeEvent<HTMLInputElement>) {
  const value = event.currentTarget.valueAsNumber;
  return Number.isFinite(value) ? value : null;
}

function WorkoutSetRow({ item, set, number, previous, change, toggle, remove }: {
  item: TrainingExercise;
  set: TrainingSet;
  number: number;
  previous?: TrainingSet;
  change: (edits: SetEdits) => void;
  toggle: () => void;
  remove: () => void;
}) {
  const complete = set.completedAt !== null;
  return <div className="training-set" data-complete={complete || undefined}>
    <div className="training-set-caption">
      <strong>第 {number} 组</strong>
      <small>上次 {previous?.completedAt != null ? trainingSetLabel(previous) : '—'}</small>
    </div>
    <div className="training-set-fields">
      {set.load === 'bodyweight' ? <span className="training-bodyweight">自重</span>
        : <label key={set.load}><span>{loadLabels[set.load]}（kg）</span><input type="number" min="0" step="any" inputMode="decimal" disabled={complete}
          aria-label={`${item.name} 第 ${number} 组${loadLabels[set.load]}`}
          defaultValue={set.weight ?? ''} placeholder="—" onChange={event => change({ weight: parsedNumber(event) })} /></label>}
      <label><span>次数</span><input type="number" min="1" step="1" inputMode="numeric" disabled={complete}
        aria-label={`${item.name} 第 ${number} 组次数`} defaultValue={set.reps ?? ''}
        placeholder="—" onChange={event => change({ reps: parsedNumber(event) })} /></label>
      <button className={complete ? 'secondary-button training-completed' : 'primary-button'} type="button"
        aria-label={`${item.name} 第 ${number} 组${complete ? '撤销完成' : '完成'}`} aria-pressed={complete} onClick={toggle}>
        <CheckIcon />{complete ? '已完成' : '完成'}
      </button>
    </div>
    <div className="training-set-options">
      <label className="training-checkbox"><input type="checkbox" checked={set.warmup} disabled={complete}
        onChange={event => change({ warmup: event.target.checked })} />热身组</label>
      {item.bodyweight && <select aria-label={`第 ${number} 组负重方式`} value={set.load} disabled={complete}
        onChange={event => change({ load: event.target.value as TrainingLoad, weight: null })}>
        {bodyweightModes.map(load => <option key={load} value={load}>{loadLabels[load]}</option>)}
      </select>}
      {!complete && item.sets.length > 1 && <button className="nav-icon-button" type="button" aria-label={`移除${item.name}第 ${number} 组`} onClick={remove}><TrashIcon /></button>}
    </div>
  </div>;
}

export function WorkoutSession({ workout, previous, onChange, onPatchSet, onToggleSet, onFinish }: {
  workout: Workout;
  previous: ReadonlyMap<string, TrainingExercise>;
  onChange: (change: (current: Workout) => Workout) => void;
  onPatchSet: (exerciseId: string, setId: string, change: SetEdits) => void;
  onToggleSet: (exerciseId: string, setId: string) => void;
  onFinish: () => void;
}) {
  const [open, setOpen] = useState<string | null>(() => workout.exercises.find(item => item.sets.some(set => set.completedAt === null))?.id ?? null);
  const done = completedSets(workout.exercises).length;
  const total = workout.exercises.reduce((sum, item) => sum + item.sets.length, 0);
  return <div className="training-session">
    <section className="training-card training-session-summary">
      <div className="training-section-heading">
        <h2>{trainingPartLabel[workout.part]}日训练</h2>
        <button type="button" className="secondary-button" onClick={onFinish}>结束训练</button>
      </div>
      <div className="training-progress-copy"><span>已完成 {done}/{total} 组</span><WorkoutElapsed start={workout.startedAt} /></div>
      <progress max={total} value={done} aria-label="训练组数进度" />
    </section>
    {workout.exercises.map((item, index) => {
      const expanded = open === item.id;
      const completed = completedSets([item]).length;
      return <section className="training-card training-exercise" key={item.id}>
        <button type="button" className="training-exercise-title" aria-expanded={expanded}
          onClick={() => setOpen(expanded ? null : item.id)}>
          <span className="training-exercise-index">{index + 1}</span>
          <span><strong>{item.name}</strong><small>{completed}/{item.sets.length} 组 · 组歇 {item.rest} 秒</small></span>
          <ChevronDownIcon />
        </button>
        {expanded && <div className="training-sets">
          {item.sets.map((set, setIndex) => <WorkoutSetRow key={set.id} item={item} set={set} number={setIndex + 1}
            previous={previous.get(item.id)?.sets[setIndex]} change={edits => onPatchSet(item.id, set.id, edits)}
            toggle={() => onToggleSet(item.id, set.id)} remove={() => onChange(current => ({
              ...current, exercises: current.exercises.map(value => value.id === item.id && value.sets.length > 1
                ? { ...value, sets: value.sets.filter(entry => entry.id !== set.id || entry.completedAt !== null) } : value),
            }))} />)}
          <button type="button" className="secondary-button training-add-set" disabled={item.sets.length >= 99} onClick={() => onChange(current => ({
            ...current, exercises: current.exercises.map(value => value.id === item.id && value.sets.length < 99
              ? { ...value, sets: [...value.sets, makeTrainingSet(value.bodyweight, value.sets.at(-1))] } : value),
          }))}><PlusIcon />添加一组</button>
        </div>}
      </section>;
    })}
  </div>;
}

function WorkoutElapsed({ start }: { start: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <span>{trainingDuration(now - start)}</span>;
}

export function WorkoutRestPanel({ rest, onAdjust, onDismiss }: {
  rest: TrainingRest;
  onAdjust: (seconds: number) => void;
  onDismiss: () => void;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let timer: number;
    function tick() {
      const current = Date.now();
      const remaining = rest.endsAt - current;
      setNow(current);
      if (remaining > 0) timer = window.setTimeout(tick, (remaining % 1000 || 1000) + 10);
    }
    tick();
    return () => window.clearTimeout(timer);
  }, [rest.endsAt]);
  const remaining = Math.max(0, Math.ceil((rest.endsAt - now) / 1000));
  const display = `${String(Math.floor(remaining / 60)).padStart(2, '0')}:${String(remaining % 60).padStart(2, '0')}`;
  return <section className="training-rest" aria-label="组歇计时">
    <div className="training-rest-time"><span role="status">{remaining ? '组歇' : '组歇结束'}</span>
      <output role="timer" aria-live="off">{display}</output></div>
    <div className="training-rest-actions">
      {remaining > 0 && <>
        <button type="button" className="secondary-button" aria-label="减少组歇 30 秒" onClick={() => onAdjust(-30)}>−30 秒</button>
        <button type="button" className="secondary-button" aria-label="增加组歇 30 秒" onClick={() => onAdjust(30)}>+30 秒</button>
      </>}
      <button type="button" className="secondary-button" onClick={onDismiss}>{remaining ? '跳过' : '收起'}</button>
    </div>
  </section>;
}

export function previousTrainingExercises(history: SavedWorkout[]): ReadonlyMap<string, TrainingExercise> {
  const result = new Map<string, TrainingExercise>();
  for (const workout of history) for (const item of workout.exercises) {
    if (completedSets([item]).length) result.set(item.id, item);
  }
  return result;
}
