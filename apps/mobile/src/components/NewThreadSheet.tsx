import { AssistantSelect } from './AssistantSelect';
import { DisclosurePanel } from './DisclosurePanel';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Assistant, ModelOption } from '../types/protocol';
import { projectPathKey } from '../lib/hiddenProjects';
import { isAbsoluteHostPath } from '../lib/hostPath';
import { ChevronDownIcon, CloseIcon } from './Icons';
import { AttachmentDraftPreview } from './AttachmentDraftPreview';
import { AntigravityModelPicker } from './AntigravityModelPicker';
import type { AntigravityModelCatalog } from '../hooks/useAntigravityModels';
import { PromptSheet } from './PromptSheet';
import { ClipboardIcon } from './Icons';
import { afterDialogClose } from '../lib/dialogMotion';
import { SheetGrip } from './SheetGrip';
import { AttachmentPicker } from './AttachmentPicker';

interface NewThreadSheetProps {
  initialDirectory?: string;
  initialPrompt?: string;
  initialPhoto?: File;
  desktopOnly: boolean;
  antigravityAttachments?: boolean;
  antigravityModels: AntigravityModelCatalog;
  assistant: Assistant;
  canUseAntigravity: boolean;
  onChangeAssistant: (assistant: Assistant) => void;
  codexProjectMenus: boolean;
  projectStatus: string;
  directories: string[];
  projectLabels: ReadonlyMap<string, string>;
  models: ModelOption[];
  defaultModel: string;
  onClose: () => void;
  onStart: (cwd: string, model?: string, modelProvider?: string, prompt?: string, destination?: 'projectless' | 'newProject', projectName?: string, assistant?: Assistant, files?: File[]) => Promise<boolean> | boolean;
}

