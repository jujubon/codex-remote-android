import { TrainingArt } from './TrainingArt';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TrainingPhotoEvidence } from '@codex-mobile/protocol';
import { beginWorkout, completedSets, completeTrainingSet, finishWorkout, nextTrainingPart,
  trainingDateKey, trainingPartLabel, trainingParts, updateWorkoutSet, validTrainingSet,
  type ExerciseTemplate, type TrainingPart, type TrainingRest, type Workout } from '../lib/training';
import { requestTrainingNotifications, supportsTrainingNotifications, trainingNotificationStatus,
  updateTrainingRestNotification } from '../lib/trainingNotifications';
import { closeActiveTraining, loadTraining, saveActiveTraining, saveTrainingTemplates, TrainingDatabaseBlockedError } from '../lib/trainingStore';
import type { RemoteConfig } from '../lib/configStore';
import { ConfirmationDialog } from './ConfirmationDialog';
import { useHomeNoticeClearance } from './HomeNoticeStack';
import { ArrowLeftIcon, CheckIcon, ChevronRightIcon, DumbbellIcon, EditIcon, SettingsIcon } from './Icons';
import { TrainingBackupSheet } from './TrainingBackupSheet';
import { publishWidgetTraining } from '../lib/todayWidget';
import { TrainingCalendar } from './TrainingHistory';
import { TrainingReview } from './TrainingReview';
import { SessionTrends } from './TrainingProgress';
import { changeRest, personalBests } from '../lib/workoutProgress';
import { TrainingTemplateSheet } from './TrainingTemplateSheet';
import { previousTrainingExercises, WorkoutRestPanel, WorkoutSession, type SetEdits } from './WorkoutSession';
import './training.css';
import './training-progress.css';

type TrainingData = Awaited<ReturnType<typeof loadTraining>>;
const trainingViews = [{ id: 'today', title: '今天' }, { id: 'calendar', title: '日历' }, { id: 'review', title: '分析' }] as const;
type TrainingView = typeof trainingViews[number]['id'];
let trainingWrites = Promise.resolve();
const trainingDayLabel = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' });

