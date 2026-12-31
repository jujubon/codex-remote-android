import { useContext } from 'react';
import { TransferContext } from '../hooks/useTransferDesk';
import { useFileBatch } from '../hooks/useFileBatch';
import { ConfirmationDialog } from './ConfirmationDialog';
import { PreviewImage } from './PreviewImage';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { afterDialogClose } from '../lib/dialogMotion';
import type { RemoteConfig } from '../lib/configStore';
import { deviceRequest, loadInboxImage, type InboxFile } from '../lib/deviceTools';
import { ArchiveIcon, ChevronDownIcon, CloseIcon, EyeIcon, MoreIcon, TrashIcon } from './Icons';
import { SwipeActions } from './SwipeActions';
import { ComputerCardHeading } from './ComputerCardHeading';
import { DisclosurePanel } from './DisclosurePanel';
import { BatchProgress } from './FileBatch';
import { SearchField } from './SearchField';
import { downloadInboxFile } from '../lib/inboxDownload';
import { inboxClearBody, type InboxListing } from '../lib/inboxListing';
import { directoryKey, findInbox, imageFile, inboxDirectory, readFolders, saveFolders, startTransfers } from '../lib/fileCenter';
import { closeDialogForHandoff } from '../lib/dialogMotion';
import './file-center.css';

const INBOX_PAGE_SIZE = 6;

