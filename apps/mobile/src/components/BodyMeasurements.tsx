import { useEffect, useState } from 'react';
import { trainingDateKey } from '../lib/training';
import { bodyMetrics, type BodyMeasurement } from '../lib/trainingPersonalData';
import { loadTrainingPersonalData, saveBodyMeasurement } from '../lib/trainingStore';
import { ChevronRightIcon, PlusIcon } from './Icons';
import { TrainingMeasurementSheet } from './TrainingPersonalSheets';

const dateFormat = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' });
const pageSize = 5;

export function BodyMeasurements({ onReady }: { onReady?: () => void }) {
  const [records, setRecords] = useState<BodyMeasurement[]>();
  const [visible, setVisible] = useState(pageSize);
  const [editing, setEditing] = useState<string>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const today = trainingDateKey(new Date());

  useEffect(() => {
    let active = true;
    void loadTrainingPersonalData().then(({ measurements }) => {
      if (active) setRecords(measurements);
    }).catch(() => { if (active) setError(true); })
      .finally(() => { if (active) onReady?.(); });
    return () => { active = false; };
  }, [attempt, onReady]);

  return <section className="training-card body-measurements" aria-label="身体数据">
    <div className="training-section-heading">
      <h2>身体数据</h2>
      <button className="training-text-button" type="button" disabled={!records} onClick={() => setEditing(today)}>
        <PlusIcon />记录数据
      </button>
    </div>
    {error ? <p className="training-review-error" role="alert">无法读取身体数据。
      <button className="training-text-button" type="button" onClick={() => { setError(false); setAttempt(value => value + 1); }}>重试</button>
    </p> : !records ? <p className="utility-muted" role="status">正在读取身体数据…</p>
      : records.length === 0 ? <p className="utility-muted">体重、腰围、臂围或胸围，任选一项开始记录。</p>
      : <ul className="body-measurement-list">
        {records.slice(-visible).reverse().map(record => {
          const label = dateFormat.format(new Date(record.date + 'T12:00:00'));
          return <li key={record.date}>
            <button type="button" className="body-measurement-record" onClick={() => setEditing(record.date)} aria-label={`编辑 ${label} 的身体数据`}>
              <span><strong>{record.date === today ? '今天' : label}</strong>
                {record.date === today && <small>{label}</small>}</span><ChevronRightIcon />
            </button>
            <dl>
              {bodyMetrics.map(({ key, label, unit }) => record[key] === undefined ? null : <div key={key}>
                <dt>{label}</dt><dd>{record[key]} <small>{unit}</small></dd>
              </div>)}
            </dl>
          </li>;
        })}
      </ul>}
    {records && records.length > visible && <button type="button" className="training-text-button" onClick={() => setVisible(value => value + pageSize)}>查看更多记录</button>}
    {records && editing && <TrainingMeasurementSheet today={today} initialDate={editing} measurements={records}
      onSave={async entry => { setRecords(await saveBodyMeasurement(entry)); }} onClose={() => setEditing(undefined)} />}
  </section>;
}
