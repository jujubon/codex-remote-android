import { useInitialSectionWait } from './usePersonalRead';
import { PersonalArt } from './PersonalArt';
import { useEffect, useId, useMemo, useState } from 'react';
import type { TrainingBodyTrend, TrainingPhotoEvidence, TrainingReviewMovement, TrainingReviewPeriod, TrainingReviewWorkSet } from '@codex-mobile/protocol';
import type { RemoteConfig } from '../lib/configStore';
import { trainingPartLabel, type SavedWorkout } from '../lib/training';
import { compareTrainingSets, formatReviewSet, summarizeTraining } from '../lib/trainingReview';
import { bodyMetrics, bodyTrends, trainingExperience, trainingGoals, trainingReviewContext, type TrainingPersonalData } from '../lib/trainingPersonalData';
import { loadTrainingPersonalData, saveTrainingProfile } from '../lib/trainingStore';
import { DisclosurePanel } from './DisclosurePanel';
import { ChevronDownIcon, ChevronRightIcon, EditIcon } from './Icons';
import { TrainingAnalysisPanel } from './TrainingAnalysisPanel';
import { TrainingProfileSheet } from './TrainingPersonalSheets';
import { TrainingCycle } from './TrainingCycle';
import { MuscleProgress } from './TrainingProgress';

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

function monthDistance(a: string, b: string) {
  const month = (key: string) => Number(key.slice(0, 4)) * 12 + Number(key.slice(5, 7));
  return month(a) - month(b);
}