export function TrainingScreen({ onBack, onBodyRecords, startInAnalysis, reviewConfig, reviewScope, reviewUnavailable, copilotAvailable,
  photoEvidence, onRemovePhotoEvidence, backupComputer }: {
  onBack?: () => void; reviewConfig?: RemoteConfig; reviewScope?: string; reviewUnavailable?: string;
  onBodyRecords?: () => void; startInAnalysis?: boolean; copilotAvailable?: boolean;
  photoEvidence?: TrainingPhotoEvidence; onRemovePhotoEvidence?: () => void;
  backupComputer?: RemoteConfig;
}) {
  const [view, setView] = useState<TrainingView>(startInAnalysis ? 'review' : 'today');
  const [today, setToday] = useState(() => trainingDateKey(new Date()));
  const [selection, selectPart] = useState<{ date: string; part: TrainingPart }>();
  const [data, setData] = useState<TrainingData>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notificationError, setNotificationError] = useState(false);
  const [notificationStatus, setNotificationStatus] = useState<{ display: boolean; exact: boolean }>();
  const [saved, setSaved] = useState(false);
  const [editing, setEditing] = useState<TrainingPart>();
  const [confirming, setConfirming] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);
  const current = useRef<TrainingData | undefined>(undefined);
  const scroller = useRef<HTMLDivElement>(null);
  const footer = useRef<HTMLElement>(null);
  useHomeNoticeClearance(footer);
  const notificationSupported = supportsTrainingNotifications();
  const latest = useMemo(() => previousTrainingExercises(data?.history ?? []), [data?.history]);
  const records = useMemo(() => personalBests(data?.history ?? []), [data?.history]);

  const receive = useCallback((next: TrainingData) => { current.current = next; setData(next); }, []);
  useEffect(() => {
    if (data) publishWidgetTraining(data.history, data.active);
  }, [data?.history, data?.active]);
  const notify = useCallback((rest: TrainingRest | null) => {
    void updateTrainingRestNotification(rest).then(() => setNotificationError(false), () => setNotificationError(true));
  }, []);
  const read = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      await trainingWrites;
      const next = await loadTraining();
      setSaved(false);
      receive(next);
      const rest = next.active?.rest;
      if (rest && rest.endsAt > Date.now()) notify(rest);
    }
    catch (failure) { setError(failure instanceof TrainingDatabaseBlockedError
      ? failure.message : '无法读取手机上的训练记录。'); }
    finally { setLoading(false); }
  }, [notify, receive]);
  useEffect(() => { void read(); }, [read]);
  useEffect(() => {
    let timer: number;
    function syncDate() {
      window.clearTimeout(timer);
      const now = new Date();
      setToday(trainingDateKey(now));
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      timer = window.setTimeout(syncDate, midnight.getTime() - now.getTime());
    }
    syncDate();
    document.addEventListener('visibilitychange', syncDate);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', syncDate);
    };
  }, []);
  useEffect(() => {
    if (!notificationSupported) return;
    const check = () => {
      if (document.hidden) return;
      void trainingNotificationStatus().then(setNotificationStatus).catch(() => setNotificationError(true));
    };
    check();
    document.addEventListener('visibilitychange', check);
    return () => document.removeEventListener('visibilitychange', check);
  }, [notificationSupported]);
  const rest = data?.active?.rest;
  useEffect(() => { if (view !== 'today') scroller.current?.scrollTo({ top: 0 }); }, [view]);

  function enqueue(action: (value: TrainingData) => Promise<void>) {
    const next = trainingWrites.then(async () => {
      if (!current.current) return;
      setError('');
      await action(current.current);
    });
    trainingWrites = next.catch(reason => { setError(reason instanceof Error ? reason.message : '训练记录保存失败，请重试。'); });
    return next;
  }

  function persistChange(change: (workout: Workout) => Workout) {
    return enqueue(async value => {
      const active = value.active;
      if (!active) return;
      const changed = change(active);
      if (changed === active) return;
      const next = { ...changed, revision: active.revision + 1 };
      await saveActiveTraining(next, active);
      receive({ ...value, active: next });
      if (next.rest !== active.rest) notify(next.rest);
    });
  }

  function saveChange(change: (workout: Workout) => Workout) {
    return persistChange(change).catch(() => undefined);
  }

  function patchSet(exerciseId: string, setId: string, change: SetEdits) {
    saveChange(workout => updateWorkoutSet(workout, exerciseId, setId, change));
  }

  function toggleSet(exerciseId: string, setId: string) {
    saveChange(workout => {
      const item = workout.exercises.find(entry => entry.id === exerciseId);
      const set = item?.sets.find(entry => entry.id === setId);
      if (!item || !set) return workout;
      const now = Date.now();
      // A fast double tap must not undo a set just committed by the first tap.
      if (set.completedAt !== null) {
        if (now - set.completedAt < 450) return workout;
        return { ...updateWorkoutSet(workout, exerciseId, setId, { completedAt: null }),
          rest: workout.rest?.setId === setId ? null : workout.rest };
      }
      if (!validTrainingSet(set)) throw new Error(set.load === 'bodyweight' ? '请先填写这一组的次数。' : '请先填写这一组的重量和次数。');
      return completeTrainingSet(workout, item, set, now);
    });
  }

  function start(part: TrainingPart) {
    void enqueue(async value => {
      if (value.active) return;
      const active = beginWorkout(part, value.templates[part], value.history, Date.now());
      await saveActiveTraining(active, null);
      receive({ ...value, active });
      setSaved(false);
      setView('today');
      scroller.current?.scrollTo({ top: 0 });
    }).catch(() => undefined);
  }

  async function finish() {
    await enqueue(async value => {
      if (!value.active) return;
      const hasSets = completedSets(value.active.exercises).length > 0;
      const record = hasSets ? finishWorkout(value.active, Date.now()) : undefined;
      await closeActiveTraining(value.active, record);
      const history = record ? [...value.history, record] : value.history;
      receive({ ...value, active: null, history });
      notify(null);
      selectPart(undefined);
      setSaved(hasSets);
      scroller.current?.scrollTo({ top: 0 });
    });
  }

  function saveTemplate(part: TrainingPart, exercises: ExerciseTemplate[]) {
    return enqueue(async value => {
      const templates = { ...value.templates, [part]: exercises };
      await saveTrainingTemplates(templates);
      receive({ ...value, templates });
    });
  }

  async function allowReminders() {
    try {
      const status = await requestTrainingNotifications();
      setNotificationStatus(status);
      const currentRest = current.current?.active?.rest;
      if (status.display && currentRest && currentRest.endsAt > Date.now()) notify(currentRest);
      else setNotificationError(false);
    } catch { setNotificationError(true); }
  }

  const lastWorkout = data?.history.at(-1);
  const completedToday = lastWorkout?.date === today ? lastWorkout.part : undefined;
  const selectedPart = selection?.date === today ? selection.part : undefined;
  const recommended = completedToday ? undefined : nextTrainingPart(data?.history ?? [], today);
  const part = selectedPart ?? (recommended === 'rest' ? undefined : recommended);
  const todayTitle = part ? `今天练${trainingPartLabel[part]}`
    : completedToday ? `今天已练${trainingPartLabel[completedToday]}` : '今天休息';
  const plan = part && data ? data.templates[part] : undefined;
  const didComplete = data?.active && completedSets(data.active.exercises).length > 0;
  return <main className="app-screen training-screen">
    <header className="top-bar main-top-bar training-top-bar">
      <div className="training-identity">
        {onBack && <button className="nav-icon-button" type="button" aria-label="返回连接设置" onClick={onBack}><ArrowLeftIcon /></button>}
        <span className="training-title-icon"><DumbbellIcon /></span>
        <h1>健身</h1>
      </div>
      <div className="training-header-actions">
        {data?.active && view !== 'today' && <button className="secondary-button" type="button" onClick={() => setView('today')}>继续训练</button>}
        <button className="nav-icon-button" type="button" aria-label="健身备份与恢复" onClick={() => setBackupOpen(true)}><SettingsIcon /></button>
      </div>
    </header>
    <div className="training-scroll" ref={scroller}>
      <div className="segmented-controls training-subtabs" data-selected={trainingViews.findIndex(item => item.id === view)}
        role="group" aria-label="训练页面">
        {trainingViews.map(item => <button key={item.id} type="button" aria-pressed={view === item.id}
          onClick={() => { setView(item.id); scroller.current?.scrollTo({ top: 0 }); }}>{item.title}</button>)}
      </div>
      {error && <div className="training-error" role="alert"><span>{error}</span>
        {!data && <button type="button" className="secondary-button" onClick={() => void read()}>重新读取</button>}</div>}
      {loading && !data && <div className="training-card initial-read"><p className="training-muted" role="status">正在读取训练记录…</p></div>}
      {view === 'today' && data && (data.active ? <>
        <WorkoutSession workout={data.active} previous={latest} onChange={saveChange} onPatchSet={patchSet}
          templates={data.templates} records={records} onReplace={persistChange}
          onToggleSet={toggleSet} onFinish={() => setConfirming(true)} />
        {notificationSupported && (notificationError || (notificationStatus && (!notificationStatus.display || !notificationStatus.exact))) &&
          <div className="training-reminder">
            <p>{notificationError ? '组歇提醒暂未设置成功。' : !notificationStatus?.display ? '允许通知后，切出 App 也能收到组歇提醒。'
              : '允许精确定时后，锁屏提醒更准时。'}</p>
            <button type="button" className="secondary-button" onClick={() => void allowReminders()}>
              {!notificationStatus?.display ? '允许通知' : notificationStatus.exact ? '重试提醒' : '设置准时提醒'}
            </button>
          </div>}
      </> : <>
        {saved && <div className="training-saved" role="status"><CheckIcon />训练已保存
          <button type="button" onClick={() => { setView('calendar'); setSaved(false); }}>查看日历</button></div>}
        {saved && lastWorkout && <SessionTrends history={data.history} onReview={() => setView('review')} />}
        <section className="training-today">
          <div className="training-today-heading">
            <TrainingArt />
            <h2>{todayTitle}</h2>
            <p>{trainingDayLabel.format(new Date(`${today}T00:00:00`))}</p>
          </div>
          <div className="segmented-controls training-part-picker" role="group" aria-label="今天训练部位"
            data-selected={part ? trainingParts.indexOf(part) : -1}>
            {trainingParts.map(value => <button key={value} type="button" aria-pressed={part === value} onClick={() => {
              selectPart(selectedPart === value ? undefined : { date: today, part: value });
              setSaved(false);
            }}>
              {trainingPartLabel[value]}
            </button>)}
          </div>
          {part && plan && <div className="training-card training-plan">
            <div className="training-section-heading training-plan-heading">
              <div><h3>{trainingPartLabel[part]}日动作</h3><p>{plan.length} 个动作，共 {plan.reduce((sum, item) => sum + item.sets, 0)} 组</p></div>
              <button className="training-text-button" type="button" onClick={() => setEditing(part)}><EditIcon />编辑模板</button>
            </div>
            <ol className="training-exercise-preview">{plan.map(item => <li key={item.id}>
              <span>{item.name}</span>
              <small>{item.sets} 组 <span>{item.rest ? `${item.rest} 秒组歇` : '无组歇'}</span></small>
            </li>)}</ol>
          </div>}
        </section>
      </>)}
      {view === 'calendar' && data && <TrainingCalendar history={data.history} />}
      {view === 'review' && data &&
        <TrainingReview history={data.history} today={today} onBodyRecords={onBodyRecords}
          photoEvidence={photoEvidence} onRemovePhotoEvidence={onRemovePhotoEvidence}
          config={reviewConfig} scope={reviewScope} copilotAvailable={copilotAvailable}
          unavailable={reviewUnavailable ?? (!reviewConfig ? '连接电脑后可使用训练分析。' : undefined)} />
      }
    </div>
    <footer ref={footer}>
      {view === 'today' && part && plan && !data?.active && <div className="training-start-bar">
        <button className="primary-button training-start" type="button" onClick={() => start(part)}>
          开始{trainingPartLabel[part]}日训练<ChevronRightIcon />
        </button>
      </div>}
      {view === 'today' && rest && <WorkoutRestPanel key={rest.setId} rest={rest}
        onAdjust={seconds => saveChange(workout => changeRest(workout, rest.setId, seconds, Date.now()))}
        onDismiss={() => saveChange(workout => workout.rest?.setId === rest.setId ? { ...workout, rest: null } : workout)} />}
    </footer>
    {backupOpen && <TrainingBackupSheet computer={backupComputer} onImported={read} onClose={() => setBackupOpen(false)} />}
    {editing && data && <TrainingTemplateSheet key={editing} title={`编辑${trainingPartLabel[editing]}日模板`}
      exercises={data.templates[editing]} onSave={exercises => saveTemplate(editing, exercises)} onClose={() => setEditing(undefined)} />}
    {confirming && <ConfirmationDialog title={didComplete ? '结束这次训练？' : '结束空白训练？'} icon={<CheckIcon />}
      confirmLabel={didComplete ? '结束并保存' : '结束训练'} onConfirm={finish} onClose={() => setConfirming(false)}>
      <p>{didComplete ? '已完成的组将计入训练历史，未完成的组也会在详情里保留。' : '这次还没有完成任何一组，结束后不计入训练历史。'}</p>
    </ConfirmationDialog>}
  </main>;
}
