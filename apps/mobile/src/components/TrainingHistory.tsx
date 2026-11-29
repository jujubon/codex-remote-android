import { AssistantSelect } from './AssistantSelect';
import { useMemo, useState } from 'react';
import { bestTrainingSet, completedSets, trainingDateKey, trainingDuration, trainingPartLabel, trainingParts, trainingSetLabel,
  workStats, type SavedWorkout, type TrainingLoad } from '../lib/training';
import { ChevronRightIcon } from './Icons';

const monthLabel = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long' });
const dateLabel = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' });
const weekdayLabel = new Intl.DateTimeFormat('zh-CN', { weekday: 'long' });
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
  const monthDuration = trainingDuration(monthRecords.reduce((sum, item) => sum + item.endedAt - item.startedAt, 0));
  const selectedRecords = byDate.get(selected) ?? [];
  const selectedDate = new Date(`${selected}T00:00:00`);
  const today = trainingDateKey(new Date());

  function goToToday() {
    const now = new Date();
    setMonth(now);
    setSelected(trainingDateKey(now));
  }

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
          <button className="nav-icon-button training-month-prev" type="button" aria-label="上个月" onClick={() => changeMonth(-1)}><ChevronRightIcon /></button>
          <button className="training-text-button" type="button" aria-label="回到今天" onClick={goToToday}>今天</button>
          <button className="nav-icon-button" type="button" aria-label="下个月" onClick={() => changeMonth(1)}><ChevronRightIcon /></button>
        </div>
      </header>
      <div className="training-month-grid" key={prefix}>
        {['一', '二', '三', '四', '五', '六', '日'].map(day => <span key={day} className="training-weekday">{day}</span>)}
        {Array.from({ length: (firstDay.getDay() + 6) % 7 }, (_, index) => <span key={`offset-${index}`} aria-hidden="true" />)}
        {Array.from({ length: lastDay }, (_, index) => {
          const date = new Date(year, monthNumber, index + 1);
          const key = trainingDateKey(date);
          const sessions = byDate.get(key) ?? [];
          const parts = trainingParts.filter(part => sessions.some(item => item.part === part));
          return <button key={key} type="button" aria-pressed={selected === key} aria-current={today === key ? 'date' : undefined}
            aria-label={`${dateLabel.format(date)}${parts.length ? '，练' + parts.map(part => trainingPartLabel[part]).join('、') : '，无训练'}`}
            onClick={() => setSelected(key)}>
            <strong className="training-day-number">{index + 1}</strong>
            <span className="training-day-parts" aria-hidden="true">
              {parts.slice(0, 2).map(part => <small key={part} data-part={part}>{trainingPartLabel[part]}</small>)}
              {parts.length > 2 && <small>+</small>}
            </span>
          </button>;
        })}
      </div>
      <dl className="training-calendar-summary">
        <div><dt>本月训练</dt><dd>{monthRecords.length} 次</dd></div>
        <div><dt>累计时长</dt><dd>{monthDuration.replace(/ (?=小时|分钟)/g, '\u00a0')}</dd></div>
        <div><dt>完成组数</dt><dd>{monthRecords.reduce((sum, item) => sum + completedSets(item.exercises).length, 0)} 组</dd></div>
      </dl>
    </section>
    <section className="training-day-records" key={selected} aria-label={`${dateLabel.format(selectedDate)}训练记录`}>
      <header className="training-section-heading">
        <h2><time dateTime={selected}>{dateLabel.format(selectedDate)} <span>{weekdayLabel.format(selectedDate)}</span></time></h2>
        {selectedRecords.length > 0 && <span>{selectedRecords.length} 次训练</span>}
      </header>
      {selectedRecords.length === 0 && <p className="training-card training-empty">当天没有训练记录</p>}
      {selectedRecords.map(item => <details className="training-card training-record" key={item.id} open={selectedRecords.length === 1 || undefined}>
        <summary>
          <span className="training-record-heading">
            <span className="training-record-title">
              <strong className="training-record-part" data-part={item.part}>{trainingPartLabel[item.part]}日</strong>
              <time dateTime={new Date(item.startedAt).toISOString()}>{timeLabel.format(item.startedAt)}</time>
            </span>
            <span className="training-record-meta">{trainingDuration(item.endedAt - item.startedAt)} · {completedSets(item.exercises).length} 组</span>
          </span>
          <ChevronRightIcon aria-hidden="true" />
        </summary>
        <ol className="training-record-exercises">{item.exercises.map(exercise => {
          const sets = completedSets([exercise]);
          return <li key={exercise.id}>
            <div className="training-record-exercise-title">
              <h3>{exercise.name}</h3>
              <span>{sets.length ? `${sets.length} 组` : '未完成'}</span>
            </div>
            {sets.length > 0 && <ul className="training-record-sets">
              {sets.map(set => <li key={set.id} data-warmup={set.warmup || undefined}>
                <span>{trainingSetLabel(set).replace(' kg × ', '\u00a0kg\u00a0×\u00a0').replace(' 次', '\u00a0次')}</span>
                {set.warmup && <small>热身</small>}
              </li>)}
            </ul>}
          </li>;
        })}</ol>
      </details>)}
    </section>
  </div>;
}

