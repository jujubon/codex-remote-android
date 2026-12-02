import { useEffect, useRef, useState } from 'react';
import type { RemoteConfig } from '../lib/configStore';
import { checkBodyReview, loadBodyContext, photoAngles, photoUrl, privateJournal, requestBodyReview, type BodyReview, type Note, type PhotoAngle } from '../lib/privateNotes';
import { AssistantSelect } from './AssistantSelect';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { ConfirmationDialog } from './ConfirmationDialog';
import { GaugeIcon, ShieldIcon } from './Icons';

export function NotesComparison({ notes, config, onClose }: { notes: Note[]; config?: RemoteConfig; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [earlierId, setEarlierId] = useState(notes[1]?.id ?? '');
  const [laterId, setLaterId] = useState(notes[0]?.id ?? '');
  const [angle, setAngle] = useState<PhotoAngle>('front');
  const [loaded, setLoaded] = useState<{ key: string; images: [string, string] }>();
  const [photoError, setPhotoError] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [includeTraining, setIncludeTraining] = useState(false);
  const [report, setReport] = useState<BodyReview>();
  const [available, setAvailable] = useState<boolean>();
  const earlier = notes.find(note => note.id === earlierId);
  const later = notes.find(note => note.id === laterId);
  const first = earlier && later && earlier.date > later.date ? later : earlier;
  const second = first === earlier ? later : earlier;
  const common = first?.photos.map(photo => photo.angle).filter(value => second?.photos.some(photo => photo.angle === value)) ?? [];
  const chosen = common.includes(angle) ? angle : common[0];
  const firstId = first?.id;
  const secondId = second?.id;
  const firstPhoto = first?.photos.find(photo => photo.angle === chosen)?.id;
  const secondPhoto = second?.photos.find(photo => photo.angle === chosen)?.id;
  const pairKey = firstId && secondId && firstPhoto && secondPhoto && firstId !== secondId
    ? [firstId, firstPhoto, secondId, secondPhoto].join(':') : '';
  const images = loaded?.key === pairKey ? loaded.images : undefined;

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    let live = true;
    setAvailable(undefined);
    if (config) void checkBodyReview(config).then(
      result => { if (live) setAvailable(result.available); },
      () => { if (live) setAvailable(false); },
    );
    return () => { live = false; };
  }, [config]);
  useEffect(() => {
    let live = true;
    setPhotoError(false);
    setLoaded(undefined);
    setReport(undefined);
    if (pairKey && firstId && secondId && firstPhoto && secondPhoto) {
      void Promise.all([
        privateJournal.photo({ noteId: firstId, photoId: firstPhoto }),
        privateJournal.photo({ noteId: secondId, photoId: secondPhoto }),
      ]).then(([one, two]) => {
        if (live) setLoaded({ key: pairKey, images: [one.data, two.data] });
      }, () => { if (live) setPhotoError(true); });
    }
    return () => { live = false; };
  }, [firstId, secondId, firstPhoto, secondPhoto, pairKey]);

  const label = (note: Note) => note.title ? `${note.date} · ${note.title}` : note.date;

  return <>
    <AssistantSettingsSheet dialogRef={dialog} titleId="notes-compare-title" title="对比照片"
      closeLabel="关闭对比" onClosed={onClose} className="notes-sheet notes-comparison">
      <div className="notes-form">
        <div className="notes-compare-settings">
          <div className="notes-compare-grid">
            <label>第一条记录<AssistantSelect value={earlierId} onChange={event => setEarlierId(event.target.value)}>
              {notes.map(note => <option key={note.id} value={note.id} disabled={note.id === laterId}>{label(note)}</option>)}
            </AssistantSelect></label>
            <label>第二条记录<AssistantSelect value={laterId} onChange={event => setLaterId(event.target.value)}>
              {notes.map(note => <option key={note.id} value={note.id} disabled={note.id === earlierId}>{label(note)}</option>)}
            </AssistantSelect></label>
          </div>
          {chosen ? <label>对比角度<AssistantSelect value={chosen} onChange={event => setAngle(event.target.value as PhotoAngle)}>
            {common.map(value => <option key={value} value={value}>{photoAngles[value]}</option>)}
          </AssistantSelect></label> : <p className="computer-feedback">这两条记录没有相同角度的照片，可以再选一条记录。</p>}
        </div>
        {pairKey && first && second && <div className="notes-compare-grid notes-compare-photos" aria-busy={!images && !photoError}>
          {([first, second] as const).map((note, index) => <figure key={note.id} className="notes-photo">
            <figcaption>{note.date}</figcaption>
            {images ? <img alt={`${note.date} 的对比照片`} src={photoUrl(images[index]!)} />
              : <span className="notes-photo-placeholder" role={photoError ? 'alert' : 'status'}>{photoError ? '无法读取' : '读取中…'}</span>}
          </figure>)}
        </div>}
        {images && <div className="notes-ai">
          <button type="button" className="secondary-button" disabled={!config || !available}
            onClick={() => { setIncludeTraining(false); setShowConfirm(true); }}><GaugeIcon aria-hidden="true" />用 AI 分析对比</button>
          <small className="notes-help">{!config ? '使用主设备通过 HTTPS 连接电脑后可分析。'
            : available === undefined ? '正在检查电脑模型…' : available ? '由电脑上的本地视觉模型分析。' : '电脑上的本地视觉模型尚未就绪。'}</small>
        </div>}
        {report && <section className="notes-report" aria-live="polite">
          <h3>AI 对比</h3>
          <dl><dt>照片观察</dt><dd>{report.observations}</dd><dt>影响判断的因素</dt><dd>{report.limits}</dd>
            <dt>下次记录建议</dt><dd>{report.next}</dd></dl>
        </section>}
      </div>
    </AssistantSettingsSheet>
    {showConfirm && config && first && second && chosen && images && <ConfirmationDialog
      title="将这两张照片发给电脑分析？" icon={<ShieldIcon />} confirmLabel="发送并分析" pendingLabel="正在分析…"
      onClose={() => setShowConfirm(false)} onConfirm={async () => {
        const dates: [string, string] = [first.date, second.date];
        const training = includeTraining ? await loadBodyContext(...dates) : undefined;
        setReport(await requestBodyReview(config, { dates, angle: chosen, images, training }));
      }}>
      <p>{first.date} 和 {second.date} 的{photoAngles[chosen]}照片将发送给电脑上的本地视觉模型。报告在本次对比中显示。</p>
      <label className="notes-check"><input type="checkbox" checked={includeTraining}
        onChange={event => setIncludeTraining(event.target.checked)} />附上这段时间的训练组数、体重和腰围记录</label>
    </ConfirmationDialog>}
  </>;
}
