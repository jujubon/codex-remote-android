import { useEffect, useId, useState } from 'react';
import { Preferences } from '@capacitor/preferences';
import { readTrainingReviewText, trainingVerdict, type TrainingPhotoEvidence, type TrainingProgress,
  type TrainingReviewInput, type TrainingReviewText } from '@codex-mobile/protocol';
import type { RemoteConfig } from '../lib/configStore';
import { deviceRequest } from '../lib/deviceTools';
import { trainingAnalysisSnapshot } from '../lib/trainingReview';
import { bodyMetrics, trainingGoals } from '../lib/trainingPersonalData';
import { ConfirmationDialog } from './ConfirmationDialog';
import { GaugeIcon } from './Icons';

type AnalysisReport = { snapshot: string; text: TrainingReviewText };
const reports = new Map<string, AnalysisReport>();
const reportLimit = 12;
let active: { key: string; snapshot: string; job: Promise<AnalysisReport> } | undefined;

function rememberReport(key: string, report: AnalysisReport) {
  reports.delete(key);
  reports.set(key, report);
  if (reports.size > reportLimit) reports.delete(reports.keys().next().value!);
  return report;
}

async function runAnalysis(config: RemoteConfig, key: string, input: TrainingReviewInput, snapshot: string, allowCopilot: boolean) {
  const text = readTrainingReviewText(await deviceRequest<unknown>(config, 'training/review', allowCopilot ? { ...input, provider: 'auto' } : input));
  if (!text) {
    throw new Error('没有生成可用的训练结论，请重试。');
  }
  return rememberReport(key, { snapshot, text });
}

async function readSavedAnalysis(config: RemoteConfig, snapshot: string, format: TrainingReviewInput['format']) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(snapshot));
  const fingerprint = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  const { report, comprehensive } = await deviceRequest<{ report: unknown; comprehensive?: boolean }>(
    config, 'training/review/saved', { snapshot: fingerprint, format });
  return { text: readTrainingReviewText(report), supported: format !== 2 || comprehensive === true };
}

const verdictLabels: Record<TrainingProgress, string> = {
  improved: '有进步', declined: '表现回落', steady: '表现持平', mixed: '进步与回落并存', insufficient: '目前证据不足',
};

