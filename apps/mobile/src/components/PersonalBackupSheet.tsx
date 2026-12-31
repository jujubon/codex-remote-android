import './training.css';
import { saveBackup } from '../lib/saveBackup';
import { useEffect, useId, useRef, useState } from 'react';
import { localTodoDay } from '../lib/personalTodos';
import { personalParts, previewSet, restoreSet, type Categories } from '../lib/personalBackup';
import { privateJournal } from '../lib/privateNotes';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { BackupSummary, RestoreSummary } from './BackupSummary';
import { readBackupReceipt, recordBackupReceipt } from '../lib/backupSummary';

const labels = { todos: '个人待办与提醒', training: '健身历史、模板及身体测量', note: '备忘录和随附照片', body: '身材记录与照片' };
const categoriesLabel = { todos: '待办', training: '健身', note: '备忘录', body: '身材记录' };

export function PersonalBackupSheet({ onClose, onImported }: { onClose: () => void; onImported: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [categories, set] = useState<Categories>({ todos: true, training: true, note: false, body: false });
  const [opening, open] = useState(false);
  const [file, choose] = useState<File[]>();
  const [partial, allowPartial] = useState(false);
  const [password, change] = useState('');
  const [repeat, confirm] = useState('');
  const [preview, show] = useState<Awaited<ReturnType<typeof previewSet>>>();
  const [busy, lock] = useState(false);
  const [status, say] = useState('');
  const [receipt, setReceipt] = useState(() => readBackupReceipt('personal'));
  const hasAdditions = preview?.counts.some(item => item.added > 0);
  const running = useRef(false);
  useEffect(() => { dialog.current?.showModal(); }, []);
  function reset() { allowPartial(false); change(''); confirm(''); show(undefined); choose(undefined); say(''); }
  async function run() {
    if (running.current || (preview && !hasAdditions)) return;
    running.current = true;
    lock(true);
    say('');
    let saved = 0;
    let requested = false;
    try {
      if (preview) {
        const warning = await restoreSet(preview, password, partial);
        reset();
        say('恢复完成。' + warning);
        onImported();
      } else if (opening) {
        if (!file) throw new Error('请选择加密文件。');
        show(await previewSet(file, password));
      } else {
        if (repeat !== password) throw new Error('两次输入的口令不一致。');
        if (password.length < 8) throw new Error('请设置至少 8 位的备份口令。');
        for await (const data of personalParts(categories, password)) {
          const name = 'RoveDock-Personal-' + localTodoDay() + '-' + (saved + 1) + '.json';
          say('请保存第 ' + (saved + 1) + ' 份文件');
          const result = await saveBackup(name, data);
          if (result === 'requested') requested = true;
          if (!result) {
            say('已取消。已保存 ' + saved + ' 份，尚未全部导出。');
            return;
          }
          saved++;
        }
        if (requested) {
          reset();
          say('已请求下载 ' + saved + ' 份备份，请在浏览器下载列表中核对文件是否齐全。');
          return;
        }
        setReceipt(recordBackupReceipt('personal', saved, (Object.keys(categories) as (keyof Categories)[])
          .filter(key => categories[key]).map(key => categoriesLabel[key])));
        reset();
        say('已导出 ' + saved + ' 份加密备份，请妥善保管文件和口令。');
      }
    } catch (error) {
      say((preview ? '部分记录可能已恢复，可重试。' : saved ? (requested ? '已请求下载 ' : '已导出 ') + saved + ' 份，尚未完成。' : '')
        + (error instanceof Error ? error.message : '操作未完成。'));
    } finally { running.current = false; lock(false); }
  }
  return <AssistantSettingsSheet dialogRef={dialog} titleId={title} title="备份与恢复" closeLabel="关闭备份与恢复"
    dirty={!!(file || password || repeat || preview)} onClosed={onClose} className="training-template-sheet" locked={busy}>
    <form className="training-backup-content personal-backup" onSubmit={e => { e.preventDefault(); if (!preview) void run(); }}>
      <div className="segmented-controls" data-selected={opening ? 1 : 0} role="group" aria-label="备份操作">
        {['导出备份','恢复备份'].map((label, index) => <button key={label} type="button" disabled={busy}
          aria-pressed={opening === !!index} onClick={() => { if (opening !== !!index) { reset(); open(!!index); } }}>{label}</button>)}
      </div>
      {!opening && <BackupSummary receipt={receipt} />}
      {preview ? <>
        <RestoreSummary at={preview.createdAt} counts={preview.counts} />
        <div className="volume-list">
          <strong>{preview.verification.message}</strong>
          <details><summary>已核验文件 · {preview.verified.length} 份</summary>
            {preview.verified.map((item, i) => <p key={i}>{item.volume && '第 ' + item.volume.index + ' 卷 · '}{item.file.name}
              <small> · {Math.ceil(item.file.size / 1024)} KB</small></p>)}
          </details>
          {!!preview.differences.length && <details><summary>待办与笔记差异 · 最多显示 20 条</summary>
            {preview.differences.map((text, i) => <p key={i}>{text}</p>)}
          </details>}
          {!!preview.conflicts && <small>{preview.conflicts} 条同编号记录有差异，保留本机版本（含回收站）。</small>}
          {preview.verification.partial && <label className="backup-category"><input type="checkbox" checked={partial}
            onChange={e => allowPartial(e.target.checked)} />只合并本次所选分卷</label>}
        </div>
        {!!preview.todoCount && <p className="utility-muted">新待办会重新安排提醒。</p>}
        <button type="button" className="secondary-button" disabled={busy} onClick={reset}>重新选择文件</button>
      </> : <>
        {opening ? <label>选择同一批加密文件<input multiple required disabled={busy} type="file" accept=".json,application/json"
          onChange={e => { choose(e.target.files?.length ? Array.from(e.target.files) : undefined); say(''); }}/></label> :
          <div>{(Object.keys(labels) as (keyof Categories)[]).map(k => <label className="backup-category" key={k}>
            <input type="checkbox" checked={categories[k]} disabled={busy} onChange={e => set({ ...categories, [k]: e.target.checked })}/>{labels[k]}
          </label>)}</div>}
        <p className="utility-muted">仅在本机加解密。照片较多时自动分卷，每卷最多 8 MB，末卷含加密清单。恢复时可多选同一批文件。草稿、历史版本和回收站不在备份内。</p>
        <p className="backup-passphrase-note">请另存口令，遗忘后无法找回。</p>
        <label>备份口令<input type="password" required autoComplete={opening ? 'current-password' : 'new-password'} maxLength={200}
          value={password} disabled={busy} onChange={e => change(e.target.value)}/></label>
        {!opening && <label>确认口令<input type="password" required autoComplete="new-password" maxLength={200} value={repeat}
          disabled={busy} onChange={e => confirm(e.target.value)}/></label>}
      </>}
      <button className="primary-button" type={preview ? 'button' : 'submit'} onClick={preview ? () => void run() : undefined}
        disabled={busy || (!!preview && (!hasAdditions || (preview.verification.partial && !partial))) || (!opening && !Object.values(categories).some(Boolean))}>
        {busy ? '处理中…' : preview ? '确认合并' : opening ? '解密并预览' : '导出加密文件'}
      </button>
      {status && <p role="status">{status}</p>}
      <p className="utility-muted">不包含账号、对话草稿或密码。密码箱需独立验证和备份。</p>
      <button className="secondary-button" type="button" disabled={busy} onClick={() => {
        reset(); void privateJournal.openVault().catch(() => say('需要 Android 11 或以上版本并设置屏幕锁。'));
      }}>打开密码箱</button>
    </form>
  </AssistantSettingsSheet>;
}