export function NewThreadSheet({ initialDirectory, initialPrompt, initialPhoto, desktopOnly, antigravityAttachments, antigravityModels, assistant, canUseAntigravity, onChangeAssistant, codexProjectMenus, projectStatus, directories, projectLabels, models, defaultModel, onClose, onStart }: NewThreadSheetProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [prompts, setPrompts] = useState(false);
  const [prompt, setPrompt] = useState(initialPrompt ?? '');
  const usingAntigravity = assistant === 'antigravity';
  const projectMenus = !usingAntigravity && codexProjectMenus;
  const hasProjectModes = projectMenus || usingAntigravity;
  const [cwd, setCwd] = useState(initialDirectory ?? '');
  const [mode, setMode] = useState<'existing' | 'projectless' | 'newProject'>(hasProjectModes && !initialDirectory ? 'projectless' : 'existing');
  const [projectName, setProjectName] = useState('');
  const sameDirectory = (path: string) => projectPathKey(path) === projectPathKey(cwd);
  const selectedDirectory = directories.find(sameDirectory);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [model, setModel] = useState(usingAntigravity ? '' : defaultModel);
  const [modelProvider, setModelProvider] = useState('');
  const [error, setError] = useState('');
  const [files, setFiles] = useState<File[]>(() => initialPhoto ? [initialPhoto] : []);
  const [preview, setPreview] = useState<File>();
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const useAttachments = usingAntigravity && antigravityAttachments === true;

  useEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sendingRef.current) return;
    if (mode === 'existing' && projectMenus && !selectedDirectory) { setError('请选择电脑上的已有项目'); return; }
    if (mode === 'existing' && !isAbsoluteHostPath(cwd.trim())) {
      setError('请输入电脑上的绝对路径');
      return;
    }
    if (initialPhoto && (!useAttachments || !files.length)) { setError('请确认支持图片的助手并附上照片。'); return; }
    const attachments = useAttachments ? files : [];
    if ((desktopOnly || usingAntigravity || initialPrompt) && !prompt.trim() && !attachments.length) { setError('请输入首条消息或添加附件'); return; }
    if (mode === 'newProject' && !projectName.trim()) { setError('请输入项目名称'); return; }
    sendingRef.current = true;
    setSending(true);
    setError('');
    try {
      if (await onStart(selectedDirectory ?? cwd, model || undefined, usingAntigravity ? undefined : modelProvider || undefined,
        prompt.trim(), mode === 'existing' ? undefined : mode, mode === 'newProject' ? projectName.trim() : undefined, assistant, attachments)) dialog.current?.close();
      else setError('未能确认新聊天，消息和附件已保留。');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '未能创建新聊天。');
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  return <>
    <dialog className="session-dialog new-thread-dialog" ref={dialog} aria-labelledby="new-thread-title" onClose={event => afterDialogClose(event, onClose)}
      data-draggable-sheet data-confirming={sending || undefined}
      onCancel={event => { if (sendingRef.current) event.preventDefault(); }}
      onClick={event => { if (event.target === event.currentTarget && !sendingRef.current) dialog.current?.close(); }}>
      <SheetGrip dialogRef={dialog} locked={sending} />
      <div className="session-sheet">
        <div className="sheet-title-row">
          <h2 id="new-thread-title">新聊天</h2>
          <button className="icon-button nav-icon-button" type="button" disabled={sending} onClick={() => dialog.current?.close()} aria-label="关闭"><CloseIcon /></button>
        </div>
        <form className="new-thread-form" onSubmit={submit}>
          <label><span>助手</span><AssistantSelect aria-label="助手" value={assistant} disabled={sending || !!initialPhoto} onValueChange={value => {
            const next = value as Assistant;
            setCwd('');
            setMode(next === 'antigravity' || codexProjectMenus ? 'projectless' : 'existing');
            setModel(next === 'codex' ? defaultModel : '');
            setModelProvider('');
            setError('');
            onChangeAssistant(next);
          }}>
            <option value="codex" disabled={!!initialPrompt && !desktopOnly}>Codex</option>
            <option value="antigravity" disabled={!canUseAntigravity}>Antigravity</option>
          </AssistantSelect></label>
          {(desktopOnly || usingAntigravity || initialPrompt) && <button type="button" className="template-entry"
            onClick={() => setPrompts(true)} disabled={sending}><ClipboardIcon />常用指令</button>}
          {(desktopOnly || usingAntigravity || initialPrompt) && <label><span>首条消息</span><textarea required={!(useAttachments && files.length)} disabled={sending} placeholder={`给 ${usingAntigravity ? 'Antigravity' : 'Codex'} 发消息…`} rows={3} maxLength={4000} value={prompt} onChange={event => setPrompt(event.target.value)} enterKeyHint="enter" /></label>}
          {useAttachments && <div className="new-thread-attachments">
            <AttachmentPicker disabled={sending} onFiles={added => {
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
          {hasProjectModes && <label><span>项目（可选）</span><AssistantSelect aria-label="项目（可选）" value={mode} disabled={sending} onValueChange={value => {
            setMode(value as typeof mode); setError('');
          }}>
            <option value="projectless">直接新聊天（无项目）</option>
            <option value="existing">在已有项目中聊天</option>
            {projectMenus && !usingAntigravity && <option value="newProject">新建项目并聊天</option>}
          </AssistantSelect></label>}
          {desktopOnly && !hasProjectModes && <small>更新 Windows 配套程序后，即可直接聊天或新建项目。</small>}
          {mode === 'existing' && <label>
            <span>电脑工作目录</span>
            {(directories.length > 0 || projectMenus) && <AssistantSelect aria-label="选择已有项目" value={selectedDirectory ?? ''} onValueChange={setCwd}>
              <option value="">{projectMenus ? '选择电脑上的项目' : '选择已有项目或输入路径'}</option>
              {directories.map(path => {
                const label = projectMenus && projectLabels.get(projectPathKey(path));
                return <option key={path} value={path}>{label ? label + ' · ' + path : path}</option>;
              })}
            </AssistantSelect>}
            {!projectMenus && <input value={cwd} onChange={(event) => setCwd(event.target.value)} placeholder="D:\Code\project" autoCapitalize="none" autoCorrect="off" />}
            {projectMenus && projectStatus && <small role="status">{projectStatus}</small>}
          </label>}
          {mode === 'newProject' && <label><span>新项目名称</span>
            <input value={projectName} onChange={event => setProjectName(event.target.value)} maxLength={100} required />
            <small>保存到电脑个人文件夹的 CodexProjects 目录下。</small>
          </label>}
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
          {error && <div className="form-error" role="alert">{error}</div>}
          <div className="sheet-actions balanced-sheet-actions">
            <button className="secondary-button" type="button" onClick={() => dialog.current?.close()}>取消</button>
            <button className="primary-button" type="submit" disabled={sending}>{sending ? '正在创建…' : initialPrompt ? '确认发送给 ' + (usingAntigravity ? 'Antigravity' : 'Codex') : '开始聊天'}</button>
          </div>
        </form>
      </div>
      {prompts && !sending && <PromptSheet value={prompt} onChange={setPrompt} onClose={() => setPrompts(false)} />}
    </dialog>
    {preview && <AttachmentDraftPreview draft={{ name: preview.name, size: preview.size, file: preview }} onClose={() => setPreview(undefined)} />}
  </>;
}