function useInboxImage(config: RemoteConfig, id: string, thumbnail: boolean, enabled: boolean, attempt = 0) {
  const [result, setResult] = useState<{ url?: string; error?: string }>({});
  useEffect(() => {
    if (!enabled) return;
    let url: string | undefined;
    const controller = new AbortController();
    setResult({});
    void loadInboxImage(config, id, thumbnail, controller.signal).then(blob => {
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setResult({ url });
    }).catch(error => {
      if (!controller.signal.aborted) {
        setResult({ error: error instanceof Error && error.name === 'Error' ? error.message : '加载图片超时，请重试。' });
      }
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [config, id, thumbnail, enabled, attempt]);
  return result;
}

function InboxImageRow({ config, file, label, onPreview }: {
  config: RemoteConfig; file: InboxFile; label: string; onPreview: (url?: string) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  const [decodeFailed, setDecodeFailed] = useState(false);
  useEffect(() => {
    if (file.size > 1024 * 1024 || !ref.current) return;
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      setVisible(true);
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [file.size]);
  const thumb = useInboxImage(config, file.id, file.size <= 384 * 1024, visible).url;
  return <button ref={ref} type="button" className="inbox-image-entry" aria-label={`预览图片 · ${label}`} onClick={() => onPreview(decodeFailed ? undefined : thumb)}>
    <span className="inbox-thumb" aria-hidden="true">{thumb && !decodeFailed
      ? <img src={thumb} alt="" onError={() => setDecodeFailed(true)} />
      : <EyeIcon />}</span>
    <span className="inbox-file-copy"><strong title={file.fileName}>{file.fileName}</strong><small>{label}</small></span>
  </button>;
}

function ImagePreview({ config, file, initialUrl, onClose, onUse }: {
  config: RemoteConfig; file: InboxFile; initialUrl?: string; onClose: () => void; onUse?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [decodeFailed, setDecodeFailed] = useState(false);
  const remote = useInboxImage(config, file.id, false, !initialUrl || attempt > 0, attempt);
  const url = attempt === 0 ? initialUrl || remote.url : remote.url;
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="inbox-preview" onClose={event => afterDialogClose(event, onClose)} aria-label="图片预览">
    <div className="inbox-preview-controls">
      <strong>图片预览</strong>
      <button type="button" className="nav-icon-button" onClick={() => dialog.current?.close()} aria-label="关闭预览"><CloseIcon /></button>
    </div>
    <div className="inbox-preview-content">
      {remote.error || decodeFailed ? <div role="status">
        <p>{remote.error || '无法显示这张图片。'}</p>
        <button type="button" className="secondary-button" onClick={() => { setDecodeFailed(false); setAttempt(attempt + 1); }}>重试</button>
      </div> : url ? <PreviewImage src={url} alt="收件箱图片" onError={() => setDecodeFailed(true)} /> : <p role="status">正在读取原图…</p>}
    </div>
    <div className="inbox-preview-controls">
      <details><summary>文件信息</summary><small>{file.fileName}</small><small>{file.path}</small></details>
      {onUse && <button type="button" className="primary-button" onClick={() => {
        closeDialogForHandoff(dialog.current); onUse();
      }}>用于对话</button>}
    </div>
  </dialog>;
}

function fileLabel(file: InboxFile): string {
  const time = new Date(file.receivedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const size = file.size < 1024 * 1024 ? `${Math.max(1, Math.round(file.size / 1024))} KB` : `${(file.size / (1024 * 1024)).toFixed(1)} MB`;
  return `${time} · ${size} · ${file.source === 'share' ? '手机分享' : '对话附件'}`;
}

export function InboxPanel({ config, onUse, deleteAfterTurn, onChangeAttachmentCleanup, scope, route = config.serverUrl, revision, connected, ticketSupported }: {
  config: RemoteConfig; onUse?: (files: InboxFile[]) => void; deleteAfterTurn?: boolean;
  scope: string; route?: string; revision: number; connected: boolean; ticketSupported: boolean;
  onChangeAttachmentCleanup: (enabled: boolean) => Promise<void>;
}) {
  const bodyId = useId();
  const [open, setOpen] = useState(false);
  const [visited, setVisited] = useState(false);
  const [listing, setListing] = useState<InboxListing & { generation: number }>();
  const files = listing?.files;
  const clearBody = inboxClearBody(listing);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [visibleCount, setVisibleCount] = useState(INBOX_PAGE_SIZE);
  const [swiped, setSwiped] = useState<string | null>(null);
  const [pendingSetting, setPendingSetting] = useState(false);
  const [settingError, setSettingError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<InboxFile | 'clear'>();
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  const [clearReceipt, setClearReceipt] = useState('');
  const [preview, setPreview] = useState<{ file: InboxFile; url?: string }>();
  const [query, setQuery] = useState('');
  const [source, setSource] = useState('');
  const [folder, setFolder] = useState('');
  const [favorites, setFavorites] = useState(() => readFolders(scope));
  const [selecting, setSelecting] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const desk = useContext(TransferContext);
  const downloads = useFileBatch<InboxFile>(file => downloadInboxFile(config, file), undefined, connected ? route : '');
  const transferring = desk?.batch.busy ?? downloads.busy;
  const result = findInbox(files ?? [], query, source, folder, favorites);
  const selected = chosen.flatMap(id => result.find(file => file.id === id) ?? []);
  const folders = new Map<string, string>();
  for (const file of files ?? []) {
    const path = inboxDirectory(file);
    if (path) folders.set(directoryKey(path), path);
  }
  const pinned = favorites.includes(folder);
  const filtered = Boolean(query.trim() || folder || source);
  const refreshId = useRef(0);
  const current = connected && !loading && listing?.generation === refreshId.current;
  const firstRead = loading && !listing;
  const canDelete = current && !desk?.batch.rows.some(r => r.file.direction === 'download' && r.state !== 'saved') && !downloads.rows.some(row => row.state !== 'saved');
  const clearSelection = () => { setVisibleCount(INBOX_PAGE_SIZE); setChosen([]); setSwiped(null); };
  const resetFilters = () => { setQuery(''); setSource(''); setFolder(''); clearSelection(); };
  function toggleFavorite() {
    const next = pinned ? favorites.filter(item => item !== folder) : [...favorites, folder];
    try { saveFolders(scope, next); setFavorites(next); setError(''); }
    catch { setError('手机存储暂不可用，未能更新收藏。'); }
  }
  useLayoutEffect(() => {
    // A new route, reconnect, or incoming transfer invalidates both dialogs
    // and replies. Keep the batch and reconcile checked IDs with the new list.
    if (open && connected) void refresh();
    else invalidateListing();
    return () => { refreshId.current++; };
  }, [revision, route, connected, open]);

  async function disableAttachmentCleanup() {
    setPendingSetting(true);
    setSettingError('');
    try { await onChangeAttachmentCleanup(false); }
    catch { setSettingError('附件设置未保存，请重试。'); }
    finally { setPendingSetting(false); }
  }

  function changeAttachmentCleanup(enabled: boolean) {
    setSettingError('');
    if (enabled) setConfirmCleanup(true);
    else void disableAttachmentCleanup();
  }

  function invalidateListing() {
    refreshId.current++;
    setDeleteTarget(undefined);
    setConfirmCleanup(false);
    setPreview(undefined);
    setLoading(false);
    setError('');
    setClearReceipt('');
    setSwiped(null);
  }

  async function refresh(receipt = '') {
    invalidateListing();
    if (!connected) return;
    const id = refreshId.current;
    setLoading(true);
    setClearReceipt(receipt);
    try {
      const result = await deviceRequest<InboxListing>(config, 'inbox');
      if (refreshId.current !== id) return;
      setListing({ ...result, generation: id });
      setChosen(current => current.filter(id => result.files.some(file => file.id === id)));
    } catch (error) {
      if (refreshId.current === id) setError(error instanceof Error ? error.message : '读取收件箱失败。');
    } finally {
      if (refreshId.current === id) setLoading(false);
    }
  }

  async function deleteFile(file: InboxFile | 'clear') {
    if (!canDelete || !listing || listing.generation !== refreshId.current) return;
    const id = listing.generation;
    let receipt: string;
    try {
      if (file === 'clear') {
        if (!clearBody) return;
        const result = await deviceRequest<{ deleted: number; inUse: number; failed: number }>(config, 'inbox/clear', clearBody);
        receipt = [
          `已删除 ${result.deleted} 项`,
          result.inUse > 0 ? `${result.inUse} 项正在使用，已保留` : '',
          result.failed > 0 ? `${result.failed} 项未删除，可刷新后重试` : '',
        ].filter(Boolean).join('，') + '。';
      } else {
        const result = await deviceRequest<{ id: string; deleted: boolean }>(config, 'inbox/delete', { id: file.id });
        if (result.id !== file.id || !result.deleted) throw new Error('电脑未确认删除，请核对最新收件。');
        receipt = '已删除 1 项。';
      }
    } catch (failure) {
      receipt = failure instanceof Error ? failure.message : '删除结果未确认，请核对最新收件。';
    }
    if (refreshId.current !== id) return;
    if (file === 'clear') setVisibleCount(INBOX_PAGE_SIZE);
    await refresh(receipt);
  }

  return <section className="computer-utility computer-inbox">
    <ComputerCardHeading title="手机收件箱" icon={<ArchiveIcon />}>
      <button className="inbox-disclosure secondary-button" type="button" aria-controls={bodyId} aria-expanded={open} onClick={() => {
        setOpen(!open);
        if (!open) { setVisited(true); setVisibleCount(INBOX_PAGE_SIZE); }
      }}>{open ? '收起' : '展开'}<ChevronDownIcon aria-hidden="true" /></button>
    </ComputerCardHeading>
    <DisclosurePanel id={bodyId} open={open}>
      {visited && <div className="inbox-body">
      <label className="computer-setting-row computer-switch">
        <span><strong>任务结束后自动清理附件</strong><small>仅影响之后上传到对话的文件。</small></span>
        <input type="checkbox" role="switch" aria-label="任务结束后自动清理附件" checked={deleteAfterTurn === true}
          disabled={pendingSetting || deleteAfterTurn === undefined} onChange={event => void changeAttachmentCleanup(event.target.checked)} />
      </label>
      {settingError && <p className="inbox-feedback" role="alert">{settingError}</p>}
      {(firstRead || !!files?.length) && <div className="file-find" inert={firstRead}>
        <SearchField label="查找收件箱文件" placeholder="搜索文件名、扩展名或目录" value={query}
          onChange={term => { setQuery(term); clearSelection(); }} />
        <div className="file-filters">
          <select aria-label="筛选文件来源" value={source} onChange={event => { setSource(event.target.value); clearSelection(); }}>
            <option value="">全部类型</option>
            <option value="image">图片</option>
            <option value="share">手机分享</option>
            <option value="chat">对话附件</option>
          </select>
          <select aria-label="筛选收件目录" value={folder} onChange={event => { setFolder(event.target.value); clearSelection(); }}>
            <option value="">全部目录</option>
            <option value="favorites">已收藏目录</option>
            {folder && folder !== 'favorites' && !folders.has(folder) && <option value={folder}>目录暂无收件</option>}
            {[...folders].sort(([a], [b]) => Number(favorites.includes(b)) - Number(favorites.includes(a))).map(([id, path]) =>
              <option key={id} value={id}>{favorites.includes(id) ? '★ ' : ''}{path}</option>)}
          </select>
          {folder && folder !== 'favorites' && <button className="nav-icon-button" type="button" aria-pressed={pinned}
            aria-label={pinned ? '取消目录收藏' : '收藏当前目录'} onClick={toggleFavorite}>{pinned ? '★' : '☆'}</button>}
        </div>
        {folder && (folder === 'favorites' || !folders.has(folder)) && <small>选择收件目录后点星标即可收藏，只显示最近的收件。</small>}
      </div>}
      <div className="computer-utility-header">
        <span className="utility-muted">{loading ? '正在读取…' : !current ? files ? '上次记录' : connected ? '暂无记录' : '等待连接'
          : files ? filtered ? `匹配 ${result.length}/${files.length} 项` : `最近 ${files.length} 项` : ''}</span>
        <div className="inbox-list-actions">
          {(firstRead || !!files?.length) && (ticketSupported || onUse || selecting) && <button className="secondary-button" type="button"
            disabled={loading || transferring} onClick={() => { setSelecting(!selecting); setSwiped(null); setChosen([]); }}>{selecting ? '取消' : '多选'}</button>}
          <button className="secondary-button" type="button" disabled={!connected || loading} onClick={() => void refresh()}>刷新</button>
        </div>
      </div>
      {selecting && <div className="file-select-actions">
        <button className="secondary-button" type="button" disabled={!result.length || transferring}
          onClick={() => setChosen(selected.length === result.length ? [] : result.map(file => file.id))}>
          {selected.length === result.length && result.length ? '清除选择' : `全选 ${result.length} 项`}</button>
        {ticketSupported && <button type="button" className="secondary-button"
          disabled={!selected.length || transferring || !current || (!desk && !!downloads.rows.length)}
          onClick={() => {
            if (!desk) { void downloads.start(startTransfers(selected)); return; }
            desk.enqueue(selected.map(value => ({ direction: 'download', value })), true);
            setChosen([]);
            setSelecting(false);
            requestAnimationFrame(() => document.getElementById('transfer-queue')?.scrollIntoView({ block: 'start' }));
          }}>下载 {selected.length} 项</button>}
        {onUse && <button type="button" className="primary-button" disabled={!selected.length || transferring || !current}
          onClick={() => onUse(selected)}>用于对话 · {selected.length}</button>}
        {!ticketSupported && connected && <small>电脑端更新到 1.38.0 后可批量下载。</small>}
      </div>}
      <BatchProgress batch={downloads} name={file => file.fileName} disabled={!connected || !ticketSupported} />
      {clearReceipt && <p className="computer-feedback" role="status">{clearReceipt}</p>}
      {!canDelete && current && !selecting && <small className="utility-muted">请在下载完成或取消批次后再删除文件。</small>}
      {error && <p className="inbox-feedback" role="status">{error}</p>}
      {current && !error && files?.length === 0 && <p>暂无收件。</p>}
      {!!files?.length && !loading && !result.length && <button type="button" className="secondary-button" onClick={resetFilters}>没有匹配项 · 清除筛选</button>}
      {result.length > 0 && <ul className="computer-inbox-list">{result.slice(0, visibleCount).map(file => {
        const image = imageFile(file);
        const label = fileLabel(file);
        if (selecting) return <li key={file.id}><label className="file-select-row">
          <input type="checkbox" aria-label={'选择 ' + file.fileName} checked={chosen.includes(file.id)} disabled={transferring}
            onChange={event => setChosen(event.target.checked ? [...chosen, file.id] : chosen.filter(id => id !== file.id))} />
          <span className="inbox-file-copy"><strong>{file.fileName}</strong><small>{label}</small></span>
        </label></li>;
        return <li key={file.id}>
          <SwipeActions id={file.id} open={canDelete && swiped === file.id} onChange={id => { if (canDelete) setSwiped(id); }} actions={canDelete ? [
            { label: '删除', tone: 'delete', icon: <TrashIcon />, onSelect: () => setDeleteTarget(file) },
          ] : []}>
            <div className="inbox-row">
              {image && current ? <InboxImageRow config={config} file={file} label={label} onPreview={url => setPreview({ file, url })} />
                : <div className="inbox-file-copy"><strong title={file.fileName}>{file.fileName}</strong><small>{label}</small></div>}
              <div className="inbox-row-actions">
                {onUse && <button className="secondary-button" type="button" disabled={!current} onClick={() => onUse([file])}>用于对话</button>}
                <button className="nav-icon-button" type="button" data-swipe-toggle aria-label={`${file.fileName}的操作`}
                  disabled={!canDelete} aria-expanded={swiped === file.id} onClick={() => setSwiped(swiped === file.id ? null : file.id)}><MoreIcon /></button>
              </div>
            </div>
          </SwipeActions>
        </li>;
      })}</ul>}
      {visibleCount < result.length && <button className="secondary-button inbox-show-more" type="button"
        onClick={() => setVisibleCount(count => count + INBOX_PAGE_SIZE)}>显示更多 · 还剩 {result.length - visibleCount} 项</button>}
      {!!files?.length && !filtered && !selecting && current && (clearBody
        ? <button className="secondary-button inbox-clear-button" type="button"
            disabled={!canDelete} onClick={() => setDeleteTarget('clear')}>清空收件箱</button>
        : <small className="utility-muted">当前电脑端仅支持逐项删除。升级电脑端后可安全清空收件箱。</small>)}
      </div>}
    </DisclosurePanel>
    {deleteTarget && canDelete && <ConfirmationDialog title={deleteTarget === 'clear' ? '清空手机收件箱？' : '删除电脑上的文件？'}
      icon={<TrashIcon />} tone="danger" confirmLabel={deleteTarget === 'clear' ? '清空收件箱' : '删除文件'} pendingLabel="正在删除…"
      onConfirm={() => deleteFile(deleteTarget)} onClose={() => setDeleteTarget(value => value === deleteTarget ? undefined : value)}>
      {deleteTarget === 'clear' ? <>
        <p>将删除电脑上已收录的手机分享和对话附件，共 {listing?.total} 项，包含最近列表之外和未展开的文件。清单有变化时需要重新确认。</p>
        <p>正在发送、排队或使用的附件会保留。已删除的附件将无法从聊天记录打开。</p>
      </> : <>
        <p><strong>{deleteTarget.fileName}</strong></p>
        <p>文件将从电脑和收件箱移除。{deleteTarget.source === 'chat' && '聊天记录中的这份附件将无法打开。'}</p>
      </>}
    </ConfirmationDialog>}
    {confirmCleanup && <ConfirmationDialog title="开启附件自动清理？" icon={<TrashIcon />}
      confirmLabel="开启自动清理" pendingLabel="正在保存…" onConfirm={() => onChangeAttachmentCleanup(true)} onClose={() => setConfirmCleanup(false)}>
      <p>之后上传到对话的附件会在任务结束时从电脑删除，聊天记录中的对应附件将无法打开。</p>
      <p>你可以随时关闭自动清理。之前上传的附件会保留。</p>
    </ConfirmationDialog>}
    {preview && <ImagePreview key={preview.file.id} config={config} file={preview.file} initialUrl={preview.url}
      onClose={() => setPreview(undefined)} onUse={onUse && connected ? () => onUse([preview.file]) : undefined} />}
  </section>;
}
