import './training.css';
import { saveBackup } from '../lib/saveBackup';
import { useEffect, useId, useRef, useState } from 'react';
import { localTodoDay } from '../lib/personalTodos';
import { personalParts, previewPersonal, restorePersonal, type Categories } from '../lib/personalBackup';
import { privateJournal } from '../lib/privateNotes';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';

const labels = { todos: '个人待办与提醒', training: '健身历史、模板及身体测量', note: '备忘录和随附照片', body: '身材记录与照片' };

export function PersonalBackupSheet({ onClose, onImported }: { onClose: () => void; onImported: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [categories, set] = useState<Categories>({ todos: true, training: true, note: false, body: false });
  const [opening, open] = useState(false);
  const [file, choose] = useState<File>();
  const [password, change] = useState('');
  const [repeat, confirm] = useState('');
  const [preview, show] = useState<Awaited<ReturnType<typeof previewPersonal>>>();
  const [busy, lock] = useState(false);
  const [status, say] = useState('');
  useEffect(() => { dialog.current?.showModal(); }, []);
  function reset() { change(''); confirm(''); show(undefined); choose(undefined); say(''); }
  async function run() {
    if (busy) return;
    lock(true);
    say('');
    let saved = 0;
    try {
      if (preview) {
        const warning = await restorePersonal(preview);
        reset();
        say('恢复完成。' + warning);
        onImported();
      } else if (opening) {
        if (!file) throw new Error('请选择加密文件。');
        show(await previewPersonal(file, password));
        change('');
      } else {
        if (repeat !== password) throw new Error('两次输入的口令不一致。');
        if (password.length < 8) throw new Error('请设置至少 8 位的备份口令。');
        for await (const data of personalParts(categories, password)) {
          const name = 'RoveDock-Personal-' + localTodoDay() + '-' + (saved + 1) + '.json';
          say('请保存第 ' + (saved + 1) + ' 份文件');
          if (!await saveBackup(name, data)) {
            say('已取消。已保存 ' + saved + ' 份，尚未全部导出。');
            return;
          }
          saved++;
        }
        reset();
        say('已导出 ' + saved + ' 份加密备份，请妥善保管文件和口令。');
      }
    } catch (error) {
      say((preview ? '部分记录可能已恢复，可重试。' : saved ? '已导出 ' + saved + ' 份，尚未完成。' : '')
        + (error instanceof Error ? error.message : '操作未完成。'));
    } finally { lock(false); }
  }
  return <AssistantSettingsSheet dialogRef={dialog} titleId={title} title="备份与恢复" closeLabel="关闭备份与恢复"
    onClosed={onClose} className="training-template-sheet" locked={busy}>
    <form className="training-backup-content personal-backup" onSubmit={e => { e.preventDefault(); void run(); }}>
      <div className="segmented-controls" data-selected={opening ? 1 : 0} role="group" aria-label="备份操作">
        {['导出备份','恢复备份'].map((label, index) => <button key={label} type="button" disabled={busy}
          aria-pressed={opening === !!index} onClick={() => { reset(); open(!!index); }}>{label}</button>)}
      </div>
      {preview ? <div className="training-backup-preview">
        <h3>将补充以下记录</h3>
        <p>{new Date(preview.createdAt).toLocaleString()}</p>
        <p>{preview.todos.length} 条待办 · {preview.entries.length} 条笔记和身材记录 · {preview.entries.reduce((n,e) => n + e.images.length, 0)} 张照片</p>
        {preview.training && <p>{preview.training.workouts} 次训练 · {preview.training.measurements} 天测量
          {preview.training.profile && ' · 个人资料'}{preview.training.templates && ' · 训练模板'}</p>}
        <p>已有记录不覆盖。新待办会重新安排提醒。</p>
      </div> : <>
        {opening ? <label>选择一份加密文件<input required disabled={busy} type="file" accept=".json,application/json"
          onChange={e => { choose(e.target.files?.[0]); say(''); }}/></label> :
          <div>{(Object.keys(labels) as (keyof Categories)[]).map(k => <label className="backup-category" key={k}>
            <input type="checkbox" checked={categories[k]} disabled={busy} onChange={e => set({ ...categories, [k]: e.target.checked })}/>{labels[k]}
          </label>)}</div>}
        <p className="utility-muted">仅在本机加解密。每份最多 8 MB，大量照片会分批保存，换机后请逐份导入。请另存口令，遗忘后无法找回。</p>
        <label>备份口令<input type="password" required autoComplete={opening ? 'current-password' : 'new-password'} maxLength={200}
          value={password} disabled={busy} onChange={e => change(e.target.value)}/></label>
        {!opening && <label>确认口令<input type="password" required autoComplete="new-password" maxLength={200} value={repeat}
          disabled={busy} onChange={e => confirm(e.target.value)}/></label>}
      </>}
      <button className="primary-button" disabled={busy || (!opening && !Object.values(categories).some(Boolean))}>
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
