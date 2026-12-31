import { type UploadReporter } from '../lib/activeUploads';
import type { AttachmentProgress } from '../lib/attachmentUpload';
import { AssistantSelect } from './AssistantSelect';
import { DisclosurePanel } from './DisclosurePanel';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ConfirmationDialog } from './ConfirmationDialog';
import { guardSheetClose, requestSheetClose, canDismissSheet } from '../lib/sheetClose';
import type { Assistant, ModelOption, RemoteThread } from '../types/protocol';
import type { AssistantPage } from './AssistantSwitcher';
import type { ProjectList } from '../lib/projectListRequests';
import { chatLocation, directoryMatches, directorySuggestions, selectedProject, type ChatLocation, type Directory } from '../lib/chatLocation';
import { readProjectPreferences } from '../lib/projectPreferences';
import { SearchField } from './SearchField';
import { isAbsoluteHostPath } from '../lib/hostPath';
import { ChevronDownIcon, ClipboardIcon, CloseIcon, TrashIcon, FolderIcon, SearchIcon, UpdateIcon } from './Icons';
import { AttachmentDraftPreview } from './AttachmentDraftPreview';
import { AntigravityModelPicker } from './AntigravityModelPicker';
import type { AntigravityModelCatalog } from '../hooks/useAntigravityModels';
import { PromptSheet } from './PromptSheet';
import { afterDialogClose } from '../lib/dialogMotion';
import { SheetGrip } from './SheetGrip';
import { AttachmentPicker } from './AttachmentPicker';
import './new-thread.css';

interface NewThreadSheetProps {
  messageScope?: string;
  recentThreads?: RemoteThread[];
  initialDirectory?: string;
  initialPrompt?: string;
  initialPhoto?: File;
  desktopOnly: boolean;
  mobileManagedSupported?: boolean;
  antigravityAttachments?: boolean;
  antigravityModels: AntigravityModelCatalog;
  assistant: AssistantPage;
  canCreate: boolean;
  copilot?: { login?: string; projects: string[]; onOpen: (name: string) => void };
  canUseAntigravity: boolean;
  onChangeAssistant: (assistant: AssistantPage) => void;
  codexProjectMenus: boolean;
  projectStatus: string;
  directories: Directory[];
  projectListState: ProjectList['projectListState'];
  onRefresh: () => void;
  models: ModelOption[];
  defaultModel: string;
  onClose: () => void;
  onStart: (cwd: string, model?: string, modelProvider?: string, prompt?: string, destination?: 'projectless' | 'newProject', projectName?: string, assistant?: Assistant, files?: File[], onUpload?: UploadReporter, managed?: boolean) => Promise<boolean> | boolean;
}

