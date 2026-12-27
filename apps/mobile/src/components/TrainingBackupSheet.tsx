import { saveBackup } from '../lib/saveBackup';
import { useEffect, useId, useRef, useState } from 'react';
import type { RemoteConfig } from '../lib/configStore';
import { deviceRequest } from '../lib/deviceTools';
import { trainingDateKey } from '../lib/training';
import { decryptTrainingBackup, encryptTrainingBackup, maxTrainingBackupBytes, type TrainingBackup } from '../lib/trainingBackup';
import { readTrainingBackup, restoreTrainingBackup } from '../lib/trainingStore';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { BackupSummary, RestoreSummary } from './BackupSummary';
import { readBackupReceipt, recordBackupReceipt, trainingCounts } from '../lib/backupSummary';

async function saveFile(data: string) {
  const name = `RoveDock-Training-${trainingDateKey(new Date())}.json`;
  return saveBackup(name, data);
}

export function TrainingBackupSheet({ computer, onImported, onClose }: {
  computer?: RemoteConfig; onImported: () => Promise<void>; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [mode, setMode] = useState<'save' | 'open'>('save');
  const [source, setSource] = useState<'file' | 'computer'>('file');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<{ backup: TrainingBackup; changes: Awaited<ReturnType<typeof restoreTrainingBackup>> }>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const running = useRef(false);
  const [receipt, setReceipt] = useState(() => readBackupReceipt('training'));
  const counts = preview ? trainingCounts(preview.backup, preview.changes) : [];
  useEffect(() => { dialog.current?.showModal(); }, []);

  function reset() {
    setPreview(undefined);
    setPassword('');
    setRepeat('');
    setFile(undefined);
    setStatus('');
  }

  async function run() {
    if (running.current || (preview && !counts.some(item => item.added > 0))) return;
    running.current = true;
    setBusy(true);
    setStatus('');
    try {
      if (preview) {
        const result = await restoreTrainingBackup(preview.backup, true);
        reset();
        await onImported();
        setStatus(`已导入 ${result.workouts} 次训练和 ${result.measurements} 天身体测量。`);
      } else if (mode === 'save') {
        if (password !== repeat) throw new Error('两次输入的口令不一致。');
        const data = await encryptTrainingBackup(await readTrainingBackup(), password);
        if (source === 'computer') {
          if (!computer) throw new Error('电脑未连接。');
          const result = await deviceRequest<{ saved: boolean }>(computer, 'training/backup', { data });
          if (!result.saved) throw new Error('电脑未确认备份成功。');
          setStatus('加密备份已保存到电脑。');
        } else {
          const result = await saveFile(data);
          if (result !== true) {
            setPassword('');
            setRepeat('');
            setStatus(result === 'requested' ? '已请求下载备份，请在浏览器下载列表中核对。' : '已取消导出。');
            return;
          }
          setStatus('加密备份文件已导出。');
        }
        setReceipt(recordBackupReceipt('training', 1, ['健身', source === 'computer' ? '配对电脑' : '文件']));
        setPassword('');
        setRepeat('');
      } else {
        if (source === 'file' && (!file || file.size > maxTrainingBackupBytes)) throw new Error('请选择不超过 8 MB 的备份文件。');
        if (source === 'computer' && !computer) throw new Error('电脑未连接。');
        const data = source === 'file' ? await file!.text()
          : (await deviceRequest<{ data?: string }>(computer!, 'training/backup')).data;
        if (!data) throw new Error('电脑上没有可用的健身备份。');
        const backup = await decryptTrainingBackup(data, password);
        setPreview({ backup, changes: await restoreTrainingBackup(backup, false) });
        setPassword('');
      }
    } catch (error) { setStatus(error instanceof Error ? error.message : '暂时无法处理备份。'); }
    finally { running.current = false; setBusy(false); }
  }

  return <AssistantSettingsSheet dialogRef={dialog} titleId={titleId} title="健身备份与恢复" onClosed={onClose}
    dirty={!!(file || password || repeat || preview)} closeLabel="关闭健身备份" className="training-template-sheet" locked={busy}>
    <div className="training-backup-content">
      <div className="segmented-controls" data-selected={mode === 'save' ? 0 : 1} role="group" aria-label="备份操作">
        <button type="button" aria-pressed={mode === 'save'} disabled={busy} onClick={() => { if (mode !== 'save') { reset(); setMode('save'); } }}>备份</button>
        <button type="button" aria-pressed={mode === 'open'} disabled={busy} onClick={() => { if (mode !== 'open') { reset(); setMode('open'); } }}>恢复</button>
      </div>
      <p className="utility-muted">包含已完成训练、模板、档案和身体测量。照片和进行中的训练使用各自的本机记录。</p>
      {mode === 'save' && <BackupSummary receipt={receipt} />}
      {preview ? <>
        <RestoreSummary at={preview.backup.createdAt} counts={counts} />
        <p className="utility-muted">文件完整性和记录格式校验通过。按训练编号和测量日期核对，已有模板、档案及同日测量不会覆盖。</p>
        <button type="button" disabled={busy} className="secondary-button" onClick={reset}>重新选择备份</button>
      </> : <form className="training-personal-form" id={titleId + '-form'} onSubmit={event => { event.preventDefault(); void run(); }}>
        {(computer || source === 'computer') && <div className="segmented-controls" data-selected={source === 'file' ? 0 : 1} role="group" aria-label="备份位置">
          <button type="button" aria-pressed={source === 'file'} disabled={busy} onClick={() => { reset(); setSource('file'); }}>备份文件</button>
          <button type="button" aria-pressed={source === 'computer'} disabled={busy || !computer} onClick={() => { reset(); setSource('computer'); }}>配对电脑</button>
        </div>}
        {source === 'computer' && mode === 'save' && <p className="utility-muted">电脑保留最近一份加密备份，保存会替换上一份。</p>}
        {mode === 'open' && source === 'file' && <label>选择加密备份文件<input type="file" accept="application/json,.json"
          disabled={busy} onChange={event => setFile(event.currentTarget.files?.[0])} /></label>}
        <label>备份口令<input type="password" autoComplete={mode === 'save' ? 'new-password' : 'off'}
          minLength={mode === 'save' ? 8 : 1} maxLength={200} required disabled={busy} value={password}
          onChange={event => setPassword(event.target.value)} /></label>
        {mode === 'save' && <label>再次输入口令<input type="password" autoComplete="new-password"
          minLength={8} maxLength={200} required disabled={busy} value={repeat} onChange={event => setRepeat(event.target.value)} /></label>}
      </form>}
      {status && <p className="computer-feedback" role="status">{status}</p>}
      <div className="training-template-actions">
        {preview ? <button type="button" className="primary-button" disabled={busy || !counts.some(item => item.added > 0)} onClick={() => void run()}>
          {busy ? '正在导入…' : '确认导入'}</button>
          : <button type="submit" className="primary-button" form={titleId + '-form'} disabled={busy}>
            {busy ? '正在处理…' : mode === 'save' ? source === 'computer' ? '保存到电脑' : '导出加密文件' : '解密并预览'}</button>}
      </div>
    </div>
  </AssistantSettingsSheet>;
}
