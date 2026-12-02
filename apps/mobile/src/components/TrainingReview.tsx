import { useId, useMemo, useState } from 'react';
import type { TrainingReviewMovement, TrainingReviewPeriod } from '@codex-mobile/protocol';
import type { RemoteConfig } from '../lib/configStore';
import { trainingPartLabel, type SavedWorkout } from '../lib/training';
import { compareTrainingSets, formatReviewSet, summarizeTraining } from '../lib/trainingReview';
import { DisclosurePanel } from './DisclosurePanel';
import { ChevronDownIcon, ChevronRightIcon } from './Icons';
import { TrainingAnalysisPanel } from './TrainingAnalysisPanel';

const periods = [
  { id: 'day', label: '日', current: '今日', historical: '单日训练', previous: '前一天', next: '后一天' },
  { id: 'week', label: '周', current: '本周', historical: '周训练', previous: '上一周', next: '下一周' },
  { id: 'month', label: '月', current: '本月', historical: '月训练', previous: '上个月', next: '下个月' },
] as const;
const shortDate = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' });
const fullDate = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' });
const dateText = (key: string, full = false) => (full ? fullDate : shortDate).format(new Date(key + 'T12:00:00'));

function rangeText(start: string, end: string, full = false) {
  return start === end ? dateText(start, full)
    : `${dateText(start, full)} – ${dateText(end, start.slice(0, 4) !== end.slice(0, 4))}`;
}

function changeText(value: number, unit: string) {
  return value ? `${value > 0 ? '多' : '少'} ${Math.abs(value)} ${unit}` : `${unit === '天' ? '训练天数' : '工作组数'}持平`;
}

function durationParts(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const remaining = minutes % 60;
  return hours ? [[hours, '小时'], ...(remaining ? [[remaining, '分']] : [])] : [[minutes, '分钟']];
}

export function TrainingReview({ history, today, config, scope, unavailable }: {
  history: SavedWorkout[]; today: string; config?: RemoteConfig; scope?: string; unavailable?: string;
}) {
  const [period, setPeriod] = useState<TrainingReviewPeriod>('day');
  const [offset, setOffset] = useState(0);
  const { input, featured, referenceRange } = useMemo(() => summarizeTraining(history, today, period, offset), [history, today, period, offset]);
  const { current, previous } = input;
  const activeIndex = periods.findIndex(item => item.id === period);
  const selected = periods[activeIndex]!;
  const canGoBack = history.some(item => item.date < input.start);
  const reportKey = period + ':' + input.start;
  const trained = current.parts.filter(part => part.sessions > 0);

  return <div className="training-history training-review">
    <section className="training-card training-review-overview" aria-label="训练统计">
      <div className="segmented-controls training-review-period" role="group" aria-label="分析周期" data-selected={activeIndex}>
        {periods.map(item => <button key={item.id} type="button" aria-pressed={item.id === period}
          onClick={() => { setPeriod(item.id); setOffset(0); }}>{item.label}</button>)}
      </div>
      <header className="training-review-range">
        <button type="button" className="nav-icon-button training-month-prev" aria-label={selected.previous}
          disabled={!canGoBack} onClick={() => setOffset(value => value - 1)}><ChevronRightIcon /></button>
        <div aria-live="polite">
          <h2>{offset === 0 ? selected.current + '训练' : selected.historical}</h2>
          <span>{rangeText(input.start, input.end, true)}</span>
        </div>
        <button type="button" className="nav-icon-button" aria-label={selected.next}
          disabled={offset === 0} onClick={() => setOffset(value => value + 1)}><ChevronRightIcon /></button>
      </header>
      {offset !== 0 && <button type="button" className="training-text-button training-review-reset" onClick={() => setOffset(0)}>回到{selected.current}</button>}
      {current.sessions === 0 ? <p className="training-empty">这段时间还没有训练记录。</p> : <>
        <dl className="training-review-numbers">
          <div><dt>{period === 'day' ? '训练次数' : '训练天数'}</dt><dd>{period === 'day' ? current.sessions : current.days} <small>{period === 'day' ? '次' : '天'}</small></dd></div>
          <div><dt>工作组</dt><dd>{current.workSets} <small>组</small></dd></div>
          <div><dt>累计时长</dt><dd className="training-review-duration">
            {durationParts(current.minutes).map(([value, unit]) => <span key={unit}>{value}<small>{unit}</small></span>)}
          </dd></div>
        </dl>
        <ul className="training-review-parts" aria-label="训练部位">
          {trained.map(part => <li key={part.part}>
            <strong>{trainingPartLabel[part.part]}</strong><span>{part.sessions} 次</span>
          </li>)}
        </ul>
        {previous && <p className="training-review-comparison">
          <span>对比 {rangeText(referenceRange.start, referenceRange.end)}</span>
          <strong>{changeText(current.days - previous.days, '天')} · {changeText(current.workSets - previous.workSets, '组')}</strong>
        </p>}
      </>}
    </section>
    {(scope || current.sessions > 0) && <TrainingAnalysisPanel key={scope ?? 'offline'} reportKey={reportKey}
      input={input} config={config} scope={scope} unavailable={unavailable} />}
    {featured.length > 0 && <MovementReview key={reportKey} movements={featured} daily={period === 'day'} />}
  </div>;
}

function MovementReview({ movements, daily }: { movements: { id: string; movement: TrainingReviewMovement }[]; daily: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const remainderId = useId();
  const [first, rest] = [movements.slice(0, 3), movements.slice(3)];
  function movement({ id, movement: item }: typeof movements[number]) {
    return <li key={id}>
      <div><strong>{item.name}</strong><small>{compareTrainingSets(item.load, item.latest, item.previous)}</small></div>
      <div><b>{formatReviewSet(item.load, item.latest)}</b>
        {item.previous && <small>{dateText(item.previous.date)} · {formatReviewSet(item.load, item.previous)}</small>}
      </div>
    </li>;
  }
  return <section className="training-card training-review-movements" aria-label="动作对照">
    <div className="training-section-heading"><h2>动作对照</h2><span>{daily ? '与此前同动作的最佳工作组对比' : '最近一次的最佳工作组'}</span></div>
    <ul>{first.map(movement)}</ul>
    {rest.length > 0 && <>
      <DisclosurePanel id={remainderId} open={expanded}><ul className="training-more-movements">{rest.map(movement)}</ul></DisclosurePanel>
      <button className="training-text-button" type="button" aria-expanded={expanded} aria-controls={remainderId}
        onClick={() => setExpanded(value => !value)}>{expanded ? '收起' : `查看其余 ${rest.length} 项`}<ChevronDownIcon /></button>
    </>}
  </section>;
}