export function TrainingAnalysisPanel({ reportKey, input, config, scope, unavailable, copilotAvailable,
  photoEvidence, onRemovePhotos, onShowPhotoMonth, onOpenRecords }: {
  reportKey: string; input: TrainingReviewInput; config?: RemoteConfig; scope?: string; unavailable?: string; copilotAvailable?: boolean;
  photoEvidence?: TrainingPhotoEvidence; onRemovePhotos?: () => void; onShowPhotoMonth: () => void; onOpenRecords?: () => void;
}) {
  const key = scope ? 'codex.remote.training-analysis.' + scope : undefined;
  const [preference, setPreference] = useState<'0' | '1' | 'auto'>('0');
  const enabled = preference !== '0';
  const allowCopilot = preference === 'auto' && Boolean(copilotAvailable);
  const [loading, setLoading] = useState(Boolean(key));
  const [confirm, setConfirm] = useState(false);
  const [settingsError, setSettingsError] = useState('');
  const heading = useId();
  const photos = input.context?.photos;
  const metricNames = bodyMetrics.filter(({ key }) => input.context?.body?.[key]).map(({ label }) => label);
  const hasData = input.current.sessions > 0 || metricNames.length > 0 || Boolean(photos);
  const goal = input.context?.goal;

  useEffect(() => {
    if (!key) return;
    let current = true;
    void Preferences.get({ key }).then(({ value }) => {
      if (current) setPreference(value === '1' || value === 'auto' ? value : '0');
    }).catch(() => { if (current) setSettingsError('暂时无法读取自动分析设置。'); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [key]);

  async function enable() {
    if (!key) return;
    const value = copilotAvailable ? 'auto' : '1';
    await Preferences.set({ key, value });
    setSettingsError('');
    setPreference(value);
  }

  async function disable() {
    if (!key) return;
    setPreference('0');
    setSettingsError('');
    try { await Preferences.set({ key, value: '0' }); }
    catch { setSettingsError('本次已暂停自动分析，关闭设置写入失败，请重试。'); }
  }

  return <section className="training-card training-ai-review" aria-labelledby={heading}>
    <header className="training-ai-heading">
      <span className="training-ai-icon"><GaugeIcon /></span>
      <div><h2 id={heading}>综合分析</h2><small>{allowCopilot ? 'Antigravity · Copilot 后备' : 'Antigravity'}</small></div>
      {key && <button className="training-ai-switch computer-control-switch" type="button" role="switch"
        aria-checked={enabled} aria-label="自动分析" disabled={loading || confirm}
        onClick={() => { if (enabled) void disable(); else setConfirm(true); }}>
        <span>自动分析</span><span className="computer-control-track" aria-hidden="true" />
      </button>}
    </header>
    <ul className="training-analysis-sources" aria-label="本期分析数据">
      {input.current.sessions > 0 && <li>训练 {input.current.sessions} 次</li>}
      {goal && <li>{trainingGoals[goal]}</li>}
      {metricNames.length > 0 && <li>{metricNames.join('、')}</li>}
      {photos && <li>{photos.count} 张照片的观察</li>}
    </ul>
    {photoEvidence ? <div className="training-analysis-attachment">
      <div><strong>照片观察</strong><small>{photoEvidence.start} 至 {photoEvidence.end}</small></div>
      {!photos && <button type="button" className="training-text-button" onClick={onShowPhotoMonth}>查看照片月份</button>}
      <button type="button" className="training-text-button" onClick={onRemovePhotos}>移除</button>
    </div> : onOpenRecords && <button type="button" className="training-text-button training-analysis-add" onClick={onOpenRecords}>从身材记录加入照片观察</button>}
    {key && enabled && copilotAvailable && !allowCopilot && <button type="button" className="training-text-button"
      disabled={confirm} onClick={() => setConfirm(true)}>启用 Copilot 后备</button>}
    {!loading && hasData && <AnalysisResult key={reportKey} enabled={enabled && !photos} allowCopilot={allowCopilot}
      reportKey={(scope ?? 'offline') + ':' + reportKey} input={input} config={config} unavailable={unavailable} />}
    {!loading && !hasData && <p className="training-ai-note">有训练记录、已授权的身体数据或照片观察后，可以生成分析。</p>}
    {settingsError && <p className="training-review-error" role="alert">{settingsError}</p>}
    {confirm && <ConfirmationDialog title={enabled ? '启用 Copilot 后备？' : '开启自动训练分析？'} icon={<GaugeIcon />} confirmLabel={enabled ? '启用后备' : '开启自动分析'}
      onConfirm={enable} onClose={() => setConfirm(false)}>
      <p>有新记录时，电脑会把训练统计、动作对照和已授权的训练档案与身体数据发送给 Antigravity。
        {copilotAvailable && ' Antigravity 暂不可用时，由 GitHub Copilot 处理，使用对应账号的额度。'}</p>
      <p>同一份训练数据会优先使用电脑上已保存的报告。</p>
    </ConfirmationDialog>}
  </section>;
}

function AnalysisResult({ enabled, allowCopilot, reportKey, input, config, unavailable }: {
  enabled: boolean; allowCopilot: boolean; reportKey: string; input: TrainingReviewInput; config?: RemoteConfig; unavailable?: string;
}) {
  const [report, setReport] = useState(() => reports.get(reportKey));
  const [operation, setOperation] = useState<'read' | 'generate'>();
  const [lastError, setLastError] = useState<{ snapshot: string; message: string }>();
  const [confirmedSnapshot, setConfirmedSnapshot] = useState<string>();
  const [confirmSnapshot, setConfirmSnapshot] = useState<string>();
  const [visible, setVisible] = useState(() => !document.hidden);
  const snapshot = trainingAnalysisSnapshot(input);
  const fresh = report?.snapshot === snapshot;
  const error = lastError?.snapshot === snapshot ? lastError.message : undefined;
  const permitted = enabled || confirmedSnapshot === snapshot;

  useEffect(() => {
    const visibility = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', visibility);
    return () => document.removeEventListener('visibilitychange', visibility);
  }, []);

  useEffect(() => {
    if (unavailable) setLastError(undefined);
  }, [unavailable]);

  useEffect(() => {
    if (!config || unavailable || fresh || error || !visible) return;
    const connection = config;
    let current = true;
    const maySend = () => current && !document.hidden;
    const timer = window.setTimeout(() => void generate(), 400);

    async function generate() {
      if (!maySend()) return;
      setOperation('read');
      try {
        const saved = await readSavedAnalysis(connection, snapshot, input.format);
        if (!maySend()) return;
        if (!saved.supported) throw new Error('请更新电脑配套服务以使用综合分析。');
        if (saved.text) {
          setReport(rememberReport(reportKey, { snapshot, text: saved.text }));
          return;
        }
        if (!permitted) return;
        setOperation('generate');
        while (maySend()) {
          if (active) {
            if (active.key === reportKey && active.snapshot === snapshot) {
              const report = await active.job;
              if (current) setReport(report);
              return;
            }
            await active.job.catch(() => undefined);
            continue;
          }
          const prior = reports.get(reportKey);
          if (prior?.snapshot === snapshot) {
            setReport(prior);
            return;
          }
          const job = runAnalysis(connection, reportKey, input, snapshot, allowCopilot).finally(() => { active = undefined; });
          active = { key: reportKey, snapshot, job };
          const report = await job;
          if (current) setReport(report);
          return;
        }
      } catch (failure) {
        if (current) setLastError({ snapshot, message: failure instanceof Error ? failure.message : '分析暂时无法完成。' });
      } finally {
        if (current) setOperation(undefined);
      }
    }

    return () => { current = false; window.clearTimeout(timer); };
  }, [allowCopilot, config, permitted, error, fresh, input, reportKey, snapshot, unavailable, visible]);

  useEffect(() => { setLastError(undefined); }, [allowCopilot]);

  const running = operation && !unavailable && visible && !fresh && !error;
  const currentReport = fresh ? report.text : undefined;
  const verdict = currentReport?.verdict ?? trainingVerdict(input.movements);
  const { improved, declined, steady, unclear } = verdict;
  return <>
    <div className="training-analysis-verdict" data-verdict={verdict.status}>
      <small>同动作表现</small><strong>{verdictLabels[verdict.status]}</strong>
      <span>{[improved ? `${improved} 项进步` : '', declined ? `${declined} 项回落` : '',
        steady ? `${steady} 项持平` : '', unclear ? `${unclear} 项难判断` : ''].filter(Boolean).join(' · ') || '缺少可对照的工作组'}</span>
    </div>
    {currentReport && <dl className="training-ai-text">
      <div><dt>训练效果</dt><dd>{currentReport.summary}</dd></div>
      <div><dt>进步与回落</dt><dd>{currentReport.progress}</dd></div>
      {currentReport.body && <div><dt>体重与围度</dt><dd>{currentReport.body}</dd></div>}
      {currentReport.photos && <div><dt>照片观察</dt><dd>{currentReport.photos}</dd></div>}
      {currentReport.limitations && <div><dt>判断依据与局限</dt><dd>{currentReport.limitations}</dd></div>}
      <div className="training-analysis-next"><dt>下一步建议</dt><dd>{currentReport.next}</dd></div>
    </dl>}
    {running && <p className="training-ai-note" role="status">{operation === 'read' ? '正在读取已保存的报告…'
      : report ? '正在更新分析…' : '正在分析这段训练…'}</p>}
    {!running && unavailable && !fresh && <p className="training-ai-note">{unavailable}</p>}
    {!running && !error && !unavailable && config && !permitted && !fresh && <>
      {input.context?.photos && <p className="training-ai-note">含照片观察的报告需确认后生成。</p>}
      <button type="button" className="secondary-button training-analysis-generate" onClick={() => setConfirmSnapshot(snapshot)}>生成综合报告</button>
    </>}
    {error && !unavailable && <div className="training-ai-retry">
      <p className="training-review-error" role="alert">{error}</p>
      <button className="training-text-button" type="button" onClick={() => { setOperation(undefined); setLastError(undefined); }}>重试</button>
    </div>}
    {confirmSnapshot === snapshot && <ConfirmationDialog title="生成这份综合报告？" icon={<GaugeIcon />} confirmLabel="确认并生成"
      onConfirm={() => { setConfirmedSnapshot(confirmSnapshot); }} onClose={() => setConfirmSnapshot(undefined)}>
      <p>本期训练统计及已授权的档案和测量摘要会由 Antigravity 处理。{allowCopilot && '暂不可用时会改由 GitHub Copilot 处理。'}</p>
      {input.context?.photos && <p>本次还会发送 {input.context.photos.count} 张照片的文字观察和日期。不会再次上传照片。</p>}
      <p>报告会保存在电脑端。</p>
    </ConfirmationDialog>}
  </>;
}
