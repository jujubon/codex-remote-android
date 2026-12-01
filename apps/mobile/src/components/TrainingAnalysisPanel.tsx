import { useEffect, useId, useState } from 'react';
import { Preferences } from '@capacitor/preferences';
import type { TrainingReviewInput, TrainingReviewText } from '@codex-mobile/protocol';
import type { RemoteConfig } from '../lib/configStore';
import { deviceRequest } from '../lib/deviceTools';
import { matchesTrainingAnalysis, trainingAnalysisSnapshot } from '../lib/trainingReview';
import { loadTrainingReview, saveTrainingReview, type SavedTrainingReview } from '../lib/trainingStore';
import { ConfirmationDialog } from './ConfirmationDialog';
import { GaugeIcon } from './Icons';

let active: { key: string; snapshot: string; job: Promise<SavedTrainingReview> } | undefined;

async function runAnalysis(config: RemoteConfig, key: string, input: TrainingReviewInput, snapshot: string) {
  const text = await deviceRequest<TrainingReviewText>(config, 'training/review', input);
  if ([text.summary, text.progress, text.next].some(value => typeof value !== 'string' || !value.trim())) {
    throw new Error('Antigravity 返回的分析不完整。');
  }
  const result = { snapshot, text };
  await saveTrainingReview(key, result);
  return result;
}

export function TrainingAnalysisPanel({ reportKey, input, config, scope, unavailable }: {
  reportKey: string; input: TrainingReviewInput; config?: RemoteConfig; scope?: string; unavailable?: string;
}) {
  const key = scope ? 'codex.remote.training-analysis.' + scope : undefined;
  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(Boolean(key));
  const [confirm, setConfirm] = useState(false);
  const [settingsError, setSettingsError] = useState('');
  const heading = useId();

  useEffect(() => {
    if (!key) return;
    let current = true;
    void Preferences.get({ key }).then(({ value }) => {
      if (current) setEnabled(value === '1');
    }).catch(() => { if (current) setSettingsError('暂时无法读取自动分析设置。'); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [key]);

  async function enable() {
    if (!key) return;
    await Preferences.set({ key, value: '1' });
    setSettingsError('');
    setEnabled(true);
  }

  async function disable() {
    if (!key) return;
    setEnabled(false);
    setSettingsError('');
    try { await Preferences.set({ key, value: '0' }); }
    catch { setSettingsError('本次已暂停自动分析，关闭设置写入失败，请重试。'); }
  }

  return <section className="training-card training-ai-review" aria-labelledby={heading}>
    <header className="training-ai-heading">
      <span className="training-ai-icon"><GaugeIcon /></span>
      <div><h2 id={heading}>训练分析</h2><small>Antigravity</small></div>
      {key && <button className="training-ai-switch computer-control-switch" type="button" role="switch"
        aria-checked={enabled} aria-label="自动分析" disabled={loading || confirm}
        onClick={() => { if (enabled) void disable(); else setConfirm(true); }}>
        <span>自动分析</span><span className="computer-control-track" aria-hidden="true" />
      </button>}
    </header>
    {!loading && input.current.sessions > 0 && <AnalysisResult key={reportKey} enabled={enabled}
      reportKey={reportKey} input={input} config={config} unavailable={unavailable} />}
    {!loading && input.current.sessions === 0 && <p className="training-ai-note">有训练记录的周期可以生成分析。</p>}
    {settingsError && <p className="training-review-error" role="alert">{settingsError}</p>}
    {confirm && <ConfirmationDialog title="开启自动训练分析？" icon={<GaugeIcon />} confirmLabel="开启自动分析"
      onConfirm={enable} onClose={() => setConfirm(false)}>
      <p>打开「分析」查看有记录的周期时，手机会通过已配对的电脑把该周期的训练统计和部分动作对照发给 Antigravity。报告留在手机上，可以随时关闭自动分析。</p>
    </ConfirmationDialog>}
  </section>;
}

function AnalysisResult({ enabled, reportKey, input, config, unavailable }: {
  enabled: boolean; reportKey: string; input: TrainingReviewInput; config?: RemoteConfig; unavailable?: string;
}) {
  const [saved, setSaved] = useState<SavedTrainingReview>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [lastError, setLastError] = useState<{ snapshot: string; message: string }>();
  const [visible, setVisible] = useState(() => !document.hidden);
  const snapshot = trainingAnalysisSnapshot(input);
  const fresh = matchesTrainingAnalysis(saved?.snapshot, snapshot);
  const error = lastError?.snapshot === snapshot ? lastError.message : undefined;

  useEffect(() => {
    const visibility = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', visibility);
    return () => document.removeEventListener('visibilitychange', visibility);
  }, []);

  useEffect(() => {
    if (unavailable) setLastError(undefined);
  }, [unavailable]);

  useEffect(() => {
    let current = true;
    void loadTrainingReview(reportKey).then(report => { if (current) setSaved(report); })
      .catch(() => undefined).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [reportKey]);

  useEffect(() => {
    if (loading || !enabled || !config || unavailable || fresh || error || !visible) return;
    const connection = config;
    let current = true;
    const maySend = () => current && !document.hidden;
    const timer = window.setTimeout(() => void generate(), 400);

    async function generate() {
      if (!maySend()) return;
      setBusy(true);
      try {
        while (maySend()) {
          if (active) {
            if (active.key === reportKey && active.snapshot === snapshot) {
              const report = await active.job;
              if (current) setSaved(report);
              return;
            }
            await active.job.catch(() => undefined);
            continue;
          }
          const prior = await loadTrainingReview(reportKey);
          if (!maySend()) return;
          if (prior && matchesTrainingAnalysis(prior.snapshot, snapshot)) {
            setSaved(prior);
            return;
          }
          if (active) continue;
          const job = runAnalysis(connection, reportKey, input, snapshot).finally(() => { active = undefined; });
          active = { key: reportKey, snapshot, job };
          const report = await job;
          if (current) setSaved(report);
          return;
        }
      } catch (failure) {
        if (current) setLastError({ snapshot, message: failure instanceof Error ? failure.message : '分析暂时无法完成。' });
      } finally {
        if (current) setBusy(false);
      }
    }

    return () => { current = false; window.clearTimeout(timer); };
  }, [config, enabled, error, fresh, input, loading, reportKey, snapshot, unavailable, visible]);

  const running = busy && enabled && !unavailable && visible && !fresh && !error;
  return <>
    {saved && <dl className="training-ai-text">
      <div><dt>训练回顾</dt><dd>{saved.text.summary}</dd></div>
      <div><dt>表现变化</dt><dd>{saved.text.progress}</dd></div>
      <div><dt>下次关注</dt><dd>{saved.text.next}</dd></div>
    </dl>}
    {loading && <p className="training-ai-note" role="status">正在读取已保存的分析…</p>}
    {running && <p className="training-ai-note" role="status">{saved ? '正在更新分析…' : 'Antigravity 正在分析这段训练…'}</p>}
    {!loading && !running && unavailable && (!saved || !fresh) && <p className="training-ai-note">{unavailable}</p>}
    {!loading && !unavailable && !enabled && (!saved || !fresh) && <p className="training-ai-note">开启后，查看训练周期时会自动生成分析。</p>}
    {error && enabled && !unavailable && <div className="training-ai-retry">
      <p className="training-review-error" role="alert">{error}</p>
      <button className="training-text-button" type="button" onClick={() => { setBusy(false); setLastError(undefined); }}>重试</button>
    </div>}
  </>;
}