type ChartRow = { key: string; label: string; value: number; result: string; period: string };
function TrainingColumns({ rows, selected, onSelect }: {
  rows: ChartRow[];
  selected: ChartRow;
  onSelect: (key: string) => void;
}) {
  const maximum = Math.max(1, ...rows.map(row => row.value));
  return <ul className="training-columns" aria-label="最近六周训练量">
    {rows.map(row => <li key={row.key}>
      <button type="button" aria-pressed={row.key === selected.key} aria-label={`${row.period}，${row.result}`}
        onClick={() => onSelect(row.key)}>
        <span className="training-column-track" aria-hidden="true">
          <span style={{ transform: `scaleY(${row.value / maximum})` }} />
        </span>
        <span className="training-column-label">{row.label}</span>
      </button>
    </li>)}
  </ul>;
}

export function TrainingTrends({ history }: { history: SavedWorkout[] }) {
  const [exerciseId, setExerciseId] = useState('');
  const [metric, setMetric] = useState<'sets' | 'volume'>('sets');
  const [mode, setMode] = useState<TrainingLoad>();
  const [selectedWeek, setSelectedWeek] = useState<string>();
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
    return best ? [{ key: session.id, when: session.startedAt, result: trainingSetLabel(best),
      value: (best.load === 'bodyweight' ? best.reps : best.weight) ?? 0 }] : [];
  }).slice(-6).reverse();
  const exerciseMaximum = Math.max(1, ...points.map(point => point.value));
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
    const lastDay = new Date(end);
    lastDay.setDate(lastDay.getDate() - 1);
    const current = index === 5;
    return { key, label: current ? '本周' : key.slice(5).replace('-', '/'), value,
      period: `${current ? '本周 ' : ''}${dateLabel.format(start)}–${dateLabel.format(lastDay)}`,
      result: `${rounded.format(value)} ${metric === 'sets' ? '组' : 'kg'}` };
  });
  const currentWeek = weeks.find(week => week.key === selectedWeek) ?? weeks[5]!;

  return <div className="training-history">
    <section className="training-card training-trend">
      <div className="training-section-heading">
        <h2>每周训练量</h2>
        <span>最近 6 周</span>
      </div>
      <div className="segmented-controls training-subtabs" data-selected={metric === 'sets' ? 0 : 1} role="group" aria-label="每周训练量指标">
        <button type="button" aria-pressed={metric === 'sets'} onClick={() => setMetric('sets')}>工作组数</button>
        <button type="button" aria-pressed={metric === 'volume'} onClick={() => setMetric('volume')}>负重训练量</button>
      </div>
      {history.length ? <>
        <div className="training-chart-stat" aria-live="polite">
          <span>{currentWeek.period}</span>
          <strong>{currentWeek.result}</strong>
        </div>
        <TrainingColumns rows={weeks} selected={currentWeek} onSelect={setSelectedWeek} />
      </> : <p className="training-empty">保存训练后，这里会显示每周训练量。</p>}
      {history.length > 0 && metric === 'volume' && <p className="training-muted">统计工作组的重量 × 次数，自重和辅助组单独查看。</p>}
    </section>
    <section className="training-card training-trend">
      <h2>单动作表现</h2>
      {!catalog.size ? <p className="training-empty">完成工作组后，这里会显示动作趋势。</p> : <>
        <div className="training-trend-fields">
          <label><span>选择动作</span><AssistantSelect value={selected ?? ''} onChange={event => { setExerciseId(event.target.value); setMode(undefined); }}>
            {[...catalog].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </AssistantSelect></label>
          {modes.size > 1 && <label><span>记录方式</span><AssistantSelect value={activeMode ?? ''} onChange={event => setMode(event.target.value as TrainingLoad)}>
            {[...modes].map(value => <option key={value} value={value}>{modeLabel[value]}</option>)}
          </AssistantSelect></label>}
        </div>
        {points[0] && <>
          <div className="training-chart-stat">
            <span>最近一次最佳组</span>
            <strong>{points[0].result}</strong>
          </div>
          <ul className="training-trend-sessions" aria-label="最近六次最佳组">
            {points.map(point => <li key={point.key}>
              <time dateTime={new Date(point.when).toISOString()}>{dateLabel.format(point.when)}<small>{timeLabel.format(point.when)}</small></time>
              <span className="training-trend-meter" aria-hidden="true">
                <span style={{ transform: `scaleX(${point.value / exerciseMaximum})` }} />
              </span>
              <strong>{point.result}</strong>
            </li>)}
          </ul>
        </>}
      </>}
    </section>
  </div>;
}
