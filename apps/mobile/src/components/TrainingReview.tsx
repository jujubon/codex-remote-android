import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { TrainingReviewInput, TrainingReviewMovement, TrainingReviewPeriod, TrainingReviewText } from '@codex-mobile/protocol';
import type { RemoteConfig } from '../lib/configStore';
import { deviceRequest } from '../lib/deviceTools';
import { trainingDuration, trainingPartLabel, type SavedWorkout } from '../lib/training';
import { compareTrainingSets, formatReviewSet, summarizeTraining } from '../lib/trainingReview';
import { loadTrainingReview, saveTrainingReview } from '../lib/trainingStore';
import { ConfirmationDialog } from './ConfirmationDialog';
import { DisclosurePanel } from './DisclosurePanel';
import { ChevronDownIcon, ChevronRightIcon, DumbbellIcon } from './Icons';

const periods = [
  { id: 'day', label: '日', current: '今天', previous: '前一天', next: '后一天' },
  { id: 'week', label: '周', current: '本周', previous: '上一周', next: '下一周' },
  { id: 'month', label: '月', current: '本月', previous: '上个月', next: '下个月' },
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

function reviewDuration(minutes: number) {
  return minutes > 0 && minutes % 60 === 0 ? `${minutes / 60} 小时` : trainingDuration(minutes * 60_000);
}

export function TrainingReview({ history, today, config, unavailable }: {
  history: SavedWorkout[]; today: string; config?: RemoteConfig; unavailable?: string;
}) {
  const [period, setPeriod] = useState<TrainingReviewPeriod>('week');
  const [offset, setOffset] = useState(0);
  const { input, featured, referenceRange } = useMemo(() => summarizeTraining(history, today, period, offset), [history, today, period, offset]);
  const { current, previous } = input;
  const activeIndex = periods.findIndex(item => item.id === period);
  const selected = periods[activeIndex]!;
  const canGoBack = history.some(item => item.date < input.start);
  const reportKey = period + ':' + input.start;

  return <div className="training-history training-review">
    <div className="segmented-controls training-review-period" role="group" aria-label="小结周期" data-selected={activeIndex}>
      {periods.map(item => <button key={item.id} type="button" aria-pressed={item.id === period}
        onClick={() => { setPeriod(item.id); setOffset(0); }}>{item.label}</button>)}
    </div>
    <header className="training-review-range">
      <button type="button" className="nav-icon-button training-month-prev" aria-label={selected.previous}
        disabled={!canGoBack} onClick={() => setOffset(value => value - 1)}><ChevronRightIcon /></button>
      <div aria-live="polite">
        <h2>{offset === 0 ? selected.current + '训练' : selected.label + '小结'}</h2>
        <span>{rangeText(input.start, input.end, true)}</span>
      </div>
      <button type="button" className="nav-icon-button" aria-label={selected.next}
        disabled={offset === 0} onClick={() => setOffset(value => value + 1)}><ChevronRightIcon /></button>
    </header>
    {offset !== 0 && <button type="button" className="training-text-button training-review-reset" onClick={() => setOffset(0)}>回到{selected.current}</button>}

    {!current.sessions ? <p className="training-card training-empty">这段时间没有已保存的训练。完成并保存一次训练后，就能查看小结。</p> : <>
      <section className="training-card training-review-overview" aria-label="训练统计">
        <dl className="training-review-numbers">
          <div><dt>{period === 'day' ? '训练次数' : '训练天数'}</dt><dd>{period === 'day' ? current.sessions : current.days} <small>{period === 'day' ? '次' : '天'}</small></dd></div>
          <div><dt>工作组</dt><dd>{current.workSets} <small>组</small></dd></div>
          <div><dt>累计时长</dt><dd className="training-review-duration">{reviewDuration(current.minutes)}</dd></div>
        </dl>
        {period !== 'day' && <p className="training-review-comparison">
          {previous
            ? <>对比 {rangeText(referenceRange.start, referenceRange.end)}<br />{changeText(current.days - previous.days, '天')} · {changeText(current.workSets - previous.workSets, '组')}</>
            : '上一个对照时段暂无训练记录'}
        </p>}
        <ul className="training-review-parts" aria-label="各部位训练次数">
          {current.parts.map(part => <li key={part.part} data-empty={!part.sessions}>
            <strong>{trainingPartLabel[part.part]}</strong><span>{part.sessions ? `${part.sessions} 次` : '未记录'}</span>
          </li>)}
        </ul>
      </section>
      <TrainingAiReview key={'ai:' + reportKey} reportKey={reportKey} input={input} config={config} unavailable={unavailable} />
      {featured.length > 0 && <MovementReview key={'movements:' + reportKey} movements={featured} />}
    </>}
  </div>;
}

function TrainingAiReview({ reportKey, input, config, unavailable }: {
  reportKey: string; input: TrainingReviewInput; config?: RemoteConfig; unavailable?: string;
}) {
  const [saved, setSaved] = useState<Awaited<ReturnType<typeof loadTrainingReview>>>();
  const [reading, setReading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const sending = useRef(false);
  const headingId = useId();
  const snapshot = useMemo(() => JSON.stringify(input), [input]);
  const stale = Boolean(saved && saved.snapshot !== snapshot);

  useEffect(() => {
    let mounted = true;
    void loadTrainingReview(reportKey).then(review => { if (mounted) setSaved(review); })
      .catch(() => undefined).finally(() => { if (mounted) setReading(false); });
    return () => { mounted = false; };
  }, [reportKey]);

  async function generate() {
    if (!config || unavailable || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError('');
    try {
      const text = await deviceRequest<TrainingReviewText>(config, 'training/review', input);
      if ([text.summary, text.progress, text.next].some(value => typeof value !== 'string' || !value.trim())) {
        throw new Error('没有收到完整小结，请重试。');
      }
      const result = { snapshot, text };
      setSaved(result);
      await saveTrainingReview(reportKey, result).catch(() => setError('已生成小结，但暂时无法保存到本机。'));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '暂时无法生成训练小结。');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return <section className="training-card training-ai-review" aria-labelledby={headingId}>
    <div className="training-ai-heading">
      <span className="training-ai-icon" aria-hidden="true"><DumbbellIcon /></span>
      <h2 id={headingId}>AI 训练小结</h2>
      <button type="button" className={saved ? 'secondary-button' : 'primary-button'}
        disabled={reading || busy || confirm || !config || Boolean(unavailable)} onClick={() => setConfirm(true)}>
        {busy ? '生成中…' : saved ? '重新生成' : '生成小结'}
      </button>
    </div>
    {saved ? <>
      {stale && <p className="training-muted">训练记录有变动，可以重新生成。</p>}
      <dl className="training-ai-text">
        <div><dt>训练回顾</dt><dd>{saved.text.summary}</dd></div>
        <div><dt>表现变化</dt><dd>{saved.text.progress}</dd></div>
        <div><dt>下次关注</dt><dd>{saved.text.next}</dd></div>
      </dl>
    </> : !busy && <p className="training-muted">根据已保存的训练记录，看这段时间练了什么、动作表现怎么变、下次可以留意什么。</p>}
    {busy && <p className="training-muted" role="status">正在用 Antigravity 分析本期训练…</p>}
    {!busy && unavailable && <p className="training-muted">{unavailable}</p>}
    {error && <p className="training-review-error" role="alert">{error}</p>}
    {confirm && <ConfirmationDialog title="生成 AI 训练小结？" icon={<DumbbellIcon />} confirmLabel="发送并生成"
      disabled={!config || Boolean(unavailable)} onConfirm={() => { void generate(); }} onClose={() => setConfirm(false)}>
      <p>会把这个时段的训练统计和部分动作的重量、次数及上次对照，经电脑发送给 Antigravity。生成的小结会保存在本机。</p>
    </ConfirmationDialog>}
  </section>;
}

function MovementReview({ movements }: { movements: { id: string; movement: TrainingReviewMovement }[] }) {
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
    <div className="training-section-heading"><h2>动作对照</h2><span>最近一次的最佳工作组</span></div>
    <ul>{first.map(movement)}</ul>
    {rest.length > 0 && <>
      <DisclosurePanel id={remainderId} open={expanded}><ul className="training-more-movements">{rest.map(movement)}</ul></DisclosurePanel>
      <button className="training-text-button" type="button" aria-expanded={expanded} aria-controls={remainderId}
        onClick={() => setExpanded(value => !value)}>{expanded ? '收起' : `查看其余 ${rest.length} 项`}<ChevronDownIcon /></button>
    </>}
  </section>;
}
