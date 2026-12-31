import { CopyNote, JournalRecovery, JournalVersions, useJournalDraft, useJournalShelf } from './JournalTools';
import type { NoteText } from '../lib/privateNotes';
import { NoteStationery } from './NoteStationery';
import { noteCoverImage } from '../lib/noteStationery';
import { useInitialSectionWait } from './usePersonalRead';
import { PersonalArt } from './PersonalArt';
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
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
import { MoreIcon } from './Icons';
import { Markdown } from './Markdown';
import { appendDictation, noteMatches, noteTags } from '../lib/noteActions';
import { NoteActions, type NoteHandoff } from './NoteActions';
import './private-notes.css';

const angles = Object.keys(photoAngles) as PhotoAngle[];
const byDate = (a: Note, b: Note) => b.date.localeCompare(a.date) || b.editedAt - a.editedAt;
const failureMessage = (failure: unknown, fallback: string) => failure instanceof Error ? failure.message : fallback;

export function NotesScreen({ body, onBack, backLabel, reviewConfig, onUseForTraining, initialNote, ...handoff }: NoteHandoff & {
  initialNote?: string;
  body: boolean; onBack: () => void; backLabel: string; reviewConfig?: RemoteConfig;
  onUseForTraining?: (evidence: TrainingPhotoEvidence, noteIds: string[]) => Promise<void>;
}) {
  const [notes, setNotes] = useState<Note[]>();
  const [search, setSearch] = useState('');
  const [folder, setFolder] = useState('');
  const [tag, setTag] = useState('');
  const [action, setAction] = useState<Note>();
  const opened = useRef<string | undefined>(undefined);
  const [recovery, setRecovery] = useState<NoteText>();
  const [editing, setEditing] = useState<Note>();
  const [deleting, setDeleting] = useState<Note>();
  const [compare, setCompare] = useState(false);
  const [error, setError] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const supported = supportsPrivateNotes();
  const shelf = useJournalShelf(!body && supported, loadAttempt);
  const [measurementsReady, setMeasurementsReady] = useState(false);
  const finishMeasurements = useCallback(() => setMeasurementsReady(true), []);
  const waitingForHeader = useInitialSectionWait(body ? !measurementsReady : shelf.loading);
  function reload() { setLoadAttempt(value => value + 1); }
  function recover(text: NoteText) {
    const old = notes?.find(row => row.kind === 'note' && row.id === text.id);
    setRecovery(text);
    setEditing(old ?? { id: text.id, kind: 'note', title: '', text: '', pinned: false, photos: [],
      date: trainingDateKey(new Date(text.editedAt)), editedAt: text.editedAt });
  }

  useEffect(() => {
    if (!supported) return;
    let live = true;
    void privateJournal.list().then(({ notes }) => {
      if (live) setNotes(notes);
    }, () => { if (live) setError('暂时无法读取本机备忘录。'); });
    return () => { live = false; };
  }, [supported, loadAttempt]);

  useEffect(() => {
    if (!notes || body || shelf.loading || !initialNote || opened.current === initialNote) return;
    opened.current = initialNote;
    const target = notes.find(item => item.kind === 'note' && item.id === initialNote);
    if (target) { setRecovery(shelf.drafts.find(d => d.id === target.id)); setEditing(target); }
    else setError('原备忘录已删除或不在这台手机上。');
  }, [notes, body, initialNote, shelf.loading, shelf.drafts]);
  const entries = (notes ?? []).filter(n => n.kind === 'note');
  const folders = [...new Set(entries.flatMap(n => n.folder ? [n.folder] : []))];
  const tags = [...new Set(entries.flatMap(n => Array.isArray(n.tags) ? n.tags : []))];
  const activeFolder = folders.includes(folder) ? folder : '';
  const activeTag = tags.includes(tag) ? tag : '';
  const records = (notes ?? []).filter(note => note.kind === 'body').sort(byDate);
  const query = search.trim().toLocaleLowerCase();
  const filtering = !body && Boolean(query || activeFolder || activeTag);
  const normalNotes = entries.filter(note => noteMatches(note, query, activeFolder, activeTag))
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
      {body && <BodyMeasurements onReady={finishMeasurements} />}
      {!supported ? <p className="computer-feedback" role="status">请在 Android App 中{body ? '添加或对比身材照片' : '打开本机备忘录和密码箱'}。</p> : <>
        {error && <div className="computer-feedback" data-tone="error" role="alert">{error}
          {!notes && <button type="button" className="secondary-button" onClick={() => { setError(''); setLoadAttempt(attempt => attempt + 1); }}>重新读取</button>}
        </div>}
        {!body ? <>
          <button type="button" className="dock-list-row notes-vault" onClick={openVault}>
            <span className="dock-row-icon"><ShieldIcon /></span>
            <span className="dock-row-copy"><strong>密码箱</strong><small>独立加密 · 验证后查看</small></span><ChevronRightIcon />
          </button>
          <SearchField label="搜索备忘录" placeholder="搜索内容、文件夹或标签" value={search} onChange={setSearch} />
          {(folders.length > 0 || tags.length > 0) && <div className="notes-category">
            <select aria-label="文件夹筛选" value={activeFolder} onChange={e => setFolder(e.target.value)}>
              <option value="">全部文件夹</option>{folders.map(f => <option value={f} key={f}>{f}</option>)}
            </select>
            <select aria-label="标签筛选" value={activeTag} onChange={e => setTag(e.target.value)}>
              <option value="">全部标签</option>{tags.map(t => <option value={t} key={t}>#{t}</option>)}
            </select>
          </div>}
        </> : !waitingForHeader && <div className="notes-body-heading">
          <h2>照片记录</h2>
          <div className="notes-photo-heading-actions">
          {canCompare && <button type="button" className="dock-link" onClick={() => setCompare(true)}>对比照片</button>}
            <button type="button" className="secondary-button notes-add" disabled={!notes} onClick={add}>
              <PlusIcon aria-hidden="true" />添加照片
            </button>
          </div>
        </div>}
        {!body && notes && <JournalRecovery shelf={shelf} refresh={reload} recover={recover} />}
        {notes && !waitingForHeader ? visible.length ? <div className="dock-list notes-list" data-journal={!body || undefined}>
          {visible.map(note => <div className="notes-record" key={note.id} data-paper={!body ? note.paper ?? 'theme' : undefined}>
            <button type="button" className="dock-list-row" disabled={shelf.loading} onClick={() => {
              setRecovery(!body ? shelf.drafts.find(d => d.id === note.id) : undefined);
              setEditing(note);
            }}>
              {!body && noteCoverImage(note.cover) && <span className="note-cover-thumb" aria-hidden="true"
                style={{ backgroundImage: noteCoverImage(note.cover) }} />}
              <span className="dock-row-icon">{note.kind === 'body' ? <CameraIcon /> : <ClipboardIcon />}</span>
              <span className="dock-row-copy">
                <span className="notes-record-title">
                  <strong>{note.title || (note.kind === 'body' ? note.date : '无标题备忘')}</strong>
                  {!body && shelf.drafts.some(d => d.id === note.id) && <span className="notes-pin">有草稿</span>}
                  {note.pinned && note.kind === 'note' && <span className="notes-pin">置顶</span>}
                </span>
                {!body && (note.folder || note.tags?.length) ? <small>{[note.folder, ...(note.tags ?? []).map(t => '#' + t)].filter(Boolean).join(' · ')}</small> : null}
                <small>{note.kind === 'body'
                  ? [note.title && note.date, note.photos.map(photo => photoAngles[photo.angle]).join(' · ')].filter(Boolean).join(' · ')
                  : note.text.trim().replace(/\s+/g, ' ') || (note.photos.length ? note.photos.length + ' 张照片' : note.date)}</small>
              </span>
            </button>
            {!body && <CopyNote note={note} compact />}
            {!body && <button type="button" className="nav-icon-button" aria-label={'使用备忘 ' + (note.title || note.date)}
              onClick={() => setAction(note)}><MoreIcon /></button>}
            <button type="button" className="nav-icon-button notes-delete" aria-label={`删除 ${note.title || note.date}`}
              onClick={() => setDeleting(note)}><TrashIcon /></button>
          </div>)}
        </div> : <section className="notes-empty">
          <PersonalArt kind={body ? 'camera' : 'journal'} />
          <span className="dock-row-icon">{body ? <CameraIcon /> : <ClipboardIcon />}</span>
          <h2>{filtering ? '没有匹配的备忘' : body ? '记录第一次对比照' : '还没有备忘录'}</h2>
          {filtering ? <button type="button" className="secondary-button"
            onClick={() => { setSearch(''); setFolder(''); setTag(''); }}>清除搜索和筛选</button>
            : <p>{body ? '可以分别记录正面、侧面或背面。' : '点「新建」写备忘或拍照。'}</p>}
        </section> : !error && (!body || !waitingForHeader) && <p className="utility-muted" role="status">正在读取{body ? '身材记录' : '本机备忘录'}…</p>}
      </>}
    </div>
    {action && <NoteActions note={action} {...handoff} onClose={() => setAction(undefined)} />}
    {editing && <NoteEditor key={editing.id} note={editing} recovery={recovery} onSave={save} onDraftError={() => setError('未能清理这份草稿，请在草稿区核对。')} onClose={() => { setEditing(undefined); setRecovery(undefined); reload(); }} />}
    {compare && <NotesComparison notes={comparable} config={reviewConfig} onClose={() => setCompare(false)} onUseForTraining={onUseForTraining} />}
    {deleting && <ConfirmationDialog title={body ? '删除这条身材记录？' : '将备忘移入回收站？'} icon={<TrashIcon />} confirmLabel={body ? '删除' : '移入回收站'}
      onConfirm={async () => {
        if (body) await privateJournal.remove({ id: deleting.id });
        else { await privateJournal.journalShelf({ operation: 'trash', id: deleting.id }); reload(); }
        setNotes(current => current?.filter(note => note.id !== deleting.id));
      }} onClose={() => setDeleting(undefined)}>
      <p>{body ? '将删除这条记录和其中的照片。' : '备忘和照片保留在本机回收站，可随时恢复。'}</p>
    </ConfirmationDialog>}
  </main>;
}

function NoteEditor({ note, recovery, onSave, onClose, onDraftError }: {
  onDraftError: () => void;
  recovery?: NoteText;
  note: Note; onSave: (note: Note, images: { id: string; data: string }[]) => Promise<void>; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(() => recovery ? { ...note, title: recovery.title, text: recovery.text } : note);
  const safety = useJournalDraft(note, draft, !!recovery);
  const [tagText, setTagText] = useState((note.tags ?? []).join(' '));
  const [previewText, setPreviewText] = useState(false);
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
    const tags = noteTags(tagText);
    if (!isBody && (tags.length > 12 || tags.some(t => t.length > 24))) { setError('最多 12 个标签，每个不超过 24 字。'); return; }
    if (!draft.title.trim() && !draft.text.trim() && !draft.photos.length) { setError('先写点内容或选择一张照片。'); return; }
    if (isBody && !draft.photos.length) { setError('身材记录至少需要一张照片。'); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) { setError('请选一个有效日期。'); return; }
    setBusy(true);
    setError('');
    try {
      await safety.pause();
      await onSave({ ...draft, ...(!isBody ? { tags, folder: draft.folder?.trim() } : {}), title: draft.title.trim(), editedAt: Date.now() },
        draft.photos.flatMap(({ id }) => images[id] ? [{ id, data: images[id] }] : []));
      dialog.current?.close();
    } catch (failure) { safety.resume(); setError(failureMessage(failure, '备忘未保存，请重试。')); }
    finally { setBusy(false); }
  }

  return <><AssistantSettingsSheet dialogRef={dialog} titleId="notes-editor-title" title={existing ? '编辑记录' : isBody ? '新建身材记录' : '新建备忘'}
    dirty={draft.title !== note.title || draft.text !== note.text || draft.date !== note.date || draft.pinned !== note.pinned
      || draft.cover !== note.cover || draft.paper !== note.paper
      || (draft.folder ?? '') !== (note.folder ?? '') || tagText !== (note.tags ?? []).join(' ')
      || JSON.stringify(draft.photos) !== JSON.stringify(note.photos)}
    closeLabel="关闭编辑" onClosed={() => {
      void safety.discard().catch(onDraftError).finally(onClose);
    }} locked={busy} className={cameraOpen ? 'notes-sheet notes-editor notes-camera-underlay' : 'notes-sheet notes-editor'}
    footer={<div className="notes-sheet-footer">
      {!isBody && safety.hint && <small role="status">{safety.hint}</small>}
      <div className="journal-editor-actions">
        {!isBody && <CopyNote note={draft} />}
        <button type="button" className="primary-button" disabled={busy}
          onClick={() => void save()}>{busy ? '正在处理…' : '保存到手机'}</button>
      </div>
    </div>}>
    <div className="notes-form" inert={busy} data-paper={isBody ? undefined : draft.paper ?? 'theme'}>
      {recovery && <small>已恢复文字草稿。保存后才会更新备忘录，照片需手动保存。</small>}
      {!isBody && existing && <JournalVersions note={note} apply={text => setDraft(current => ({
        ...current, title: text.title, text: text.text,
      }))} />}
      <label>标题<input disabled={busy} value={draft.title} onChange={event => setDraft({ ...draft, title: event.target.value })}
        maxLength={120} placeholder={isBody ? '可选，例如「11 月对比」' : '给备忘录起个名字'} enterKeyHint="next" /></label>
      {isBody && <label>拍摄日期<input type="date" disabled={busy} value={draft.date} max={trainingDateKey(new Date())}
        onChange={event => setDraft({ ...draft, date: event.target.value })} /></label>}
      {!isBody && <>
        <NoteStationery disabled={busy} paper={draft.paper} cover={draft.cover}
          onChange={patch => setDraft(current => ({ ...current, ...patch }))} />
        <div className="notes-category">
          <label>文件夹<input disabled={busy} value={draft.folder ?? ''} maxLength={36} placeholder="未分类" onChange={e => setDraft({ ...draft, folder: e.target.value })} /></label>
          <label>标签<input disabled={busy} value={tagText} maxLength={300} placeholder="空格分隔" onChange={e => setTagText(e.target.value)} /></label>
        </div>
        <div className="notes-action-grid" role="group" aria-label="正文工具">
          <button type="button" disabled={busy} onClick={() => setPreviewText(!previewText)}
            aria-label={previewText ? '继续编辑' : '预览正文 · Markdown'}>
            {previewText ? '继续编辑' : '预览正文'}</button>
          <button type="button" disabled={busy} onClick={async () => {
            setBusy(true); setError('');
            try {
              const result = await privateJournal.dictate();
              if (result.text) {
                const text = appendDictation(draft.text, result.text);
                if (text === undefined) setError('追加后超过 8000 字，请缩短原文再试。');
                else { setDraft(current => ({ ...current, text })); setPreviewText(false); }
              }
            } catch { setError('系统听写不可用，请使用键盘语音输入。'); }
            finally { setBusy(false); }
          }}>系统听写</button>
        </div>
        <small>听写使用手机的语音服务，可能需要联网。</small>
      </>}
      {previewText ? <div className="note-markdown"><Markdown content={draft.text || '还没有正文'} /></div> :
      <label>{isBody ? '备注' : '正文'}<textarea rows={4} value={draft.text} maxLength={8000}
        onChange={event => setDraft({ ...draft, text: event.target.value })} placeholder="写点什么…" disabled={busy} /></label>}
      {!isBody && <label className="notes-check"><input type="checkbox" disabled={busy} checked={draft.pinned}
        onChange={event => setDraft({ ...draft, pinned: event.target.checked })} />置顶这条备忘</label>}
      <section className="notes-attachments" aria-label="照片附件">
        <div className="notes-section-heading"><strong>照片</strong><small>{draft.photos.length} / 3</small></div>
        <div className="notes-action-grid" role="group" aria-label="添加照片">
          <button type="button" disabled={busy || draft.photos.length >= 3} onClick={() => setCameraOpen(true)}>
            <CameraIcon aria-hidden="true" />拍照</button>
          <button type="button" disabled={busy || draft.photos.length >= 3} onClick={() => picker.current?.click()}>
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
                {isBody && <AssistantSelect disabled={busy} aria-label={`照片 ${index + 1} 的拍摄角度`} value={photo.angle}
                  onValueChange={value => {
                    const angle = value as PhotoAngle;
                    setDraft(current => ({ ...current, photos: current.photos.map(value => value.id === photo.id ? { ...value, angle } : value) }));
                  }}>
                  {angles.map(angle => <option key={angle} value={angle}
                    disabled={draft.photos.some(value => value.id !== photo.id && value.angle === angle)}>{photoAngles[angle]}</option>)}
                </AssistantSelect>}
                <div className="notes-photo-actions">
                  {isBody && source && <button type="button" className="dock-link" disabled={busy}
                    onClick={() => void crop(photo.id, source)}>裁掉顶部 ¼</button>}
                  {sources[photo.id] && <button type="button" className="dock-link" disabled={busy}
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
