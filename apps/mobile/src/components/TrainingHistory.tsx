import { useMemo, useState } from 'react';
import { bestTrainingSet, completedSets, trainingDateKey, trainingDuration, trainingPartLabel, trainingSetLabel,
  workStats, type SavedWorkout, type TrainingLoad } from '../lib/training';
import { ArrowLeftIcon, ChevronRightIcon } from './Icons';

const monthLabel = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long' });
const dateLabel = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' });
const timeLabel = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' });
const rounded = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });

export function TrainingCalendar({ history }: { history: SavedWorkout[] }) {
  const [month, setMonth] = useState(() => new Date());
  const [selected, setSelected] = useState(() => trainingDateKey(new Date()));
  const year = month.getFullYear();
  const monthNumber = month.getMonth();
  const firstDay = new Date(year, monthNumber, 1);
  const lastDay = new Date(year, monthNumber + 1, 0).getDate();
  const prefix = trainingDateKey(firstDay).slice(0, 7);
  const byDate = useMemo(() => {
    const grouped = new Map<string, SavedWorkout[]>();
    for (const item of history) grouped.set(item.date, [...(grouped.get(item.date) ?? []), item]);
    return grouped;
  }, [history]);
  const monthRecords = history.filter(item => item.date.startsWith(prefix));
  const selectedRecords = byDate.get(selected) ?? [];
  const selectedDate = new Date(`${selected}T00:00:00`);
  const today = trainingDateKey(new Date());

  function changeMonth(delta: number) {
    const date = new Date(year, monthNumber + delta, 1);
    setMonth(date);
    const first = trainingDateKey(date);
    if (first.slice(0, 7) === today.slice(0, 7)) {
      setSelected(today);
      return;
    }
    const latest = history.filter(item => item.date.slice(0, 7) === first.slice(0, 7)).at(-1);
    setSelected(latest?.date ?? first);
  }

  return <div className="training-history">
    <section className="training-card training-calendar">
      <header className="training-section-heading">
        <h2>{monthLabel.format(month)}</h2>
        <div className="training-month-nav">
          <button className="nav-icon-button" type="button" aria-label="上个月" onClick={() => changeMonth(-1)}><ArrowLeftIcon /></button>
          <button className="nav-icon-button" type="button" aria-label="下个月" onClick={() => changeMonth(1)}><ChevronRightIcon /></button>
        </div>
      </header>
      <div className="training-month-grid" key={prefix}>
        {['一', '二', '三', '四', '五', '六', '日'].map(day => <span key={day} className="training-weekday">{day}</span>)}
        {Array.from({ length: (firstDay.getDay() + 6) % 7 }, (_, index) => <span key={`offset-${index}`} aria-hidden="true" />)}
        {Array.from({ length: lastDay }, (_, index) => {
          const date = new Date(year, monthNumber, index + 1);
          const key = trainingDateKey(date);
          const labels = [...new Set((byDate.get(key) ?? []).map(item => trainingPartLabel[item.part]))];
          return <button key={key} type="button" aria-pressed={selected === key} aria-current={today === key ? 'date' : undefined}
            data-logged={labels.length > 0 || undefined}
            aria-label={`${dateLabel.format(date)}${labels.length ? '，练' + labels.join('、') : '，无训练'}`}
            onClick={() => setSelected(key)}>
            <strong>{index + 1}</strong>
            {labels.length > 0 && <small>{labels.join('·')}</small>}
          </button>;
        })}
      </div>
      <dl className="training-calendar-summary">
        <div><dt>本月训练</dt><dd>{monthRecords.length} 次</dd></div>
        <div><dt>累计时长</dt><dd>{trainingDuration(monthRecords.reduce((sum, item) => sum + item.endedAt - item.startedAt, 0))}</dd></div>
      </dl>
    </section>
    <section className="training-day-records" aria-label={`${dateLabel.format(selectedDate)}训练记录`}>
      <h2>{dateLabel.format(selectedDate)}</h2>
      {selectedRecords.length === 0 && <p className="training-empty">当天没有训练记录</p>}
      {selectedRecords.map(item => <details className="training-card training-record" key={item.id} open>
        <summary>
          <strong>{trainingPartLabel[item.part]}日</strong>
          <span><time>{timeLabel.format(item.startedAt)}</time> {trainingDuration(item.endedAt - item.startedAt)}</span>
          <ChevronRightIcon />
        </summary>
        <ol>{item.exercises.map(exercise => {
          const sets = completedSets([exercise]);
          return <li key={exercise.id}>
            <strong>{exercise.name}</strong>
            <span>{sets.map(set => (set.warmup ? '热身 ' : '') + trainingSetLabel(set)).join('、') || '未完成'}</span>
          </li>;
        })}</ol>
      </details>)}
    </section>
  </div>;
}

