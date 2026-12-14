import { useEffect, useMemo, useRef, useState } from 'react';
import type { TrainingPhotoEvidence } from '@codex-mobile/protocol';
import { createPhotoTimeline, type PhotoAngleGroup, type TimelineProgress, type TimelineReport } from '../lib/bodyTimeline';
import type { RemoteConfig } from '../lib/configStore';
import {
  checkBodyReview, photoAngles, photoUrl, privateJournal,
  type BodyReview, type BodyReviewAvailability, type BodyReviewProvider, type Note, type PhotoAngle,
} from '../lib/privateNotes';
import { AssistantSelect } from './AssistantSelect';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { ConfirmationDialog } from './ConfirmationDialog';
import { CheckIcon, GaugeIcon, ShieldIcon } from './Icons';

type SelectionMode = 'manual' | 'angle' | 'all';
const modes = [
  { id: 'manual', label: '手动选择' },
  { id: 'angle', label: '当前角度全部' },
  { id: 'all', label: '所有角度' },
] as const;
const angles = Object.keys(photoAngles) as PhotoAngle[];
const providerLabels = { local: '本地 Ollama', antigravity: 'Antigravity', copilot: 'GitHub Copilot' };
const providerOrder = ['antigravity', 'copilot', 'local'] as const;

function photosAt(notes: Note[], angle: PhotoAngle) {
  return notes.flatMap(note => {
    const photo = note.photos.find(item => item.angle === angle);
    return photo ? [{ note, photo }] : [];
  });
}

function ReviewDetails({ report }: { report: BodyReview }) {
  return <dl><dt>照片观察</dt><dd>{report.observations}</dd><dt>影响判断的因素</dt><dd>{report.limits}</dd>
    <dt>下次记录建议</dt><dd>{report.next}</dd></dl>;
}

