import { useEffect, useId, useState } from 'react';
import { Preferences } from '@capacitor/preferences';
import { readTrainingReviewText, type TrainingReviewInput, type TrainingReviewText } from '@codex-mobile/protocol';
import type { RemoteConfig } from '../lib/configStore';
import { deviceRequest } from '../lib/deviceTools';
import { trainingAnalysisSnapshot } from '../lib/trainingReview';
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

async function readSavedAnalysis(config: RemoteConfig, snapshot: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(snapshot));
  const fingerprint = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  const { report } = await deviceRequest<{ report: unknown }>(config, 'training/review/saved', { snapshot: fingerprint });
  return readTrainingReviewText(report);
}

export function TrainingAnalysisPanel({ reportKey, input, config, scope, unavailable, copilotAvailable }: {
  reportKey: string; input: TrainingReviewInput; config?: RemoteConfig; scope?: string; unavailable?: string; copilotAvailable?: boolean;
}) {
  const key = scope ? 'codex.remote.training-analysis.' + scope : undefined;
  const [preference, setPreference] = useState<'0' | '1' | 'auto'>('0');
  const enabled = preference !== '0';
  const allowCopilot = preference === 'auto' && Boolean(copilotAvailable);
  const [loading, setLoading] = useState(Boolean(key));
  const [confirm, setConfirm] = useState(false);
  const [settingsError, setSettingsError] = useState('');
  const heading = useId();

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
      <div><h2 id={heading}>训练分析</h2><small>{allowCopilot ? 'Antigravity · Copilot 后备' : 'Antigravity'}</small></div>
      {key && <button className="training-ai-switch computer-control-switch" type="button" role="switch"
        aria-checked={enabled} aria-label="自动分析" disabled={loading || confirm}
        onClick={() => { if (enabled) void disable(); else setConfirm(true); }}>
        <span>自动分析</span><span className="computer-control-track" aria-hidden="true" />
      </button>}
    </header>
    {key && enabled && copilotAvailable && !allowCopilot && <button type="button" className="training-text-button"
      disabled={confirm} onClick={() => setConfirm(true)}>启用 Copilot 后备</button>}
    {!loading && input.current.sessions > 0 && <AnalysisResult key={reportKey} enabled={enabled} allowCopilot={allowCopilot}
      reportKey={(scope ?? 'offline') + ':' + reportKey} input={input} config={config} unavailable={unavailable} />}
    {!loading && input.current.sessions === 0 && <p className="training-ai-note">有训练记录的周期可以生成分析。</p>}
    {settingsError && <p className="training-review-error" role="alert">{settingsError}</p>}
    {confirm && <ConfirmationDialog title={enabled ? '启用 Copilot 后备？' : '开启自动训练分析？'} icon={<GaugeIcon />} confirmLabel={enabled ? '启用后备' : '开启自动分析'}
      onConfirm={enable} onClose={() => setConfirm(false)}>
      <p>有新训练数据时，电脑会把涉及的训练统计、动作对照和已填写的个人背景发送给 Antigravity。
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
  const [visible, setVisible] = useState(() => !document.hidden);
  const snapshot = trainingAnalysisSnapshot(input);
  const fresh = report?.snapshot === snapshot;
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
    if (!config || unavailable || fresh || error || !visible) return;
    const connection = config;
    let current = true;
    const maySend = () => current && !document.hidden;
    const timer = window.setTimeout(() => void generate(), 400);

    async function generate() {
      if (!maySend()) return;
      setOperation('read');
      try {
        const text = await readSavedAnalysis(connection, snapshot).catch(() => undefined);
        if (!maySend()) return;
        if (text) {
          setReport(rememberReport(reportKey, { snapshot, text }));
          return;
        }
        if (!enabled) return;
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
  }, [allowCopilot, config, enabled, error, fresh, input, reportKey, snapshot, unavailable, visible]);

  useEffect(() => { setLastError(undefined); }, [allowCopilot]);

  const running = operation && !unavailable && visible && !fresh && !error;
  return <>
    {report && <dl className="training-ai-text">
      <div><dt>训练回顾</dt><dd>{report.text.summary}</dd></div>
      <div><dt>表现变化</dt><dd>{report.text.progress}</dd></div>
      <div><dt>下次关注</dt><dd>{report.text.next}</dd></div>
    </dl>}
    {running && <p className="training-ai-note" role="status">{operation === 'read' ? '正在读取已保存的报告…'
      : report ? '正在更新分析…' : '正在分析这段训练…'}</p>}
    {!running && unavailable && !fresh && <p className="training-ai-note">{unavailable}</p>}
    {!running && !unavailable && !enabled && !fresh && <p className="training-ai-note">开启后，有新训练数据时会自动生成分析。</p>}
    {error && enabled && !unavailable && <div className="training-ai-retry">
      <p className="training-review-error" role="alert">{error}</p>
      <button className="training-text-button" type="button" onClick={() => { setOperation(undefined); setLastError(undefined); }}>重试</button>
    </div>}
  </>;
}