export function NewThreadSheet({
  messageScope, recentThreads = [], initialDirectory, initialPrompt, initialPhoto, desktopOnly, mobileManagedSupported, antigravityAttachments, antigravityModels,
  assistant, canUseAntigravity, onChangeAssistant, codexProjectMenus, projectStatus, directories,
  projectListState, onRefresh, canCreate, copilot, models, defaultModel, onClose, onStart,
}: NewThreadSheetProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const locationBox = useRef<HTMLDivElement>(null);
  const [refreshHeight, setRefreshHeight] = useState(0);
  const [prompts, setPrompts] = useState(false);
  const [prompt, setPrompt] = useState(initialPrompt ?? '');
  const usingAntigravity = assistant === 'antigravity';
  const [managed, setManaged] = useState(false);
  const canManage = desktopOnly && mobileManagedSupported === true;
  const lostSupport = assistant === 'codex' && managed && !canManage;
  const projectMenus = assistant === 'codex' && codexProjectMenus;
  const hasProjectModes = projectMenus || usingAntigravity;
  const [location, setLocation] = useState<ChatLocation>(() => chatLocation(hasProjectModes, initialDirectory));
  const [manual, setManual] = useState('');
  const [projectName, setProjectName] = useState('');
  const [category, setCategory] = useState<{ login: string; name: string }>();
  const categoryValid = !category || (category.login === copilot?.login && copilot.projects.includes(category.name));
  const project = selectedProject(directories, location);
  const loading = projectListState === 'loading' || projectListState === 'idle';
  const verified = !projectMenus || projectListState === 'ready';
  const refreshing = projectMenus && projectListState === 'loading';
  useLayoutEffect(() => {
    if (!refreshing) setRefreshHeight(0);
  }, [refreshing]);
  const missing = location.kind === 'project' && (!verified || !project);
  const [searching, setSearching] = useState(false);
  const [search, setSearch] = useState('');
  const [pinned] = useState(() => readProjectPreferences(messageScope ? 'codex:' + messageScope : undefined).pinned);
  const suggestions = useMemo(() => verified && assistant !== 'copilot'
    ? directorySuggestions(directories, recentThreads, assistant, assistant === 'codex' ? pinned : []) : undefined,
  [verified, assistant, directories, recentThreads, pinned]);
  const showSearch = searching && (assistant === 'copilot'
    ? Boolean(copilot?.login && copilot.projects.length) : verified && directories.length > 0);
  const choices: AssistantPage[] = ['codex'];
  if (canUseAntigravity || usingAntigravity) choices.push('antigravity');
  if (copilot || assistant === 'copilot') choices.push('copilot');
  const needsMessage = desktopOnly || usingAntigravity || !!initialPrompt;
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [model, setModel] = useState(usingAntigravity ? '' : defaultModel);
  const [modelProvider, setModelProvider] = useState('');
  const [error, setError] = useState('');
  const [files, setFiles] = useState<File[]>(() => initialPhoto ? [initialPhoto] : []);
  const [preview, setPreview] = useState<File>();
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const activeTransfer = useRef<AbortController | undefined>(undefined);
  const [transfer, setTransfer] = useState<AttachmentProgress>();
  const [confirming, setConfirming] = useState(false);
  const [confirmStart, setConfirmStart] = useState(false);
  const [origin] = useState(assistant);
  const [drafts, setDrafts] = useState<Partial<Record<AssistantPage, {
    location: ChatLocation; manual: string; projectName: string; model: string; modelProvider: string;
    prompt: string; files: File[]; category?: { login: string; name: string }; advanced: boolean; dirty: boolean;
  }>>>({});
  const changed = prompt !== (assistant === origin ? initialPrompt ?? '' : '') || !!(projectName || manual || modelProvider)
    || files.length !== (initialPhoto ? 1 : 0) || files[0] !== initialPhoto;
  const otherDrafts = Object.entries(drafts).filter(([id, draft]) => id !== assistant && draft?.dirty)
    .map(([id]) => id === 'codex' ? 'Codex' : id === 'copilot' ? 'Copilot' : 'Antigravity');
  const dirty = changed || otherDrafts.length > 0;
  useLayoutEffect(() => {
    if (dirty && dialog.current) return guardSheetClose(dialog.current, () => { setConfirming(true); return false; });
  }, [dirty]);
  const useAttachments = usingAntigravity && antigravityAttachments === true;

  useEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);

  function chooseAssistant(next: AssistantPage) {
    if (next === assistant || sending || initialPhoto) return;
    setDrafts(current => ({ ...current, [assistant]: { location, manual, projectName, model, modelProvider,
      prompt, files, category, advanced: showAdvanced, dirty: changed } }));
    const saved = drafts[next];
    setCategory(saved?.category);
    setLocation(saved?.location ?? chatLocation(next === 'antigravity' || codexProjectMenus));
    setManual(saved?.manual ?? '');
    setProjectName(saved?.projectName ?? '');
    setModel(saved?.model ?? (next === 'codex' ? defaultModel : ''));
    setModelProvider(saved?.modelProvider ?? '');
    setPrompt(saved?.prompt ?? '');
    setFiles(saved?.files ?? []);
    setShowAdvanced(saved?.advanced ?? false);
    setSearch('');
    setSearching(false);
    setError('');
    onChangeAssistant(next);
  }

  function chooseLocation(value: string) {
    if (value === 'manual' || value === 'newProject' || value === 'projectless') setLocation({ kind: value });
    else {
      const row = directories.find(item => item.path === value && !item.ambiguous);
      if (!row) return;
      setLocation({ kind: 'project', path: row.path, name: row.name });
    }
    setError('');
    setSearching(false);
    setSearch('');
  }

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (sendingRef.current || !canCreate || showSearch || lostSupport) return;
    if (event && otherDrafts.length) { setConfirmStart(true); return; }
    if (assistant === 'copilot') {
      if (categoryValid) copilot?.onOpen(category?.name ?? '');
      return;
    }
    if (usingAntigravity && !canUseAntigravity) { setError('Antigravity 暂不可用'); return; }
    const mode = location.kind;
    if ((mode === 'newProject' && !projectMenus) || (mode === 'projectless' && !hasProjectModes)
        || (mode === 'manual' && projectMenus) || missing) {
      setError('请重新选择新建位置');
      return;
    }
    const cwd = mode === 'manual' ? manual.trim() : project?.path ?? '';
    if ((mode === 'project' || mode === 'manual') && !isAbsoluteHostPath(cwd)) {
      setError('请输入电脑上的绝对路径');
      return;
    }
    if (initialPhoto && (!useAttachments || !files.length)) { setError('请确认支持图片的助手并附上照片。'); return; }
    const attachments = useAttachments ? files : [];
    if (files.length && !useAttachments) { setError('附件功能暂不可用，请恢复连接或移除附件。'); return; }
    if (needsMessage && !prompt.trim() && !attachments.length) { setError(useAttachments ? '请输入首条消息或添加附件' : '请输入首条消息'); return; }
    if (mode === 'newProject' && !projectName.trim()) { setError('请输入项目名称'); return; }
    sendingRef.current = true;
    setSending(true);
    setError('');
    const controller = activeTransfer.current = new AbortController();
    const progress = Object.assign((p: AttachmentProgress) => setTransfer(p), { signal: controller.signal });
    try {
      if (await onStart(cwd, model || undefined, usingAntigravity ? undefined : modelProvider || undefined,
        prompt.trim(), mode === 'projectless' || mode === 'newProject' ? mode : undefined, mode === 'newProject' ? projectName.trim() : undefined, assistant, attachments, progress, assistant === 'codex' && managed)) dialog.current?.close();
      else setError(controller.signal.aborted ? '已取消上传，消息和附件已保留。'
        : assistant === 'codex' && canManage && !managed ? '未能确认桌面新聊天，草稿已保留。请先核对电脑上的对话，确认未创建后可选择手机托管。'
          : '未能确认新聊天，消息和附件已保留。请先核对，避免重复提交。');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '未能创建新聊天。');
    } finally {
      activeTransfer.current = undefined;
      setTransfer(undefined);
      sendingRef.current = false;
      setSending(false);
    }
  }

  return <>
    <dialog className="session-dialog new-thread-dialog" ref={dialog} aria-labelledby="new-thread-title" onClose={event => afterDialogClose(event, onClose)}
      data-draggable-sheet data-confirming={sending || undefined}
      onCancel={event => { if (event.target === event.currentTarget && (sendingRef.current || !canDismissSheet(event.currentTarget))) event.preventDefault(); }}
      onClick={event => { if (event.target === event.currentTarget && !sendingRef.current) requestSheetClose(event.currentTarget); }}>
      <SheetGrip dialogRef={dialog} locked={sending} />
      <div className="session-sheet">
        <div className="sheet-title-row">
          <h2><span id="new-thread-title">新对话</span>{choices.length === 1 && <small className="new-thread-provider">Codex</small>}</h2>
          <button className="icon-button nav-icon-button" type="button" disabled={sending} onClick={() => requestSheetClose(dialog.current)} aria-label="关闭"><CloseIcon /></button>
        </div>
        <form className="new-thread-form" onSubmit={submit}>
          {choices.length > 1 && <div role="group" aria-label="选择助手" className="segmented-controls new-thread-assistants"
            data-count={choices.length} data-selected={choices.indexOf(assistant)}>
            {choices.map(id => <button key={id} type="button" aria-pressed={assistant === id}
              disabled={sending || !!initialPhoto || (id === 'codex' && !!initialPrompt && !desktopOnly)}
              onClick={() => chooseAssistant(id)}>
              {id === 'codex' ? 'Codex' : id === 'antigravity' ? 'Antigravity' : 'Copilot'}
            </button>)}
          </div>}
          {assistant === 'copilot' ? (
            copilot?.login ? <div className="chat-location">
              <div className="chat-location-heading"><label htmlFor="copilot-category">归属项目</label>
                {!!copilot.projects.length && <button type="button" className="nav-icon-button" aria-label="搜索项目"
                  aria-expanded={showSearch} onClick={() => { setSearching(!showSearch); setSearch(''); }}><SearchIcon /></button>}
              </div>
              <AssistantSelect id="copilot-category" aria-label="归属项目" value={categoryValid ? category?.name ?? '' : ''}
                onValueChange={name => {
                  setCategory(name && copilot.login ? { name, login: copilot.login } : undefined);
                  setSearching(false); setSearch('');
                }}>
                <option value="">无项目</option>
                {copilot.projects.map(name => <option key={name} value={name}>{name}</option>)}
              </AssistantSelect>
              {showSearch && <>
                <SearchField label="搜索 Copilot 项目" placeholder="项目名" value={search} onChange={setSearch} />
                <div className="recent-directories" data-search="true">
                  {copilot.projects.filter(name => directoryMatches({ name, path: '' }, search)).map(name =>
                    <button type="button" key={name} onClick={() => {
                      if (copilot.login) setCategory({ name, login: copilot.login });
                      setSearching(false); setSearch('');
                    }}>{name}</button>)}
                  {!copilot.projects.some(name => directoryMatches({ name, path: '' }, search)) && <small role="status">没有匹配的项目</small>}
                </div>
              </>}
              <small>项目仅用于整理对话。下一步在 Copilot 中编辑消息。</small>
              {!categoryValid && <button type="button" className="template-entry" onClick={() => setCategory(undefined)}>账号或项目已变更，重新选择</button>}
            </div> : <p className="utility-muted">连接 GitHub Copilot 后可选择归属项目。</p>
          ) : <>
            <div className="chat-location" ref={locationBox} aria-busy={refreshing || undefined}
              style={refreshing && refreshHeight ? { minHeight: refreshHeight, alignContent: 'start' } : undefined}>
              <div className="chat-location-heading">
                <label htmlFor="chat-location"><FolderIcon />新建位置</label>
                {verified && !!directories.length && <button type="button" className="nav-icon-button" aria-label="搜索项目"
                  aria-expanded={searching} disabled={sending} onClick={() => { setSearching(!searching); setSearch(''); }}>
                  <SearchIcon /></button>}
                {projectMenus && <button type="button" aria-label="刷新电脑项目" className="nav-icon-button"
                  onClick={() => {
                    // Preserve the space for suggestions without rendering unverified paths.
                    setRefreshHeight(locationBox.current?.offsetHeight ?? 0);
                    onRefresh();
                  }} disabled={sending || loading || !canCreate}><UpdateIcon /></button>}
              </div>
              <AssistantSelect id="chat-location" aria-label="新建位置" disabled={sending}
                value={location.kind === 'project' ? missing ? '' : project?.path ?? '' : location.kind} onValueChange={chooseLocation}>
                {missing && <option value="" disabled>{!verified && loading ? '正在核对项目…' : '请重新选择项目'}</option>}
                {hasProjectModes && <option value="projectless">无项目</option>}
                {projectMenus ? <option value="newProject">＋ 新建项目</option> : <option value="manual">输入电脑目录</option>}
                {verified && directories.map(row => <option key={row.path} value={row.path} disabled={row.ambiguous}
                  title={row.name || row.ambiguous ? row.path : undefined}>
                  {row.ambiguous ? '多个项目共用此目录' : row.name || row.path}
                </option>)}
              </AssistantSelect>
              {showSearch && <SearchField label="按名称或目录搜索项目" placeholder="项目名或目录" value={search} onChange={setSearch} />}
              {suggestions && (showSearch
                ? [{ label: '搜索结果', items: directories.filter(row => !row.ambiguous && directoryMatches(row, search)) }]
                : missing || location.kind === 'newProject' || location.kind === 'manual' ? []
                  : [{ label: '常用', items: suggestions.frequent }, { label: '最近', items: suggestions.recent }]
              ).map(({ label, items }) => items.length ?
                <div key={label} className="recent-directories" data-search={showSearch || undefined} role="group" aria-label={label + '项目'}>
                  <small>{label}</small>
                  {items.map(row => {
                    const name = row.name || row.path.split(/[/\\]/).filter(Boolean).at(-1) || row.path;
                    const disambiguate = showSearch || directories.some(other => other !== row &&
                      (other.name || other.path.split(/[/\\]/).filter(Boolean).at(-1)) === name);
                    return <button key={row.path} type="button" aria-pressed={project === row}
                      disabled={sending || !canCreate} title={row.path} onClick={() => chooseLocation(row.path)}>
                      {name}{disambiguate && <small>{row.path}</small>}
                    </button>;
                  })}
                </div> : showSearch ? <small key={label} role="status">没有匹配的项目</small> : null)}
              {projectMenus && (projectStatus || (verified && !directories.length)) &&
                <small role="status">{projectStatus || '没有可选的电脑项目'}</small>}
              {missing && verified && <small role="alert">原项目已变更或目录有冲突，请重新选择。</small>}
              {location.kind === 'project' && !missing && <small className="chat-location-path">{project?.path}</small>}
              {location.kind === 'manual' && <input aria-label="电脑工作目录" value={manual} disabled={sending}
                onChange={event => { setManual(event.target.value); setError(''); }} placeholder="D:\Code\project" autoCapitalize="none" autoCorrect="off" />}
              {location.kind === 'newProject' && <label><span>新项目名称</span>
                <input value={projectName} disabled={sending} onChange={event => setProjectName(event.target.value)} maxLength={100} required />
                <small>保存到电脑个人文件夹的 CodexProjects 目录下。</small>
              </label>}
              {desktopOnly && !hasProjectModes && <small>更新 Windows 配套程序后，即可直接聊天或新建项目。</small>}
            </div>
            {assistant === 'codex' && (canManage || managed) && <div className="chat-location">
              <div className="segmented-controls" role="group" aria-label="Codex 运行方式" data-selected={managed ? 1 : 0}>
                <button type="button" aria-pressed={!managed} disabled={sending} onClick={() => setManaged(false)}>桌面运行</button>
                <button type="button" aria-pressed={managed} disabled={sending || !canManage} onClick={() => setManaged(true)}>手机托管</button>
              </div>
              <small role={lostSupport ? 'alert' : 'status'}>{lostSupport ? '手机托管暂不可用，请检查连接或选择桌面运行。'
                : managed ? '由电脑配套服务执行，在手机上控制。空闲后可移交桌面。'
                  : '由电脑上的 Codex 执行，可在桌面操作。创建失败时保留草稿。'}</small>
            </div>}
            {needsMessage && <div className="new-thread-message">
              <div><label htmlFor="first-message">首条消息</label>
                <button type="button" className="template-entry" onClick={() => setPrompts(true)} disabled={sending}><ClipboardIcon />常用指令</button>
              </div>
              <textarea id="first-message" required={!(useAttachments && files.length)} disabled={sending} placeholder={`给 ${usingAntigravity ? 'Antigravity' : 'Codex'} 发消息…`} rows={3} maxLength={4000} value={prompt} onChange={event => setPrompt(event.target.value)} enterKeyHint="enter" />
            </div>}
            {usingAntigravity && (useAttachments || files.length > 0) && <div className="new-thread-attachments">
              <AttachmentPicker disabled={sending || !useAttachments} onFiles={added => {
                  const selected = [...files, ...added];
                  if (selected.length > 10 || selected.reduce((total, file) => total + file.size, 0) > 12 * 1024 * 1024) {
                    setError('最多可附带 10 个文件，合计不超过 12 MB。');
                    return;
                  }
                  setFiles(selected);
                  setError('');
              }} />
              {files.length > 0 && <div className="attachment-chips">
                {files.map((file, index) => <div className="attachment-chip" key={index}>
                  <button className="attachment-chip-body" type="button" onClick={() => setPreview(file)} aria-label={`预览 ${file.name}`}><span>{file.name}</span></button>
                  <button className="attachment-chip-remove" type="button" disabled={sending} onClick={() => setFiles(current => current.filter((_, i) => i !== index))} aria-label={`移除 ${file.name}`}><CloseIcon /></button>
                </div>)}
              </div>}
            </div>}
            {usingAntigravity && <AntigravityModelPicker catalog={antigravityModels} value={model} onChange={setModel} disabled={sending} newThread />}
            {!desktopOnly && !usingAntigravity && <button className="advanced-toggle" type="button" aria-expanded={showAdvanced} aria-controls="new-thread-model-settings"
              onClick={() => setShowAdvanced((value) => !value)}>
              <span>模型高级设置</span><ChevronDownIcon />
            </button>}
            {!desktopOnly && !usingAntigravity && (
              <DisclosurePanel id="new-thread-model-settings" open={showAdvanced}>
              <div className="advanced-fields">
                <label>
                  <span>模型（可选）</span>
                  <AssistantSelect aria-label="模型（可选）" value={model} onValueChange={setModel}>
                    <option value="">使用主机默认值</option>
                    {models.filter((option) => !option.hidden).map((option) => <option key={option.id} value={option.model}>{option.displayName || option.model}</option>)}
                  </AssistantSelect>
                </label>
                <label><span>模型提供方（自定义端点时可选）</span><input value={modelProvider} onChange={(event) => setModelProvider(event.target.value)} placeholder="使用主机默认值" autoCapitalize="none" /></label>
              </div>
              </DisclosurePanel>
            )}
          </>}
          {!!otherDrafts.length && <small className="utility-muted">{otherDrafts.join('、')} 的输入已留在本窗口，切回可继续编辑。</small>}
          {!canCreate && <div className="form-error" role="status">请检查电脑连接和对话权限，草稿已保留。</div>}
          {error && <div className="form-error" role="alert">{error}</div>}
          <div className="sheet-actions balanced-sheet-actions">
            {transfer?.stage === 'uploading'
              ? <button type="button" className="secondary-button" onClick={() => activeTransfer.current?.abort()}>
                取消上传 {transfer.percent === undefined ? transfer.index + '/' + transfer.count : transfer.percent + '%'}</button>
              : <button className="secondary-button" type="button" disabled={sending} onClick={() => requestSheetClose(dialog.current)}>取消</button>}
            <button className="primary-button" type="submit" disabled={sending || showSearch || !canCreate || lostSupport || (assistant === 'copilot'
              ? !copilot || !categoryValid : missing || (usingAntigravity && !canUseAntigravity))}>
              {assistant === 'copilot' ? copilot?.login ? '下一步' : '前往 Copilot'
                : sending ? '正在创建…' : initialPrompt ? '确认发送给 ' + (usingAntigravity ? 'Antigravity' : 'Codex') : '开始聊天'}
            </button>
          </div>
        </form>
      </div>
      {prompts && !sending && <PromptSheet value={prompt} onChange={setPrompt} onClose={() => setPrompts(false)} />}
    </dialog>
    {confirmStart && <ConfirmationDialog title={'仅继续 ' + (assistant === 'copilot' ? 'Copilot' : usingAntigravity ? 'Antigravity' : 'Codex') + '？'}
      icon={<TrashIcon />} tone="danger" confirmLabel="确认继续" disabled={!canCreate || sending}
      onClose={() => setConfirmStart(false)} onConfirm={() => submit()}>
      <p>不会把其他助手的内容发给当前助手。成功后，{otherDrafts.join('、')} 在本窗口的草稿将被放弃。</p>
    </ConfirmationDialog>}
    {confirming && <ConfirmationDialog title="放弃新对话草稿？" icon={<TrashIcon />} tone="danger"
      confirmLabel="放弃草稿" pendingLabel="正在关闭…" disabled={sending}
      onClose={() => setConfirming(false)} onConfirm={() => dialog.current?.close()}>
      <p>关闭后本次输入和附件选择会丢失。选择取消可继续编辑。</p>
    </ConfirmationDialog>}
    {preview && <AttachmentDraftPreview draft={{ name: preview.name, size: preview.size, file: preview }} onClose={() => setPreview(undefined)} />}
  </>;
}
