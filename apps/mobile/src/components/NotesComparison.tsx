import { useEffect, useMemo, useRef, useState } from 'react';
import type { RemoteConfig } from '../lib/configStore';
import {
  checkBodyReview, loadBodyContext, photoAngles, photoUrl, privateJournal, requestBodyReview,
  type BodyReview, type BodyReviewAvailability, type BodyReviewProvider, type Note, type PhotoAngle,
} from '../lib/privateNotes';
import { AssistantSelect } from './AssistantSelect';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { ConfirmationDialog } from './ConfirmationDialog';
import { CheckIcon, GaugeIcon, ShieldIcon } from './Icons';

const maxSelection = 6;
const angles = Object.keys(photoAngles) as PhotoAngle[];
const providerLabels = { local: '本地 Ollama', antigravity: 'Antigravity', copilot: 'GitHub Copilot' };
const providerOrder = ['antigravity', 'copilot', 'local'] as const;

function photosAt(notes: Note[], angle: PhotoAngle) {
  return notes.flatMap(note => {
    const photo = note.photos.find(item => item.angle === angle);
    return photo ? [{ note, photo }] : [];
  });
}

export function NotesComparison({ notes, config, onClose }: { notes: Note[]; config?: RemoteConfig; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const supportedAngles = useMemo(() => angles.filter(angle => photosAt(notes, angle).length > 0), [notes]);
  const [angle, setAngle] = useState(() => supportedAngles.find(value => photosAt(notes, value).length >= 2) ?? supportedAngles[0] ?? 'front');
  const candidates = useMemo(() => photosAt(notes, angle), [notes, angle]);
  const [selectedIds, setSelectedIds] = useState(() => candidates.slice(0, 2).map(({ note }) => note.id));
  const selected = useMemo(() => candidates.filter(({ note }) => selectedIds.includes(note.id)).reverse(), [candidates, selectedIds]);
  const selectionKey = selected.map(({ note, photo }) => note.id + ':' + photo.id).join('|');
  const [loaded, setLoaded] = useState<{ key: string; images: string[] }>();
  const [failedKey, setFailedKey] = useState('');
  const [showConfirm, setShowConfirm] = useState(false);
  const [includeTraining, setIncludeTraining] = useState(false);
  const [report, setReport] = useState<{ key: string; provider: BodyReviewProvider; result: BodyReview }>();
  const [availability, setAvailability] = useState<BodyReviewAvailability>();
  const [availabilityError, setAvailabilityError] = useState(false);
  const [checkAttempt, setCheckAttempt] = useState(0);
  const [preferredProvider, setPreferredProvider] = useState<BodyReviewProvider>();
  const providers = providerOrder.filter(value => availability?.providers?.[value] ?? (value === 'local' && availability?.available));
  const provider = preferredProvider && providers.includes(preferredProvider) ? preferredProvider : providers[0];
  const images = loaded?.key === selectionKey ? loaded.images : undefined;
  const photoError = !!selectionKey && failedKey === selectionKey;
  const aiLimit = availability?.maxPhotos ?? 2;

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    let live = true;
    setAvailability(undefined);
    setAvailabilityError(false);
    if (config) void checkBodyReview(config).then(
      result => { if (live) setAvailability(result); },
      () => { if (live) setAvailabilityError(true); },
    );
    return () => { live = false; };
  }, [config, checkAttempt]);
  useEffect(() => {
    let live = true;
    setLoaded(undefined);
    setFailedKey('');
    setReport(undefined);
    if (selected.length) void Promise.all(selected.map(({ note, photo }) => privateJournal.photo({ noteId: note.id, photoId: photo.id })))
      .then(rows => { if (live) setLoaded({ key: selectionKey, images: rows.map(row => row.data) }); },
        () => { if (live) setFailedKey(selectionKey); });
    return () => { live = false; };
  }, [selected, selectionKey]);

  function changeAngle(value: PhotoAngle) {
    setAngle(value);
    const next = photosAt(notes, value);
    const retained = selectedIds.filter(id => next.some(({ note }) => note.id === id));
    setSelectedIds(retained.length >= 2 ? retained : next.slice(0, 2).map(({ note }) => note.id));
  }

  function togglePhoto(id: string) {
    setSelectedIds(current => current.includes(id) ? current.filter(item => item !== id)
      : current.length < maxSelection ? [...current, id] : current);
  }

  const reportForSelection = report?.key === selectionKey ? report : undefined;
  return <>
    <AssistantSettingsSheet dialogRef={dialog} titleId="notes-compare-title" title="对比照片"
      closeLabel="关闭对比" onClosed={onClose} className="notes-sheet notes-comparison">
      <div className="notes-form">
        <section className="notes-compare-settings" aria-label="选择对比照片">
          <label>对比角度<AssistantSelect value={angle} onChange={event => changeAngle(event.target.value as PhotoAngle)}>
            {supportedAngles.map(value => <option key={value} value={value}>{photoAngles[value]}</option>)}
          </AssistantSelect></label>
          <div className="notes-section-heading"><strong>选择拍摄记录</strong><small role="status">已选 {selected.length} / {maxSelection} 张</small></div>
          <div className="notes-photo-picks" role="group" aria-label={photoAngles[angle] + '照片'}>
            {candidates.map(({ note }) => {
              const checked = selectedIds.includes(note.id);
              return <button type="button" key={note.id} className="notes-photo-pick" aria-pressed={checked}
                disabled={!checked && selected.length >= maxSelection} onClick={() => togglePhoto(note.id)}>
                <span><time dateTime={note.date}>{note.date}</time>{note.title && <small>{note.title}</small>}</span>
                <span className="notes-pick-check" aria-hidden="true">{checked && <CheckIcon />}</span>
              </button>;
            })}
          </div>
          {selected.length < 2 && <p className="notes-help">选择两张或更多同角度照片进行对比。</p>}
        </section>
        {selected.length > 0 && <div className="notes-compare-grid notes-compare-photos" aria-busy={!images && !photoError}>
          {selected.map(({ note }, index) => <figure key={note.id} className="notes-photo">
            <figcaption><time dateTime={note.date}>{note.date}</time></figcaption>
            {images ? <img alt={note.date + '的' + photoAngles[angle] + '对比照片'} src={photoUrl(images[index]!)} />
              : <span className="notes-photo-placeholder" role={photoError ? 'alert' : undefined}>{photoError ? '无法读取' : '读取中…'}</span>}
          </figure>)}
        </div>}
        {images && selected.length >= 2 && <section className="notes-ai" aria-label="AI 照片分析">
          {provider && <label>分析服务<AssistantSelect value={provider} onChange={event => setPreferredProvider(event.target.value as BodyReviewProvider)}>
            {providers.map(value => <option key={value} value={value}>{providerLabels[value]}</option>)}
          </AssistantSelect></label>}
          <button type="button" className="secondary-button" disabled={!config || !provider || selected.length > aiLimit}
            onClick={() => { setIncludeTraining(false); setShowConfirm(true); }}><GaugeIcon aria-hidden="true" />用 AI 分析对比</button>
          <small className="notes-help">{!config ? '使用主设备通过 HTTPS 连接电脑后可分析。'
            : availabilityError ? '暂时无法检查电脑上的分析服务。'
            : !availability ? '正在检查电脑上的分析服务…'
            : !provider ? '可在电脑安装并登录 Antigravity CLI，在助手页连接 Copilot，或配置本地视觉模型。'
            : selected.length > aiLimit ? '当前电脑端支持的张数较少。更新电脑端或减少所选照片后可继续。'
            : provider === 'local' ? '由电脑上的本地模型处理。' : '确认后发送给所选服务，使用对应账号的额度。'}</small>
          {availabilityError && <button type="button" className="dock-link" onClick={() => setCheckAttempt(value => value + 1)}>重新检查</button>}
        </section>}
        {reportForSelection && <section className="notes-report" aria-live="polite">
          <div className="notes-section-heading"><strong>AI 对比</strong><small>{providerLabels[reportForSelection.provider]}</small></div>
          <dl><dt>照片观察</dt><dd>{reportForSelection.result.observations}</dd><dt>影响判断的因素</dt><dd>{reportForSelection.result.limits}</dd>
            <dt>下次记录建议</dt><dd>{reportForSelection.result.next}</dd></dl>
        </section>}
      </div>
    </AssistantSettingsSheet>
    {showConfirm && config && provider && images && <ConfirmationDialog
      title={'分析 ' + selected.length + ' 张照片？'} icon={<ShieldIcon />} confirmLabel="发送并分析" pendingLabel="正在分析…"
      onClose={() => setShowConfirm(false)} onConfirm={async () => {
        const dates = selected.map(({ note }) => note.date);
        const training = includeTraining ? await loadBodyContext(dates[0]!, dates[dates.length - 1]!) : undefined;
        const result = await requestBodyReview(config, { dates, angle, images, training, provider, cloudConsent: provider !== 'local' });
        setReport({ key: selectionKey, provider, result });
      }}>
      <p>{provider === 'local' ? '选中的照片将发送给电脑上的 Ollama 处理。'
        : '选中的照片将经电脑发送给 ' + providerLabels[provider] + '，并使用对应账号的额度。'}</p>
      <label className="notes-check"><input type="checkbox" checked={includeTraining}
        onChange={event => setIncludeTraining(event.target.checked)} />附上这段时间的训练组数、体重和腰围记录</label>
    </ConfirmationDialog>}
  </>;
}