export function TrainingReview({ history, today, config, scope, unavailable, copilotAvailable, onBodyRecords,
  photoEvidence, onRemovePhotoEvidence }: {
  history: SavedWorkout[]; today: string; config?: RemoteConfig; scope?: string; unavailable?: string; copilotAvailable?: boolean;
  onBodyRecords?: () => void;
  photoEvidence?: TrainingPhotoEvidence; onRemovePhotoEvidence?: () => void;
}) {
  const photoMonth = photoEvidence ? Math.min(0, monthDistance(photoEvidence.end, today)) : 0;
  const [period, setPeriod] = useState<TrainingReviewPeriod>('day');
  const [offset, setOffset] = useState(0);
  const [personal, setPersonal] = useState<TrainingPersonalData>();
  const [personalError, setPersonalError] = useState(false);
  const waitingForProfile = useInitialSectionWait(!personal && !personalError);
  const [profileOpen, setProfileOpen] = useState(false);
  useEffect(() => {
    let current = true;
    void loadTrainingPersonalData().then(data => { if (current) setPersonal(data); })
      .catch(() => { if (current) setPersonalError(true); });
    return () => { current = false; };
  }, []);
  const { input: statistics, featured, referenceRange } = useMemo(() => summarizeTraining(history, today, period, offset), [history, today, period, offset]);
  const body = useMemo(() => personal ? bodyTrends(personal.measurements, statistics, referenceRange) : undefined,
    [personal, statistics, referenceRange]);
  const photos = photoEvidence && photoEvidence.end <= statistics.end &&
    (photoEvidence.end >= statistics.start || Date.parse(statistics.end) - Date.parse(photoEvidence.end) <= 30 * 86400000)
    ? photoEvidence : undefined;
  const input = useMemo(() => {
    const review = { ...statistics, format: 2 as const };
    const context = trainingReviewContext(personal?.profile ?? { shareWithAnalysis: false }, review, body, photos);
    return { ...review, context };
  }, [personal, statistics, body, photos]);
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
  const displayedMetrics = bodyMetrics.filter(({ key }) =>
    (dailyMeasurement && dailyMeasurement[key] !== undefined) || (period !== 'day' && body?.[key] !== undefined));
  const trained = current.parts.filter(part => part.sessions > 0);

  return <div className="training-history training-review">
    {!personalError && <div className="training-profile-heading">
      {personal ? <>
        <span>{profileLabel || '设置训练目标'}</span>
        <button className="training-text-button" type="button" aria-haspopup="dialog" onClick={() => setProfileOpen(true)}>
          <EditIcon aria-hidden="true" />训练档案
        </button>
      </> : <span role="status">正在读取训练档案…</span>}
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
      {current.sessions === 0 ? <p className="training-empty"><PersonalArt kind="training" />这段时间还没有训练记录。</p> : <>
        <dl className="training-review-numbers">
          <div><dt>{period === 'day' ? '训练次数' : '训练天数'}</dt><dd>{period === 'day' ? current.sessions : current.days} <small>{period === 'day' ? '次' : '天'}</small></dd></div>
          <div><dt>工作组</dt><dd>{current.workSets} <small>组</small></dd></div>
          <div><dt>累计时长</dt><dd className="training-review-duration">
            {durationParts(current.minutes).map(([value, unit]) => <span key={unit}>{value}<small>{unit}</small></span>)}
          </dd></div>
        </dl>
        <ul className="training-review-parts" aria-label="训练部位">
          {trained.map(part => <li key={part.part}>
            <strong>{trainingPartLabel[part.part]}</strong>
            <span className="training-bar-track" aria-hidden="true"><i style={{ width: part.sessions * 100 / current.sessions + '%' }} /></span>
            <span>{part.sessions} 次</span>
          </li>)}
        </ul>
        {previous && <p className="training-review-comparison">
          <span>对比 {rangeText(referenceRange.start, referenceRange.end)}</span>
          <strong>{changeText(current.days - previous.days, '天')} · {changeText(current.workSets - previous.workSets, '组')}</strong>
        </p>}
      </>}
    </section>
    {onBodyRecords && <section className="training-card training-body-card" aria-label="身材记录">
      <button className="training-body-link" type="button" onClick={onBodyRecords}>
        <span><strong>身材记录</strong><small>体重、围度与照片</small></span><ChevronRightIcon />
      </button>
      {displayedMetrics.length > 0 && <dl className="training-body-trends">
        {displayedMetrics.map(({ key, label, unit }) => {
          const trend = period === 'day' ? undefined : body?.[key];
          return trend ? <BodyTrend key={key} label={`平均${label}`} unit={unit} trend={trend} />
            : <div key={key}><dt>{label}</dt><dd><strong>{dailyMeasurement && dailyMeasurement[key]} {unit}</strong></dd></div>;
        })}
      </dl>}
    </section>}
    {(personal || personalError) && (scope || current.sessions > 0) && <TrainingAnalysisPanel key={scope ?? 'offline'}
      reportKey={reportKey + (photos ? ':photos' : input.context ? ':personal' : ':standard')}
      input={input} config={config} scope={scope} unavailable={unavailable} copilotAvailable={copilotAvailable}
      photoEvidence={photoEvidence} onRemovePhotos={onRemovePhotoEvidence}
      onShowPhotoMonth={() => { setPeriod('month'); setOffset(photoMonth); }} />}
    {!waitingForProfile && <>
      <TrainingCycle history={history} end={statistics.end > today ? today : statistics.end} />
      <MuscleProgress key={'muscles:' + reportKey} history={history} end={statistics.end > today ? today : statistics.end} />
      {featured.length > 0 && <MovementReview key={reportKey} movements={featured} daily={period === 'day'} />}
    </>}
    {personal && profileOpen && <TrainingProfileSheet profile={personal.profile} today={today} onClose={() => setProfileOpen(false)}
      onSave={async profile => { await saveTrainingProfile(profile); setPersonal(current => current && { ...current, profile }); }} />}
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
    const latestSets = item.latestSets ?? [];
    const previousSets = item.previousSets ?? [];
    const groups = Array.from({ length: Math.max(latestSets.length, previousSets.length) }, (_, index) => index);
    const row = (label: string, sets: TrainingReviewWorkSet[]) => <tr><th scope="row">{label}</th>
      {groups.map(index => {
        const set = sets[index];
        if (!set) return <td key={index}>—</td>;
        const [weight, reps] = formatReviewSet(item.load, set).split(' × ');
        return <td key={index}><span>{weight}</span><span>× {reps}</span></td>;
      })}
    </tr>;
    return <li className="training-movement" key={id}>
      <header><h3>{item.name}</h3><small>{compareTrainingSets(item.load, item.latest, item.previous)}</small></header>
      <dl className="training-movement-summary" aria-label="代表组">
        <div><dt>本次代表组</dt><dd>{formatReviewSet(item.load, item.latest)}</dd></div>
        <div><dt>上次代表组</dt><dd>{item.previous ? formatReviewSet(item.load, item.previous) : '—'}</dd>
          {item.previous && <small>{dateText(item.previous.date)}</small>}</div>
      </dl>
      {daily && groups.length > 1 && <table className="training-movement-sets" aria-label={`${item.name}的工作组对照`}>
        <thead><tr><th scope="col">工作组</th>{groups.map(index => <th key={index} scope="col">第 {index + 1} 组</th>)}</tr></thead>
        <tbody>{row('本次', latestSets)}{previousSets.length > 0 && row('上次', previousSets)}</tbody>
      </table>}
      {item.recentBest && item.recentBest.length > 2 && <p className="training-movement-recent">
        <small>近 {item.recentBest.length} 次代表组</small>
        <span>{item.recentBest.map(set => <span key={set.date}>{formatReviewSet(item.load, set)}</span>)}</span>
      </p>}
    </li>;
  }
  return <section className="training-card training-review-movements" aria-label="动作对照">
    <div className="training-section-heading"><h2>动作对照</h2><span>{daily ? '最多 4 个工作组' : '近期代表组'}</span></div>
    <ul>{first.map(movement)}</ul>
    {rest.length > 0 && <>
      <DisclosurePanel id={remainderId} open={expanded}><ul className="training-more-movements">{rest.map(movement)}</ul></DisclosurePanel>
      <button className="training-text-button" type="button" aria-expanded={expanded} aria-controls={remainderId}
        onClick={() => setExpanded(value => !value)}>{expanded ? '收起' : `查看其余 ${rest.length} 项`}<ChevronDownIcon /></button>
    </>}
  </section>;
}