type ChartRow = { key: string; label: string; value: number; result: string };
function TrainingBars({ rows }: { rows: ChartRow[] }) {
  const maximum = Math.max(1, ...rows.map(row => row.value));
  return <ul className="training-bars">
    {rows.map(row => <li key={row.key}>
      <span>{row.label}</span>
      <strong>{row.result}</strong>
      <div aria-hidden="true"><span style={{ transform: `scaleX(${row.value / maximum})` }} /></div>
    </li>)}
  </ul>;
}

export function TrainingTrends({ history }: { history: SavedWorkout[] }) {
  const [exerciseId, setExerciseId] = useState('');
  const [metric, setMetric] = useState<'sets' | 'volume'>('sets');
  const [mode, setMode] = useState<TrainingLoad>();
  const catalog = useMemo(() => {
    const items = new Map<string, string>();
    for (const session of history) for (const item of session.exercises) {
      if (item.sets.some(set => set.completedAt !== null && !set.warmup)) items.set(item.id, item.name);
    }
    return items;
  }, [history]);
  const selected = catalog.has(exerciseId) ? exerciseId : catalog.keys().next().value;
  const records = history.flatMap(session => {
    const exercise = session.exercises.find(item => item.id === selected);
    return exercise ? [{ session, exercise }] : [];
  });
  const modes = new Set(records.flatMap(({ exercise }) => exercise.sets.filter(set => set.completedAt !== null && !set.warmup).map(set => set.load)));
  const activeMode = mode && modes.has(mode) ? mode : modes.values().next().value;
  const modeLabel: Record<TrainingLoad, string> = { weight: '重量', added: '额外负重', assistance: '辅助重量', bodyweight: '自重次数' };
  const points = records.flatMap(({ session, exercise }) => {
    const best = bestTrainingSet({ ...exercise, sets: exercise.sets.filter(set => set.load === activeMode) });
    return best ? [{ key: session.id, label: session.date.slice(5).replace('-', '/'),
      value: best.load === 'bodyweight' ? best.reps ?? 0 : best.weight ?? 0, result: trainingSetLabel(best) }] : [];
  }).slice(-6);
  const monday = new Date();
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7);
  const weeks = Array.from({ length: 6 }, (_, index) => {
    const start = new Date(monday);
    start.setDate(start.getDate() - (5 - index) * 7);
    const end = new Date(start);
    end.setDate(end.getDate() + 7);
    const key = trainingDateKey(start);
    const until = trainingDateKey(end);
    const value = history.filter(item => key <= item.date && item.date < until)
      .reduce((sum, item) => sum + workStats(item.exercises)[metric], 0);
    return { key, label: key.slice(5).replace('-', '/'), value, result: `${rounded.format(value)} ${metric === 'sets' ? '组' : 'kg'}` };
  });

  return <div className="training-history">
    <section className="training-card training-trend">
      <h2>单动作表现</h2>
      {!catalog.size ? <p className="training-empty">完成工作组后，这里会显示动作趋势。</p> : <>
        <div className="training-trend-fields">
          <label><span>选择动作</span><select value={selected ?? ''} onChange={event => { setExerciseId(event.target.value); setMode(undefined); }}>
            {[...catalog].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select></label>
          {modes.size > 1 && <label><span>记录方式</span><select value={activeMode ?? ''} onChange={event => setMode(event.target.value as TrainingLoad)}>
            {[...modes].map(value => <option key={value} value={value}>{modeLabel[value]}</option>)}
          </select></label>}
        </div>
        <TrainingBars rows={points} />
      </>}
    </section>
    <section className="training-card training-trend">
      <h2>每周训练量</h2>
      <div className="segmented-controls training-subtabs" data-selected={metric === 'sets' ? 0 : 1} role="group" aria-label="每周训练量指标">
        <button type="button" aria-pressed={metric === 'sets'} onClick={() => setMetric('sets')}>工作组数</button>
        <button type="button" aria-pressed={metric === 'volume'} onClick={() => setMetric('volume')}>负重训练量</button>
      </div>
      <TrainingBars rows={weeks} />
      {metric === 'volume' && <p className="training-muted">按各组重量和次数计算，自重与辅助组单独看次数。</p>}
    </section>
  </div>;
}
