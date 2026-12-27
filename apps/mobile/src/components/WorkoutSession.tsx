import { personalMotionAllowed } from '../lib/personalMotion';
import { AssistantSelect } from './AssistantSelect';
import { DisclosurePanel } from './DisclosurePanel';
import { useEffect, useId, useRef, useState, type ChangeEvent } from 'react';
import { completedSets, makeTrainingSet, trainingDuration, trainingPartLabel, trainingSetLabel, type SavedWorkout,
  type TrainingExercise, type TrainingLoad, type TrainingRest, type TrainingSet, type Workout } from '../lib/training';
import { CheckIcon, ChevronDownIcon, MoreIcon, PlusIcon, TrashIcon } from './Icons';
import type { TrainingTemplates } from '../lib/training';
import { bestFor, improvements, repeatCandidate, repeatSet, replaceRemaining, type TrainingBests } from '../lib/workoutProgress';
import { ReplacementSheet } from './TrainingProgress';

export type SetEdits = Partial<Pick<TrainingSet, 'reps' | 'weight' | 'load' | 'warmup'>>;
const loadLabels: Record<TrainingLoad, string> = { weight: '负重', bodyweight: '自重', added: '额外负重', assistance: '辅助重量' };
const bodyweightModes = ['bodyweight', 'added', 'assistance'] as const;

function parsedNumber(event: ChangeEvent<HTMLInputElement>) {
  const value = event.currentTarget.valueAsNumber;
  return Number.isFinite(value) ? value : null;
}

function WorkoutSetRow({ item, set, number, previous, sharedLoad, next, change, toggle, remove }: {
  item: TrainingExercise;
  set: TrainingSet;
  number: number;
  previous?: TrainingSet;
  sharedLoad?: TrainingLoad;
  next: boolean;
  change: (edits: SetEdits) => void;
  toggle: () => void;
  remove: () => void;
}) {
  const [showOptions, setShowOptions] = useState(false);
  const optionsId = useId();
  const complete = set.completedAt !== null;
  const canEditOptions = !complete;
  const last = previous?.completedAt != null ? previous : undefined;
  const loadHint = !sharedLoad && (set.load === 'assistance' ? '辅助' : set.load === 'added' ? '加重' : undefined);
  const index = <>
    <span className="training-set-index"><strong>{number}</strong>{canEditOptions && <MoreIcon aria-hidden="true" />}</span>
    {(set.warmup || loadHint) && <small className="training-set-caption">
      {set.warmup && '热身'}{set.warmup && loadHint && ' · '}{loadHint}
    </small>}
  </>;
  return <div className="training-set" data-complete={complete || undefined} data-next={next || undefined}>
    <div className="training-set-line">
      {canEditOptions ? <button className="training-set-number" type="button"
        aria-label={`${item.name} 第 ${number} 组设置`} aria-expanded={showOptions} aria-controls={optionsId}
        onClick={() => setShowOptions(value => !value)}>{index}</button>
        : <span className="training-set-number">{index}</span>}
      <span className="training-set-previous" data-previous={last ? true : undefined} aria-label={last ? trainingSetLabel(last) : '无上次记录'}
        title={last ? trainingSetLabel(last) : undefined}>
        {last ? <>{last.load === 'assistance' && <small>辅助</small>}<span>{last.load === 'added' && '+'}{last.load === 'bodyweight'
          ? `${last.reps} 次` : `${last.weight} × ${last.reps}`}</span></> : '—'}
      </span>
      {set.load === 'bodyweight' ? <span className="training-bodyweight">自重</span>
        : complete ? <span className="training-result-value" aria-label={loadLabels[set.load] + ' ' + set.weight + ' kg'}>{set.weight}</span>
        : <input key={set.load} type="number" min="0" step="any" inputMode="decimal" enterKeyHint="next"
          aria-label={`${item.name} 第 ${number} 组${loadLabels[set.load]}`}
          defaultValue={set.weight ?? ''} placeholder="—" onChange={event => change({ weight: parsedNumber(event) })} />}
      {complete ? <span className="training-result-value" aria-label={set.reps + ' 次'}>{set.reps}</span>
        : <input type="number" min="1" step="1" inputMode="numeric" enterKeyHint="done"
        aria-label={`${item.name} 第 ${number} 组次数`} defaultValue={set.reps ?? ''}
        placeholder="—" onChange={event => change({ reps: parsedNumber(event) })} />}
      <button className="training-set-check" type="button"
        aria-label={`${item.name} 第 ${number} 组${complete ? '撤销完成' : '完成'}`} aria-pressed={complete}
        onClick={() => { if (!complete) setShowOptions(false); toggle(); }}>
        <span><CheckIcon aria-hidden="true" /></span>
      </button>
    </div>
    {canEditOptions && <DisclosurePanel id={optionsId} open={showOptions}><div className="training-set-options">
      <label className="training-checkbox"><input type="checkbox" checked={set.warmup}
        onChange={event => change({ warmup: event.target.checked })} />热身组</label>
      {item.bodyweight && <AssistantSelect aria-label={`第 ${number} 组负重方式`} value={set.load}
        onValueChange={value => change({ load: value as TrainingLoad, weight: null })}>
        {bodyweightModes.map(load => <option key={load} value={load}>{loadLabels[load]}</option>)}
      </AssistantSelect>}
      {item.sets.length > 1 && <button className="nav-icon-button" type="button" aria-label={`移除${item.name}第 ${number} 组`} onClick={remove}><TrashIcon /></button>}
    </div></DisclosurePanel>}
  </div>;
}

