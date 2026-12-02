import { useEffect, useId, useMemo, useState } from 'react';
import type { TrainingBodyTrend, TrainingReviewMovement, TrainingReviewPeriod } from '@codex-mobile/protocol';
import type { RemoteConfig } from '../lib/configStore';
import { trainingPartLabel, type SavedWorkout } from '../lib/training';
import { compareTrainingSets, formatReviewSet, summarizeTraining } from '../lib/trainingReview';
import { bodyTrends, trainingExperience, trainingGoals, trainingReviewContext, type TrainingPersonalData } from '../lib/trainingPersonalData';
import { loadTrainingPersonalData, saveBodyMeasurement, saveTrainingProfile } from '../lib/trainingStore';
import { DisclosurePanel } from './DisclosurePanel';
import { ChevronDownIcon, ChevronRightIcon, EditIcon, PlusIcon } from './Icons';
import { TrainingAnalysisPanel } from './TrainingAnalysisPanel';
import { TrainingMeasurementSheet, TrainingProfileSheet } from './TrainingPersonalSheets';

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

export function TrainingReview({ history, today, config, scope, unavailable, copilotAvailable }: {
  history: SavedWorkout[]; today: string; config?: RemoteConfig; scope?: string; unavailable?: string; copilotAvailable?: boolean;
}) {
  const [period, setPeriod] = useState<TrainingReviewPeriod>('day');
  const [offset, setOffset] = useState(0);
  const [personal, setPersonal] = useState<TrainingPersonalData>();
  const [personalError, setPersonalError] = useState(false);
  const [sheet, setSheet] = useState<'profile' | 'measurement'>();
  useEffect(() => {
    let current = true;
    void loadTrainingPersonalData().then(data => { if (current) setPersonal(data); })
      .catch(() => { if (current) setPersonalError(true); });
    return () => { current = false; };
  }, []);
  const { input: statistics, featured, referenceRange } = useMemo(() => summarizeTraining(history, today, period, offset), [history, today, period, offset]);
  const body = useMemo(() => personal && period !== 'day' ? bodyTrends(personal.measurements, statistics, referenceRange) : undefined,
    [personal, period, statistics, referenceRange]);
  const input = useMemo(() => {
    const context = personal && trainingReviewContext(personal.profile, statistics, body);
    return context ? { ...statistics, context } : statistics;
  }, [personal, statistics, body]);
  const profile = personal?.profile;
  const months = trainingExperience(profile?.startedMonth, today);
  const profileLabel = [profile?.goal && trainingGoals[profile.goal],
    months === undefined ? undefined : months ? `已练约 ${months} 个月` : '本月开始训练'].filter(Boolean).join(' · ');
  const { current, previous } = input;
  const activeIndex = periods.findIndex(item => item.id === period);
  const selected = periods[activeIndex]!;
  const canGoBack = history.some(item => item.date < input.start) || !!personal?.measurements.some(item => item.date < input.start);
  const reportKey = period + ':' + input.start;
  const dailyMeasurement = period === 'day' && personal?.measurements.find(item => item.date === input.start);
  const measurements = [
    dailyMeasurement && dailyMeasurement.weightKg !== undefined ? `${dailyMeasurement.weightKg} kg` : '',
    dailyMeasurement && dailyMeasurement.waistCm !== undefined ? `腰围 ${dailyMeasurement.waistCm} cm` : '',
  ].filter(Boolean);
  const trained = current.parts.filter(part => part.sessions > 0);

  return <div className="training-history training-review">
    {personal && <div className="training-profile-heading">
      <span>{profileLabel || '设置训练目标'}</span>
      <button className="training-text-button" type="button" aria-haspopup="dialog" onClick={() => setSheet('profile')}>
        <EditIcon aria-hidden="true" />训练档案
      </button>
    </div>}
    {personalError && <p className="training-review-error" role="alert">暂时无法读取本机训练档案。</p>}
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
    {personal && <section className="training-card training-body-card" aria-label="身体记录">
      <div className="training-section-heading"><h2>身体记录</h2>
        <button className="training-text-button" type="button" aria-haspopup="dialog" onClick={() => setSheet('measurement')}>
          <PlusIcon aria-hidden="true" />记体重／腰围
        </button>
      </div>
      {!!measurements.length && <p className="training-body-measurement">{measurements.join(' · ')}</p>}
      {body && (body.weightKg || body.waistCm) && <dl className="training-body-trends">
        {body.weightKg && <BodyTrend label="平均体重" unit="kg" trend={body.weightKg} />}
        {body.waistCm && <BodyTrend label="平均腰围" unit="cm" trend={body.waistCm} />}
      </dl>}
    </section>}
    {(personal || personalError) && (scope || current.sessions > 0) && <TrainingAnalysisPanel key={scope ?? 'offline'}
      reportKey={reportKey + (input.context ? ':personal' : ':standard')}
      input={input} config={config} scope={scope} unavailable={unavailable} copilotAvailable={copilotAvailable} />}
    {featured.length > 0 && <MovementReview key={reportKey} movements={featured} daily={period === 'day'} />}
    {personal && sheet === 'profile' && <TrainingProfileSheet profile={personal.profile} today={today} onClose={() => setSheet(undefined)}
      onSave={async profile => { await saveTrainingProfile(profile); setPersonal(current => current && { ...current, profile }); }} />}
    {personal && sheet === 'measurement' && <TrainingMeasurementSheet today={today} measurements={personal.measurements}
      onClose={() => setSheet(undefined)}
      onSave={async measurement => {
        const measurements = await saveBodyMeasurement(measurement);
        setPersonal(current => current && { ...current, measurements });
      }} />}
  </div>;
}

function BodyTrend({ label, unit, trend }: { label: string; unit: string; trend: TrainingBodyTrend }) {
  return <div>
    <dt>{label} <small>{trend.current.samples} 条</small></dt>
    <dd><strong>{trend.current.average} {unit}</strong>
      {trend.previous && <small>上期 {trend.previous.average} {unit} · {trend.previous.samples} 条</small>}
    </dd>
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
      {daily && item.latestSets && (item.latestSets.length > 1 || (item.previousSets?.length ?? 0) > 1) && <div className="training-movement-sets">
        <small>本次 {item.latestSets.map(set => formatReviewSet(item.load, set)).join(' / ')}</small>
        {item.previousSets && <small>上次 {item.previousSets.map(set => formatReviewSet(item.load, set)).join(' / ')}</small>}
      </div>}
      {item.recentBest && item.recentBest.length > 2 && <div className="training-movement-sets">
        <small>近 {item.recentBest.length} 次 · {item.recentBest.map(set => formatReviewSet(item.load, set)).join(' / ')}</small>
      </div>}
    </li>;
  }
  return <section className="training-card training-review-movements" aria-label="动作对照">
    <div className="training-section-heading"><h2>动作对照</h2><span>{daily ? '同动作对照，最多显示前 4 个工作组' : '优先追踪各部位连续记录的动作'}</span></div>
    <ul>{first.map(movement)}</ul>
    {rest.length > 0 && <>
      <DisclosurePanel id={remainderId} open={expanded}><ul className="training-more-movements">{rest.map(movement)}</ul></DisclosurePanel>
      <button className="training-text-button" type="button" aria-expanded={expanded} aria-controls={remainderId}
        onClick={() => setExpanded(value => !value)}>{expanded ? '收起' : `查看其余 ${rest.length} 项`}<ChevronDownIcon /></button>
    </>}
  </section>;
}
