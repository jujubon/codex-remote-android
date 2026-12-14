import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import type { TrainingPhotoEvidence } from '@codex-mobile/protocol';
import type { RemoteConfig } from '../lib/configStore';
import { encodeNotePhoto, photoAngles, photoUrl, privateJournal, supportsPrivateNotes, type Note, type PhotoAngle } from '../lib/privateNotes';
import { trainingDateKey } from '../lib/training';
import { AssistantSelect } from './AssistantSelect';
import { AssistantSettingsSheet } from './AssistantSettingsSheet';
import { ConfirmationDialog } from './ConfirmationDialog';
import { ArrowLeftIcon, CameraIcon, ChevronRightIcon, ClipboardIcon, FolderIcon, PlusIcon, ShieldIcon, TrashIcon } from './Icons';
import { NotesComparison } from './NotesComparison';
import { NotesCamera } from './NotesCamera';
import { BodyMeasurements } from './BodyMeasurements';
import { SearchField } from './SearchField';
import './private-notes.css';

const angles = Object.keys(photoAngles) as PhotoAngle[];
const byDate = (a: Note, b: Note) => b.date.localeCompare(a.date) || b.editedAt - a.editedAt;
const failureMessage = (failure: unknown, fallback: string) => failure instanceof Error ? failure.message : fallback;