export function WorkoutSession({ workout, previous, templates, records, onReplace, onChange, onPatchSet, onToggleSet, onFinish }: {
  workout: Workout;
  templates: TrainingTemplates;
  records: TrainingBests;
  onReplace: (change: (current: Workout) => Workout) => Promise<void>;
  previous: ReadonlyMap<string, TrainingExercise>;
  onChange: (change: (current: Workout) => Workout) => void;
  onPatchSet: (exerciseId: string, setId: string, change: SetEdits) => void;
  onToggleSet: (exerciseId: string, setId: string) => void;
  onFinish: () => void;
}) {
  const exercisePanelId = useId();
  const [replacing, setReplacing] = useState<TrainingExercise>();
  const [disclosure, setDisclosure] = useState(() => {
    const first = workout.exercises.find(item => item.sets.some(set => set.completedAt === null))?.id;
    return { open: first, visited: new Set(first ? [first] : []) };
  });
  const done = completedSets(workout.exercises).length;
  const total = workout.exercises.reduce((sum, item) => sum + item.sets.length, 0);
  return <div className="training-session">
    <section className="training-session-summary">
      <div className="training-section-heading">
        <h2>{trainingPartLabel[workout.part]}日训练</h2>
        <button type="button" className="training-text-button" onClick={onFinish}>结束训练</button>
      </div>
      <div className="training-progress-copy"><span>已完成 {done}/{total} 组</span><WorkoutElapsed start={workout.startedAt} /></div>
      <div className="training-meter" role="progressbar" aria-label="训练组数进度" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
        <span style={{ transform: `scaleX(${total ? done / total : 0})` }} />
      </div>
    </section>
    <div className="training-card training-exercise-list">
      {workout.exercises.map((item, index) => {
        const expanded = disclosure.open === item.id;
        const completed = completedSets([item]).length;
        const load = item.sets[0]?.load;
        const sharedLoad = item.sets.every(set => set.load === load) ? load : undefined;
        const weightLabel = sharedLoad === 'assistance' ? '辅助 kg' : sharedLoad === 'added' ? '负重 kg'
          : sharedLoad === 'bodyweight' ? '重量' : '重量 kg';
        const pending = item.sets.find(set => set.completedAt === null);
        const nextSet = pending?.id;
        const copy = repeatCandidate(item);
        const prior = bestFor(records, item, pending?.load ?? load ?? 'weight');
        const improvement = improvements({ date: workout.date, exercises: [item] }, records)[0];
        const panelId = `${exercisePanelId}-${index}`;
        return <section className="training-exercise" key={item.id}>
          <button type="button" className="training-exercise-title" aria-expanded={expanded} aria-controls={panelId}
            onClick={() => setDisclosure(current => current.open === item.id
              ? { ...current, open: undefined }
              : { open: item.id, visited: new Set(current.visited).add(item.id) })}>
            <span className="training-exercise-index">{completed === item.sets.length ? <CheckIcon aria-hidden="true" /> : index + 1}</span>
            <span><strong>{item.name}</strong><small>{item.rest ? `组歇 ${item.rest} 秒` : '无组歇'}</small></span>
            <small className="training-exercise-count">{completed}/{item.sets.length} 组</small>
            <ChevronDownIcon aria-hidden="true" />
          </button>
          <div className="training-disclosure disclosure-motion" id={panelId} data-expanded={expanded} inert={!expanded}>
            <div className="training-disclosure-content">
              {disclosure.visited.has(item.id) && <div className="training-sets">
                {(improvement || prior) && <p className="training-best-hint" data-record={!!improvement}>
                  {improvement ? '刷新个人最佳 · ' + trainingSetLabel(improvement.set) : '个人最佳 · ' + trainingSetLabel(prior!.set)}
                </p>}
                <div className="training-set-line training-set-head" aria-hidden="true">
                  <span>组别</span><span>上次</span><span>{weightLabel}</span><span>次数</span><span>完成</span>
                </div>
                {item.sets.map((set, setIndex) => <WorkoutSetRow key={set.id + ':' + (set.completedAt !== null)} item={item} set={set} number={setIndex + 1}
                  sharedLoad={sharedLoad} next={set.id === nextSet}
                  previous={previous.get(item.id)?.sets[setIndex]} change={edits => onPatchSet(item.id, set.id, edits)}
                  toggle={() => onToggleSet(item.id, set.id)} remove={() => onChange(current => ({
                    ...current, exercises: current.exercises.map(value => value.id === item.id && value.sets.length > 1
                      ? { ...value, sets: value.sets.filter(entry => entry.id !== set.id || entry.completedAt !== null) } : value),
                  }))} />)}
                {copy && <button className="training-repeat-set training-text-button" type="button" onClick={() =>
                  onChange(current => repeatSet(current, item.id, copy.next.id, Date.now()))}>
                  照上组完成第 {copy.index + 1} 组 · {trainingSetLabel(copy.previous)}
                </button>}
                <div className="training-set-actions">
                {nextSet && <button type="button" className="training-text-button" onClick={() => setReplacing(item)}>仅本次替换</button>}
                <button type="button" className="training-text-button" disabled={item.sets.length >= 99} onClick={() => onChange(current => ({
                  ...current, exercises: current.exercises.map(value => value.id === item.id && value.sets.length < 99
                    ? { ...value, sets: [...value.sets, makeTrainingSet(value.bodyweight, value.sets.at(-1))] } : value),
                }))}><PlusIcon />添加一组</button>
                </div>
              </div>}
            </div>
          </div>
        </section>;
      })}
    </div>
    {replacing && <ReplacementSheet item={replacing} workout={workout} templates={templates} previous={previous}
      onClose={() => setReplacing(undefined)} onSwap={async choice => {
        await onReplace(current => {
          const next = replaceRemaining(current, replacing.id, choice);
          if (next === current) throw new Error('请改用本次训练里还没有的动作。');
          return next;
        });
        setDisclosure(current => ({ open: choice.id, visited: new Set(current.visited).add(choice.id) }));
      }} />}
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
  onAdjust: (seconds: number | 'repeat') => void;
  onDismiss: () => Promise<void>;
}) {
  const panel = useRef<HTMLElement>(null);
  const dismissing = useRef(false);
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
  function dismiss() {
    if (dismissing.current) return;
    const element = panel.current;
    if (!element?.animate || !personalMotionAllowed()) {
      void onDismiss();
      return;
    }
    dismissing.current = true;
    element.inert = true;
    const animation = element.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: 130, easing: 'ease-out', fill: 'forwards',
    });
    void animation.finished.catch(() => undefined).then(onDismiss).finally(() => {
      animation.cancel();
      element.inert = false;
      dismissing.current = false;
    });
  }
  return <section ref={panel} className="training-rest" aria-label="组歇计时" data-finished={remaining === 0}>
    {remaining > 0 ? <div className="training-rest-time"><span>组歇</span>
      <output role="timer" aria-label="剩余组歇时间" aria-live="off">{display}</output></div>
      : <div className="training-rest-ready" role="status"><CheckIcon aria-hidden="true" />组歇结束</div>}
    <div className="training-rest-actions">
      {!remaining && <button type="button" className="secondary-button" onClick={() => onAdjust('repeat')}>再计一轮</button>}
      {remaining > 0 && <div className="training-rest-adjust" role="group" aria-label="调整组歇">
        <button type="button" className="training-text-button" aria-label="减少组歇 30 秒" onClick={() => onAdjust(-30)}>−30 秒</button>
        <button type="button" className="training-text-button" aria-label="增加组歇 30 秒" onClick={() => onAdjust(30)}>+30 秒</button>
      </div>}
      <button type="button" className="training-text-button" onClick={dismiss}>{remaining ? '跳过' : '收起'}</button>
    </div>
    {remaining > 0 && <div className="training-meter training-rest-meter" aria-hidden="true">
      <span style={{ transform: `scaleX(${Math.min(1, remaining / rest.seconds)})` }} />
    </div>}
  </section>;
}

export function previousTrainingExercises(history: SavedWorkout[]): ReadonlyMap<string, TrainingExercise> {
  const result = new Map<string, TrainingExercise>();
  for (const workout of history) for (const item of workout.exercises) {
    if (completedSets([item]).length) result.set(item.id, item);
  }
  return result;
}
