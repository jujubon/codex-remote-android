import { useMemo, useState } from 'react';
import { trainingSetLabel, type SavedWorkout } from '../lib/training';
import { trainingCycle } from '../lib/trainingCycle';

const labels = { assistance: '辅助', added: '额外负重', weight: '负重', bodyweight: '自重' };
export function TrainingCycle({ history, end }: { history: SavedWorkout[]; end: string }) {
  const [weeks, setWeeks] = useState(4);
  const [exercise, choose] = useState('');
  const [earlier, select] = useState('');
  const [limit, setLimit] = useState(6);
  const { start, current, prior, movements } = useMemo(() => trainingCycle(history, end, weeks), [history, end, weeks]);
  const row = movements.find(([id]) => id === exercise) || movements[0];
  if (!row) return null;
  const attempts = row[1].attempts;
  const recent = attempts.at(-1)!;
  const others = attempts.slice(0, -1).reverse();
  const comparison = others.find(item => item.workout === earlier) ?? others[0];
  const value = (item: typeof recent) => item.record.load === 'bodyweight' ? item.record.reps! : item.record.weight!;
  const max = Math.max(1, ...attempts.map(value));
  return <section className="training-card training-cycle" aria-label="周期回顾与动作对比">
    <div className="training-section-heading"><h3>周期回顾</h3>
      <select aria-label="训练周期" value={weeks} onChange={e => setWeeks(Number(e.target.value))}>
        {[2,4,6,8,12].map(n => <option key={n} value={n}>近 {n} 周</option>)}
      </select>
    </div>
    <small>{start} 至 {end} · 对比此前 {weeks} 周</small>
    <dl>{([['sessions','训练次数'],['sets','工作组'],['records','突破纪录'],['volume','外载量 kg']] as const)
      .map(([k, label]) => <div key={k}><dt>{label}</dt><dd>{Number(current[k].toFixed(1))}</dd>
        <small>上期 {Number(prior[k].toFixed(1))}</small></div>)}</dl>
    <details><summary>动作对比与个人纪录</summary>
      <label>动作与负重方式
        <select value={row[0]} onChange={e => { choose(e.target.value); select(''); setLimit(6); }}>
          {movements.map(([id, m]) => <option key={id} value={id}>{m.name} · {labels[m.attempts[0].best.load]}</option>)}
        </select>
      </label>
      <p>最近一次 · {recent.date} · {trainingSetLabel(recent.best)}</p>
      {comparison ? <label>对比记录
        <select value={comparison.workout} onChange={e => select(e.target.value)}>
          {others.map(item => <option value={item.workout} key={item.workout}>{item.date} · {trainingSetLabel(item.best)}</option>)}
        </select>
      </label> : <p>记录下一次同类动作后即可对比。</p>}
      <h4>历次个人最佳</h4>
      <small>截至 {end}，不计热身。{recent.record.load === 'assistance' ? '辅助重量越低越好。' : ''}
        {recent.record.load === 'bodyweight' ? '按次数比较。' : '重量相同则比较次数。'}首次记录不计突破。</small>
      {attempts.slice(-limit).reverse().map(item => <div key={item.workout} className="cycle-bar">
        <time>{item.date}</time><span>{trainingSetLabel(item.record)}{item.improved && ' · 新纪录'}</span>
        <i style={{ width: value(item) / max * 100 + '%' }} />
      </div>)}
      {attempts.length > limit && <button className="dock-link" type="button" onClick={() => setLimit(n => n + 10)}>更早纪录</button>}
    </details>
  </section>;
}