export function NotesScreen({ body, onBack, backLabel, reviewConfig, onUseForTraining }: {
  body: boolean; onBack: () => void; backLabel: string; reviewConfig?: RemoteConfig;
  onUseForTraining?: (evidence: TrainingPhotoEvidence, noteIds: string[]) => Promise<void>;
}) {
  const [notes, setNotes] = useState<Note[]>();
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Note>();
  const [deleting, setDeleting] = useState<Note>();
  const [compare, setCompare] = useState(false);
  const [error, setError] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const supported = supportsPrivateNotes();

  useEffect(() => {
    if (!supported) return;
    let live = true;
    void privateJournal.list().then(({ notes }) => {
      if (live) setNotes(notes);
    }, () => { if (live) setError('暂时无法读取本机备忘录。'); });
    return () => { live = false; };
  }, [supported, loadAttempt]);

  const records = (notes ?? []).filter(note => note.kind === 'body').sort(byDate);
  const query = search.trim().toLocaleLowerCase();
  const normalNotes = (notes ?? []).filter(note => note.kind === 'note' &&
    (!query || (note.title + '\n' + note.text).toLocaleLowerCase().includes(query)))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.editedAt - a.editedAt);
  const visible = body ? records : normalNotes;
  const comparable = records.filter(note => note.photos.length > 0);
  const canCompare = comparable.reduce((total, note) => total + note.photos.length, 0) >= 2;

  function add() {
    setEditing({ id: crypto.randomUUID(), kind: body ? 'body' : 'note', title: '', text: '',
      date: trainingDateKey(new Date()), editedAt: Date.now(), pinned: false, photos: [] });
  }

  async function save(note: Note, images: { id: string; data: string }[]) {
    await privateJournal.save({ note, images });
    setNotes(current => [...(current ?? []).filter(item => item.id !== note.id), note]);
  }

  function openVault() {
    setError('');
    void privateJournal.openVault().catch(failure => setError(failureMessage(failure, '无法打开密码箱。')));
  }

  return <main className="app-screen computer-screen private-notes-screen" data-computer-transition="push">
    <header className="top-bar computer-top-bar">
      <button type="button" className="nav-icon-button" aria-label={backLabel} onClick={onBack}><ArrowLeftIcon /></button>
      <h1>{body ? '身材记录' : '备忘录'}</h1>
      {!body && supported && <button type="button" className="secondary-button notes-add" aria-label="新建备忘"
        disabled={!notes} onClick={add}><PlusIcon aria-hidden="true" />新建</button>}
    </header>
    <div className="computer-scroll private-notes-scroll">
      {body && <BodyMeasurements />}
      {!supported ? <p className="computer-feedback" role="status">请在 Android App 中{body ? '添加或对比身材照片' : '打开本机备忘录和密码箱'}。</p> : <>
        {error && <div className="computer-feedback" data-tone="error" role="alert">{error}
          {!notes && <button type="button" className="secondary-button" onClick={() => { setError(''); setLoadAttempt(attempt => attempt + 1); }}>重新读取</button>}
        </div>}
        {!body ? <>
          <button type="button" className="dock-list-row notes-vault" onClick={openVault}>
            <span className="dock-row-icon"><ShieldIcon /></span>
            <span className="dock-row-copy"><strong>密码箱</strong><small>独立加密 · 验证后查看</small></span><ChevronRightIcon />
          </button>
          <SearchField label="搜索备忘录" placeholder="搜索标题或正文" value={search} onChange={setSearch} />
        </> : <div className="notes-body-heading">
          <h2>照片记录</h2>
          <div className="notes-photo-heading-actions">
            {canCompare && <button type="button" className="secondary-button" onClick={() => setCompare(true)}>对比照片</button>}
            <button type="button" className="secondary-button notes-add" disabled={!notes} onClick={add}>
              <PlusIcon aria-hidden="true" />添加照片
            </button>
          </div>
        </div>}
        {notes ? visible.length ? <div className="dock-list notes-list">
          {visible.map(note => <div className="notes-record" key={note.id}>
            <button type="button" className="dock-list-row" onClick={() => setEditing(note)}>
              <span className="dock-row-icon">{note.kind === 'body' ? <CameraIcon /> : <ClipboardIcon />}</span>
              <span className="dock-row-copy">
                <span className="notes-record-title">
                  <strong>{note.title || (note.kind === 'body' ? note.date : '无标题备忘')}</strong>
                  {note.pinned && note.kind === 'note' && <span className="notes-pin">置顶</span>}
                </span>
                <small>{note.kind === 'body'
                  ? [note.title && note.date, note.photos.map(photo => photoAngles[photo.angle]).join(' · ')].filter(Boolean).join(' · ')
                  : note.text.trim().replace(/\s+/g, ' ') || (note.photos.length ? note.photos.length + ' 张照片' : note.date)}</small>
              </span>
            </button>
            <button type="button" className="nav-icon-button notes-delete" aria-label={`删除 ${note.title || note.date}`}
              onClick={() => setDeleting(note)}><TrashIcon /></button>
          </div>)}
        </div> : <section className="notes-empty">
          <span className="dock-row-icon">{body ? <CameraIcon /> : <ClipboardIcon />}</span>
          <h2>{query && !body ? '没有匹配的备忘' : body ? '记录第一次对比照' : '还没有备忘录'}</h2>
          <p>{query && !body ? '试试标题或正文里的其他关键词。' : body ? '可以分别记录正面、侧面或背面。' : '点「新建」写备忘或拍照。'}</p>
        </section> : !error && <p className="utility-muted" role="status">正在读取{body ? '身材记录' : '本机备忘录'}…</p>}
      </>}
    </div>
    {editing && <NoteEditor key={editing.id} note={editing} onSave={save} onClose={() => setEditing(undefined)} />}
    {compare && <NotesComparison notes={comparable} config={reviewConfig} onClose={() => setCompare(false)} onUseForTraining={onUseForTraining} />}
    {deleting && <ConfirmationDialog title={body ? '删除这条身材记录？' : '删除这条备忘？'} icon={<TrashIcon />} confirmLabel="删除"
      onConfirm={async () => {
        await privateJournal.remove({ id: deleting.id });
        setNotes(current => current?.filter(note => note.id !== deleting.id));
      }} onClose={() => setDeleting(undefined)}>
      <p>将删除这条记录和其中的照片。</p>
    </ConfirmationDialog>}
  </main>;
}

