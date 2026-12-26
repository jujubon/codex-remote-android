import { PersonalArt } from './PersonalArt';
import { useMemo, useState } from 'react';
import { completedSets, trainingDateKey, trainingDuration, trainingPartLabel, trainingParts, trainingSetLabel, type SavedWorkout } from '../lib/training';
import { ChevronRightIcon } from './Icons';

const monthLabel = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long' });
const dateLabel = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' });
const weekdayLabel = new Intl.DateTimeFormat('zh-CN', { weekday: 'long' });
const timeLabel = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' });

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
      {selectedRecords.length === 0 && <p className="training-card training-empty"><PersonalArt kind="training" />当天没有训练记录</p>}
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