export function NotesComparison({ notes, config, onClose, onUseForTraining }: {
  notes: Note[]; config?: RemoteConfig; onClose: () => void; onUseForTraining?: (evidence: TrainingPhotoEvidence, noteIds: string[]) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const angleOptions = useMemo(() => angles.map(angle => ({ angle, rows: photosAt(notes, angle) })).filter(group => group.rows.length), [notes]);
  const firstComparable = angleOptions.find(group => group.rows.length >= 2);
  const [angle, setAngle] = useState(() => firstComparable?.angle ?? angleOptions[0]?.angle ?? 'front');
  const [mode, setMode] = useState<SelectionMode>(() => firstComparable ? 'manual' : 'all');
  const candidates = angleOptions.find(group => group.angle === angle)?.rows;
  const [selectedIds, setSelectedIds] = useState(() => candidates?.slice(0, 2).map(({ note }) => note.id) ?? []);
  const groups = useMemo<PhotoAngleGroup[]>(() => angleOptions.flatMap(group => {
    if (mode !== 'all' && group.angle !== angle) return [];
    const chosen = mode === 'manual' ? group.rows.filter(({ note }) => selectedIds.includes(note.id)) : group.rows;
    return chosen.length ? [{ angle: group.angle, photos: [...chosen].reverse().map(({ note, photo }) =>
      ({ noteId: note.id, date: note.date, photoId: photo.id })) }] : [];
  }), [angleOptions, angle, mode, selectedIds]);
  const count = groups.reduce((total, group) => total + group.photos.length, 0);
  const selectionKey = groups.flatMap(group => group.photos.map(photo => photo.photoId)).join('|');
  const previews = useMemo(() => groups.flatMap(group => {
    const photos = count <= 6 ? group.photos : [group.photos[0]!, group.photos.at(-1)!];
    return [...new Set(photos)].map(photo => ({ ...photo, angle: group.angle }));
  }), [groups, count]);
  const previewKey = previews.map(photo => photo.photoId).join('|');

  const [loaded, setLoaded] = useState<{ key: string; images?: string[] }>();
  const [showConfirm, setShowConfirm] = useState(false);
  const [includeTraining, setIncludeTraining] = useState(false);
  const [report, setReport] = useState<{ key: string; provider: BodyReviewProvider; result: TimelineReport }>();
  const [availability, setAvailability] = useState<BodyReviewAvailability>();
  const [availabilityError, setAvailabilityError] = useState(false);
  const [checkAttempt, setCheckAttempt] = useState(0);
  const [preferredProvider, setPreferredProvider] = useState<BodyReviewProvider>();
  const [running, setRunning] = useState(false);
  const [useObservation, setUseObservation] = useState(true);
  const [savedObservation, setSavedObservation] = useState('');
  const [stopping, setStopping] = useState(false);
  const [progress, setProgress] = useState<TimelineProgress>();
  const [feedback, setFeedback] = useState<{ key: string; error?: string }>();
  const active = useRef<AbortController | undefined>(undefined);
  const unfinished = useRef<{
    key: string; config: RemoteConfig; provider: BodyReviewProvider; includeTraining: boolean;
    run: ReturnType<typeof createPhotoTimeline>;
  } | undefined>(undefined);
  const providers = providerOrder.filter(value => availability?.providers?.[value] ?? (value === 'local' && availability?.available));
  const provider = preferredProvider && providers.includes(preferredProvider) ? preferredProvider : providers[0];
  const images = loaded?.key === previewKey ? loaded.images : undefined;
  const photoError = !!previewKey && loaded?.key === previewKey && !images;
  const aiLimit = availability?.maxPhotos ?? 2;
  const legacyLimit = !availability?.timeline && (groups.length > 1 || count > aiLimit);
  const resumable = Boolean(provider && config && unfinished.current?.key === selectionKey
    && unfinished.current.provider === provider && unfinished.current.config.serverUrl === config.serverUrl
    && unfinished.current.config.pairingToken === config.pairingToken);

  useEffect(() => {
    dialog.current?.showModal();
    return () => active.current?.abort();
  }, []);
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
    if (previews.length) void Promise.all(previews.map(({ noteId, photoId }) => privateJournal.photo({ noteId, photoId })))
      .then(rows => { if (live) setLoaded({ key: previewKey, images: rows.map(row => row.data) }); },
        () => { if (live) setLoaded({ key: previewKey }); });
    return () => { live = false; };
  }, [previews, previewKey]);

  function changeAngle(value: PhotoAngle) {
    setAngle(value);
    const next = angleOptions.find(group => group.angle === value)?.rows ?? [];
    const retained = selectedIds.filter(id => next.some(({ note }) => note.id === id));
    setSelectedIds(retained.length >= 2 ? retained : next.slice(0, 2).map(({ note }) => note.id));
  }

  function togglePhoto(id: string) {
    setSelectedIds(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id]);
  }

  function startAnalysis() {
    if (!config || !provider || active.current || legacyLimit || count < 2) return;
    const run = resumable && unfinished.current?.includeTraining === includeTraining ? unfinished.current.run
      : createPhotoTimeline(config, groups, { provider, includeTraining, batchSize: aiLimit, timeline: !!availability?.timeline });
    unfinished.current = { key: selectionKey, config, provider, includeTraining, run };
    const controller = new AbortController();
    active.current = controller;
    setRunning(true);
    setStopping(false);
    setProgress({ completed: 0, total: count, phase: 'photos' });
    setFeedback(undefined);
    setReport(undefined);
    setSavedObservation('');
    void run(controller.signal, setProgress).then(async result => {
      if (controller.signal.aborted) {
        setFeedback({ key: selectionKey });
        return;
      }
      setReport({ key: selectionKey, provider, result });
      unfinished.current = undefined;
      if (onUseForTraining && useObservation) {
        const dates = groups.flatMap(group => group.photos.map(photo => photo.date)).sort();
        const { observations, limits } = result.summary;
        try {
          const noteIds = [...new Set(groups.flatMap(group => group.photos.map(photo => photo.noteId)))];
          await onUseForTraining({ start: dates[0]!, end: dates.at(-1)!, count, observations, limits }, noteIds);
          setSavedObservation('已保存文字观察，返回健身后自动用于综合分析。');
        } catch { setSavedObservation('照片已分析，但文字观察未能保存。'); }
      }
    }, failure => {
      setFeedback({ key: selectionKey, error: controller.signal.aborted ? undefined
        : failure instanceof Error ? failure.message : '分析暂未完成，请重试。' });
    }).finally(() => {
      active.current = undefined;
      setRunning(false);
      setStopping(false);
      setProgress(undefined);
    });
  }

  const reportForSelection = report?.key === selectionKey ? report : undefined;
  const selectionTitle = mode === 'all' ? '所有角度' : mode === 'angle' ? '全部' + photoAngles[angle] : photoAngles[angle];
  return <>
    <AssistantSettingsSheet dialogRef={dialog} titleId="notes-compare-title" title="对比照片"
      closeLabel="关闭对比" onClosed={onClose} className="notes-sheet notes-comparison" locked={running && !stopping}>
      <div className="notes-form">
        <section className="notes-compare-settings" aria-label="选择对比照片">
          <div className="segmented-controls notes-compare-modes" role="group" aria-label="照片范围"
            data-selected={modes.findIndex(item => item.id === mode)}>
            {modes.map(item => <button key={item.id} type="button" aria-pressed={item.id === mode}
              disabled={running} onClick={() => setMode(item.id)}>{item.label}</button>)}
          </div>
          {mode !== 'all' && <label>对比角度<AssistantSelect aria-label="对比角度" disabled={running} value={angle} onValueChange={value => changeAngle(value as PhotoAngle)}>
            {angleOptions.map(group => <option key={group.angle} value={group.angle}>{photoAngles[group.angle]}</option>)}
          </AssistantSelect></label>}
          <div className="notes-section-heading"><strong>{mode === 'manual' ? '选择拍摄记录' : '照片分布'}</strong><small role="status">已选 {count} 张</small></div>
          {mode === 'manual' ? <div className="notes-photo-picks" role="group" aria-label={photoAngles[angle] + '照片'}>
            {candidates?.map(({ note }) => {
              const checked = selectedIds.includes(note.id);
              return <button type="button" key={note.id} className="notes-photo-pick" aria-pressed={checked}
                disabled={running} onClick={() => togglePhoto(note.id)}>
                <span><time dateTime={note.date}>{note.date}</time>{note.title && <small>{note.title}</small>}</span>
                <span className="notes-pick-check" aria-hidden="true">{checked && <CheckIcon />}</span>
              </button>;
            })}
          </div> : <ul className="notes-angle-counts">
            {groups.map(group => <li key={group.angle}><span>{photoAngles[group.angle]}</span><strong>{group.photos.length} 张</strong></li>)}
          </ul>}
          {count < 2 && <p className="notes-help">请至少选择两张照片。</p>}
        </section>
        {count >= 2 && <section className="notes-ai" aria-label="AI 照片分析">
          {provider && <label>分析服务<AssistantSelect aria-label="分析服务" disabled={running} value={provider} onValueChange={value => setPreferredProvider(value as BodyReviewProvider)}>
            {providers.map(value => <option key={value} value={value}>{providerLabels[value]}</option>)}
          </AssistantSelect></label>}
          {!running && <button type="button" className="secondary-button" disabled={!config || !provider || legacyLimit}
            onClick={() => { setIncludeTraining(resumable ? !!unfinished.current?.includeTraining : false); setShowConfirm(true); }}>
            <GaugeIcon aria-hidden="true" />{resumable ? '继续分析' : '用 AI 分析对比'}</button>}
          {progress ? <div className="notes-analysis-progress">
            <div className="notes-section-heading">
              <strong>{stopping ? '本批结束后停止' : progress.phase === 'summary' ? '正在整理报告' : progress.angle ? '正在分析' + photoAngles[progress.angle] : '正在准备照片'}</strong>
              <small role="status">已分析 {progress.completed} / {progress.total} 张</small>
            </div>
            <progress aria-label="已分析的照片" value={progress.completed} max={progress.total} />
            {!stopping && <button type="button" className="dock-link" onClick={() => {
              active.current?.abort();
              setStopping(true);
            }}>停止后续分析</button>}
          </div> : <>
            <small className="notes-help">{!config ? '使用主设备通过 HTTPS 连接电脑后可分析。'
              : availabilityError ? '暂时无法检查电脑上的分析服务。'
              : !availability ? '正在检查电脑上的分析服务…'
              : !provider ? '可在电脑安装并登录 Antigravity CLI，在助手页连接 Copilot，或配置本地视觉模型。'
              : legacyLimit ? '更新电脑配套服务后可分批分析全部照片。'
              : provider === 'local' ? '由电脑上的本地模型处理。' : '确认后使用所选服务和对应账号的额度。'}</small>
            {availabilityError && <button type="button" className="dock-link" onClick={() => setCheckAttempt(value => value + 1)}>重新检查</button>}
            {feedback?.key === selectionKey && <p className="notes-help" role={feedback.error ? 'alert' : 'status'}>
              {feedback.error ?? '分析已停止，可继续上次进度。'}</p>}
          </>}
        </section>}
        {reportForSelection && <div className="notes-timeline-report" aria-live="polite">
          <section className="notes-report">
            <div className="notes-section-heading"><strong>照片观察</strong>
              <small>{providerLabels[reportForSelection.provider]} · {count} 张</small></div>
            <ReviewDetails report={reportForSelection.result.summary} />
            {savedObservation && <p className="notes-help" role="status">{savedObservation}</p>}
          </section>
          {reportForSelection.result.angles?.map(part => <details className="notes-report notes-angle-report" key={part.angle}>
            <summary>{photoAngles[part.angle]}<small>{part.start}{part.end !== part.start && ' 至 ' + part.end}</small></summary>
            <ReviewDetails report={part.report} />
          </details>)}
        </div>}
        {previews.length > 0 && <section className="notes-preview" aria-label="照片预览">
          {previews.length < count && <p className="notes-help">预览显示各角度的首尾照片。AI 分析会包含全部 {count} 张。</p>}
          <div className="notes-compare-grid notes-compare-photos" aria-busy={!images && !photoError}>
            {previews.map((photo, index) => <figure key={photo.photoId} className="notes-photo">
              <figcaption><time dateTime={photo.date}>{photo.date}</time>{mode === 'all' && ' · ' + photoAngles[photo.angle]}</figcaption>
              {images ? <img alt={photo.date + '的' + photoAngles[photo.angle] + '对比照片'} src={photoUrl(images[index]!)} />
                : <span className="notes-photo-placeholder" role={photoError ? 'alert' : undefined}>{photoError ? '无法读取' : '读取中…'}</span>}
            </figure>)}
          </div>
        </section>}
      </div>
    </AssistantSettingsSheet>
    {showConfirm && config && provider && <ConfirmationDialog
      title={'分析 ' + count + ' 张照片？'} icon={<ShieldIcon />} confirmLabel={resumable ? '确认继续' : '发送并分析'}
      onClose={() => setShowConfirm(false)} onConfirm={startAnalysis}>
      <p>{selectionTitle}的{count}张照片将{provider === 'local' ? '发送给电脑上的 Ollama 处理。'
        : '经电脑发送给 ' + providerLabels[provider] + '，使用对应账号的额度。'}</p>
      {(count > aiLimit || groups.length > 1) && <p>按角度分批分析，最后生成一份汇总。照片越多，耗时越长。</p>}
      {onUseForTraining && <label className="notes-check"><input type="checkbox" checked={useObservation}
        onChange={event => setUseObservation(event.target.checked)} />加密保存本次文字观察，自动用于综合分析（可发送至 Antigravity 或已启用的 Copilot，不重复上传原图）</label>}
      <label className="notes-check"><input type="checkbox" checked={includeTraining} disabled={resumable}
        onChange={event => setIncludeTraining(event.target.checked)} />附上这段时间的训练组数、体重和腰围记录</label>
    </ConfirmationDialog>}
  </>;
}