function NoteEditor({ note, onSave, onClose }: {
  note: Note; onSave: (note: Note, images: { id: string; data: string }[]) => Promise<void>; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(note);
  const [images, setImages] = useState<Record<string, string>>({});
  const [sources, setSources] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [exporting, setExporting] = useState<string>();
  const [exported, setExported] = useState(false);
  const [error, setError] = useState('');
  const isBody = draft.kind === 'body';
  const existing = Boolean(note.title || note.text || note.photos.length);

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    let live = true;
    void Promise.all(note.photos.map(async photo => [photo.id, (await privateJournal.photo({ noteId: note.id, photoId: photo.id })).data] as const))
      .then(rows => { if (live) setSources(Object.fromEntries(rows)); }, () => { if (live) setError('一张或多张旧照片无法预览。'); });
    return () => { live = false; };
  }, [note]);

  function selectPhoto(event: ChangeEvent<HTMLInputElement>) {
    const source = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (source) void addPhoto(source);
  }

  async function addPhoto(source: Blob) {
    if (!source || busy || draft.photos.length >= 3) return;
    setBusy(true);
    setError('');
    try {
      const data = await encodeNotePhoto(source);
      const id = crypto.randomUUID();
      const angle = angles.find(value => !draft.photos.some(photo => photo.angle === value)) ?? 'front';
      setImages(current => ({ ...current, [id]: data }));
      setDraft(current => ({ ...current, photos: [...current.photos, { id, angle }] }));
    } catch (failure) { setError(failureMessage(failure, '无法处理这张照片。')); }
    finally { setBusy(false); }
  }

  async function crop(photoId: string, source: string) {
    setBusy(true);
    setError('');
    try {
      const data = await encodeNotePhoto(await (await fetch(photoUrl(source))).blob(), .25);
      const id = crypto.randomUUID();
      setImages(current => ({ ...current, [id]: data }));
      setDraft(current => ({ ...current, photos: current.photos.map(photo => photo.id === photoId ? { ...photo, id } : photo) }));
    } catch { setError('无法裁剪这张照片。'); }
    finally { setBusy(false); }
  }

  async function save() {
    if (busy) return;
    if (!draft.title.trim() && !draft.text.trim() && !draft.photos.length) { setError('先写点内容或选择一张照片。'); return; }
    if (isBody && !draft.photos.length) { setError('身材记录至少需要一张照片。'); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) { setError('请选一个有效日期。'); return; }
    setBusy(true);
    setError('');
    try {
      await onSave({ ...draft, title: draft.title.trim(), editedAt: Date.now() },
        draft.photos.flatMap(({ id }) => images[id] ? [{ id, data: images[id] }] : []));
      dialog.current?.close();
    } catch (failure) { setError(failureMessage(failure, '备忘未保存，请重试。')); }
    finally { setBusy(false); }
  }

  return <><AssistantSettingsSheet dialogRef={dialog} titleId="notes-editor-title" title={existing ? '编辑记录' : isBody ? '新建身材记录' : '新建备忘'}
    closeLabel="关闭编辑" onClosed={onClose} locked={busy} className={cameraOpen ? 'notes-sheet notes-editor notes-camera-underlay' : 'notes-sheet notes-editor'}
    footer={<div className="notes-sheet-footer"><button type="button" className="primary-button" disabled={busy}
      onClick={() => void save()}>{busy ? '正在处理…' : '保存到手机'}</button></div>}>
    <div className="notes-form">
      <label>标题<input value={draft.title} onChange={event => setDraft({ ...draft, title: event.target.value })}
        maxLength={120} placeholder={isBody ? '可选，例如「11 月对比」' : '给备忘录起个名字'} enterKeyHint="next" /></label>
      {isBody && <label>拍摄日期<input type="date" value={draft.date} max={trainingDateKey(new Date())}
        onChange={event => setDraft({ ...draft, date: event.target.value })} /></label>}
      <label>{isBody ? '备注' : '正文'}<textarea rows={4} value={draft.text} maxLength={8000}
        onChange={event => setDraft({ ...draft, text: event.target.value })} placeholder="写点什么…" /></label>
      {!isBody && <label className="notes-check"><input type="checkbox" checked={draft.pinned}
        onChange={event => setDraft({ ...draft, pinned: event.target.checked })} />置顶这条备忘</label>}
      <section className="notes-attachments" aria-label="照片附件">
        <div className="notes-section-heading"><strong>照片</strong><small>{draft.photos.length} / 3</small></div>
        <div className="notes-action-grid">
          <button type="button" className="secondary-button" disabled={busy || draft.photos.length >= 3} onClick={() => setCameraOpen(true)}>
            <CameraIcon aria-hidden="true" />拍照</button>
          <button type="button" className="secondary-button" disabled={busy || draft.photos.length >= 3} onClick={() => picker.current?.click()}>
            <FolderIcon aria-hidden="true" />从相册选择</button>
          <input hidden ref={picker} type="file" accept="image/*" onChange={selectPhoto} />
        </div>
        {draft.photos.length > 0 && <div className="notes-editor-photos">
          {draft.photos.map((photo, index) => {
            const source = images[photo.id] ?? sources[photo.id];
            return <figure key={photo.id} className="notes-photo notes-editor-photo">
              {source ? <img alt={isBody ? photoAngles[photo.angle] : `照片 ${index + 1}`} src={photoUrl(source)} />
                : <span className="notes-photo-placeholder">正在读取照片…</span>}
              <div className="notes-photo-controls">
                {isBody && <AssistantSelect aria-label={`照片 ${index + 1} 的拍摄角度`} value={photo.angle}
                  onValueChange={value => {
                    const angle = value as PhotoAngle;
                    setDraft(current => ({ ...current, photos: current.photos.map(value => value.id === photo.id ? { ...value, angle } : value) }));
                  }}>
                  {angles.map(angle => <option key={angle} value={angle}
                    disabled={draft.photos.some(value => value.id !== photo.id && value.angle === angle)}>{photoAngles[angle]}</option>)}
                </AssistantSelect>}
                <div className="notes-photo-actions">
                  {isBody && source && <button type="button" className="secondary-button" disabled={busy}
                    onClick={() => void crop(photo.id, source)}>裁掉顶部 ¼</button>}
                  {sources[photo.id] && <button type="button" className="secondary-button" disabled={busy}
                    onClick={() => setExporting(photo.id)}>导出</button>}
                  <button type="button" className="nav-icon-button notes-delete" aria-label={`移除照片 ${index + 1}`} disabled={busy}
                    onClick={() => setDraft(current => ({ ...current, photos: current.photos.filter(value => value.id !== photo.id) }))}><TrashIcon /></button>
                </div>
              </div>
            </figure>;
          })}
        </div>}
        {isBody && draft.photos.length > 0 && <p className="notes-help">裁剪后可预览，确认脸和其他私人信息已移除。</p>}
      </section>
      {exported && <p className="computer-feedback" role="status">照片已导出到相册。</p>}
      {error && <p className="computer-feedback" data-tone="error" role="alert">{error}</p>}
    </div>
  </AssistantSettingsSheet>
    {cameraOpen && <NotesCamera onCapture={blob => void addPhoto(blob)} onClose={() => setCameraOpen(false)} />}
    {exporting && <ConfirmationDialog title="导出到系统相册？" icon={<CameraIcon />} confirmLabel="导出"
      onClose={() => setExporting(undefined)} onConfirm={async () => {
        await privateJournal.exportPhoto({ noteId: note.id, photoId: exporting });
        setExported(true);
      }}>
      <p>相册中的副本会按你手机的设置备份和共享。</p>
    </ConfirmationDialog>}
  </>;
}
