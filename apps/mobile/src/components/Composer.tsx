import { cancelUpload, observeUpload, startUpload, uploading, type UploadReporter } from '../lib/activeUploads';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import type { ModelOption, SkillOption } from '../types/protocol';
import { writePhoneClipboard } from '../lib/deviceTools';
import { temporaryDraft, beginComposerSend, clearSentComposerDraft, composerDraftSending, onComposerDraftSent, onComposerSendChange, readComposerDraft, saveComposerDraft } from '../lib/composerDraft';
import { PromptSheet } from './PromptSheet';
import { ChevronDownIcon, CloseIcon, SendIcon, StopIcon, ClipboardIcon } from './Icons';
import { AttachmentPicker } from './AttachmentPicker';
import type { AttachmentProgress } from '../lib/attachmentUpload';
import './attachment-transfer.css';
import type { InboxFile } from '../lib/deviceTools';
import { attachmentLimit, inboxItems, mergeInbox } from '../lib/fileCenter';
import { AttachmentDraftPreview, isImageFile, type AttachmentDraft } from './AttachmentDraftPreview';
import { emptyAttachmentDraft, onAttachmentDraftChange, readAttachmentDraft, saveAttachmentDraft } from '../lib/attachmentDrafts';

export type DeliveryMode = 'auto' | 'steer' | 'queue';

export function effectiveDeliveryMode(running: boolean, selectedMode: DeliveryMode, canSteer = true): DeliveryMode {
  if (!running) return 'auto';
  return !canSteer || selectedMode === 'queue' ? 'queue' : 'steer';
}

export function shouldSubmitComposerShortcut(event: { key: string; ctrlKey?: boolean; metaKey?: boolean; isComposing?: boolean }): boolean {
  return event.key === 'Enter' && !event.isComposing && Boolean(event.ctrlKey || event.metaKey);
}

interface CommandOption {
  value: string;
  title: string;
  description: string;
  group: '命令' | '模型' | '技能';
}

// A review is an explicit one-off handoff. Keep edits across a connection
// check without reading or overwriting ordinary drafts on this device.
export type ReviewDraftMemory = { current: { text: string; attachments?: typeof emptyAttachmentDraft } };

interface ComposerProps {
  assistantName?: string;
  waitForIdle?: boolean;
  sendBlocked?: boolean;
  steerOnly?: boolean;
  modelSwitchPending?: boolean;
  allowAttachments?: boolean;
  allowDisconnectedDraft?: boolean;
  draftKey: string;
  answerKey?: string;
  reviewMemory?: ReviewDraftMemory;
  connected: boolean;
  running: boolean;
  canInterrupt: boolean;
  canSteer?: boolean;
  models: ModelOption[];
  skills: SkillOption[];
  inboxFile?: InboxFile[];
  loadInboxPreview: (id: string, signal: AbortSignal) => Promise<Blob>;
  onClearInboxFile: (id: string) => void;
  onSend: (content: string, files: File[] | undefined, deliveryMode: DeliveryMode, waitForReceipt?: boolean, inboxId?: string[], onUpload?: UploadReporter) => Promise<boolean> | boolean;
  onInterrupt: () => void;
}

export function Composer({ draftKey, answerKey, reviewMemory, connected, running, onSend, onInterrupt, canInterrupt, canSteer = true, models, skills, inboxFile: selectedInboxFile, loadInboxPreview, onClearInboxFile, assistantName = 'Codex', waitForIdle = false, sendBlocked = false, steerOnly = false, modelSwitchPending = false, allowAttachments = true, allowDisconnectedDraft = false }: ComposerProps) {
  const [content, setContent] = useState(() => reviewMemory ? reviewMemory.current.text : readComposerDraft(draftKey));
  const [attachmentDraft, setAttachmentDraft] = useState(() => reviewMemory?.current.attachments ?? emptyAttachmentDraft);
  const [draftReady, setDraftReady] = useState(Boolean(reviewMemory));
  const [lastUpload, setUpload] = useState<AttachmentProgress>();
  const subscribeUpload = useCallback((notify: () => void) => observeUpload(draftKey, notify), [draftKey]);
  const currentUpload = useCallback(() => uploading(draftKey), [draftKey]);
  const activeUpload = useSyncExternalStore(subscribeUpload, currentUpload, currentUpload);
  const upload = activeUpload ?? lastUpload;
  const [volatile, setVolatile] = useState(() => !reviewMemory && temporaryDraft(draftKey));
  const [copyHint, setCopyHint] = useState('');
  const [draftError, setDraftError] = useState('');
  const { files } = attachmentDraft;
  const inbox = useMemo(() => inboxItems(attachmentDraft.inbox), [attachmentDraft.inbox]);
  const [preview, setPreview] = useState<AttachmentDraft | null>(null);
  const hasAttachments = files.length > 0 || inbox.length > 0;
  const attachmentError = !allowAttachments && hasAttachments ? '当前连接无法发送附件，请移除附件或检查权限。'
    : attachmentLimit([...files, ...inbox], assistantName === 'Antigravity');
  const subscribeToSend = useCallback((update: () => void) => onComposerSendChange(draftKey, update), [draftKey]);
  const readSending = useCallback(() => composerDraftSending(draftKey), [draftKey]);
  const sending = useSyncExternalStore(subscribeToSend, readSending, readSending);
  const [prompts, setPrompts] = useState(false);
  const [expandedFor, setExpandedFor] = useState<string>();
  const [editing, setEditing] = useState(false);
  const canFold = !!answerKey && !waitForIdle && !sending && !volatile && !draftError && !attachmentError && !upload &&
    !preview && !prompts && !selectedInboxFile?.length;
  const folded = canFold && expandedFor !== answerKey && !editing;
  useEffect(() => {
    if (editing || !answerKey || selectedInboxFile?.length) setExpandedFor(answerKey);
  }, [answerKey, editing, selectedInboxFile]);
  const displayedContent = sending ? '' : content;
  const [selectedDeliveryMode, setSelectedDeliveryMode] = useState<DeliveryMode>('auto');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const measureRef = useRef<HTMLTextAreaElement>(null);
  const fitFrame = useRef<number | null>(null);
  const [multiline, setMultiline] = useState(false);
  useEffect(() => {
    if (!reviewMemory) return onComposerDraftSent(draftKey, () => { setContent(readComposerDraft(draftKey)); setVolatile(temporaryDraft(draftKey)); });
  }, [draftKey, reviewMemory]);
  useEffect(() => {
    if (reviewMemory) return;
    let active = true;
    setUpload(undefined);
    const stop = onAttachmentDraftChange(draftKey, setAttachmentDraft);
    void readAttachmentDraft(draftKey).then(draft => { if (active) setAttachmentDraft(draft); })
      .catch(() => { if (active) setDraftError('暂时无法读取附件草稿。'); })
      .finally(() => { if (active) setDraftReady(true); });
    return () => { active = false; stop(); };
  }, [draftKey, reviewMemory]);
  useEffect(() => {
    if (!draftReady || !selectedInboxFile?.length || !allowAttachments || sending) return;
    const merged = mergeInbox(inbox, selectedInboxFile);
    if (merged.length !== inbox.length) updateAttachments({ files, inbox: merged });
    onClearInboxFile(selectedInboxFile[0].id);
  }, [draftReady, files, inbox, selectedInboxFile, allowAttachments, sending]);

  function updateAttachments(draft: typeof attachmentDraft) {
    setDraftError('');
    setUpload(undefined);
    if (reviewMemory) {
      reviewMemory.current.attachments = draft;
      setAttachmentDraft(draft);
      return;
    }
    void saveAttachmentDraft(draftKey, draft).catch(() => setDraftError('附件暂时只能保留在本次打开的 App 里。'));
  }

  useEffect(() => {
    setSelectedDeliveryMode(running ? 'steer' : 'auto');
  }, [running]);

  const scheduleFit = useCallback(() => {
    if (fitFrame.current !== null) return;
    fitFrame.current = requestAnimationFrame(() => {
      fitFrame.current = null;
      const textarea = textareaRef.current;
      const measure = measureRef.current;
      if (!textarea || !measure || !measure.offsetWidth) return;
      const multiple = measure.scrollHeight >= parseFloat(getComputedStyle(measure).lineHeight) * 1.5;
      if (multiple !== textarea.form?.classList.contains('composer-multiline')) {
        setMultiline(multiple);
        return;
      }
      textarea.style.removeProperty('height');
      // The max-height in CSS continues to apply when the keyboard changes the viewport.
      if (multiple) textarea.style.height = `${textarea.scrollHeight}px`;
    });
  }, []);

  useLayoutEffect(scheduleFit, [displayedContent, multiline, scheduleFit, folded]);

  useLayoutEffect(() => {
    const measure = measureRef.current;
    if (!measure) return;
    const resize = new ResizeObserver(scheduleFit);
    resize.observe(measure);
    return () => {
      resize.disconnect();
      if (fitFrame.current !== null) cancelAnimationFrame(fitFrame.current);
      fitFrame.current = null;
    };
  }, [scheduleFit]);

  const commandOptions = useMemo<CommandOption[]>(() => [
    { value: '/status', title: '/status', description: '查看状态、目录、模型与计时', group: '命令' },
    { value: '/compact', title: '/compact', description: '压缩当前任务上下文', group: '命令' },
    { value: '/download ', title: '/download <路径>', description: '从电脑下载允许目录内的文件', group: '命令' },
    { value: '/help', title: '/help', description: '显示手机端支持的命令', group: '命令' },
    { value: '/models', title: '/models', description: '列出可用模型', group: '命令' },
    { value: '/skills', title: '/skills', description: '列出当前目录可用技能', group: '命令' },
    ...models.filter((model) => !model.hidden).map((model) => ({
      value: `/model:${model.model}`,
      title: `/model:${model.model}`,
      description: model.description || model.displayName,
      group: '模型' as const,
    })),
    ...skills.filter((skill) => skill.enabled).map((skill) => ({
      value: `/skill:${skill.name} `,
      title: `/skill:${skill.name}`,
      description: skill.shortDescription || skill.description || '使用此技能执行任务',
      group: '技能' as const,
    })),
  ], [models, skills]);

  const suggestions = useMemo(() => {
    if (!content.startsWith('/') || content.includes('\n')) return [];
    const query = content.toLowerCase();
    return commandOptions.filter((option) =>
      option.title.toLowerCase().includes(query) || option.description.toLowerCase().includes(query.slice(1)),
    ).slice(0, 8);
  }, [commandOptions, content]);

  const deliveryMode = waitForIdle ? 'auto' : effectiveDeliveryMode(running, selectedDeliveryMode, canSteer);
  const waitingForTurn = waitForIdle && running;
  const readyToSend = connected && !sendBlocked && (!steerOnly || deliveryMode === 'steer') && draftReady
    && !modelSwitchPending && !sending && !attachmentError && Boolean(content.trim() || hasAttachments);

  function changeContent(value: string) {
    setContent(value);
    if (reviewMemory) reviewMemory.current.text = value;
    else { setCopyHint(''); setVolatile(!saveComposerDraft(draftKey, value)); }
  }

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (!readyToSend || waitingForTurn) return;
    const finish = beginComposerSend(draftKey);
    if (!finish) return;
    setUpload(undefined);
    const transfer = hasAttachments && assistantName !== 'Copilot'
      ? startUpload(draftKey, files.length + inbox.length, setUpload) : undefined;
    try {
      if (await onSend(content, files, deliveryMode, true, inbox.length ? inbox.map(item => item.id) : undefined, transfer?.report)) {
        if (reviewMemory) {
          if (reviewMemory.current.text === content) reviewMemory.current.text = '';
        } else clearSentComposerDraft(draftKey, content);
        setContent(current => current === content ? '' : current);
        if (hasAttachments) {
          const latest = reviewMemory ? reviewMemory.current.attachments ?? attachmentDraft
            : await readAttachmentDraft(draftKey).catch(() => attachmentDraft);
          updateAttachments({
            files: latest.files.filter(file => !files.includes(file)),
            inbox: inboxItems(latest.inbox).filter(item => !inbox.some(sent => sent.id === item.id)),
          });
        }
        if (deliveryMode === 'queue') setSelectedDeliveryMode('steer');
      }
    } finally {
      transfer?.finish();
      finish();
    }
  }

  function chooseCommand(value: string) {
    changeContent(value);
    window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(value.length, value.length);
    });
  }

  const placeholder = sending
    ? '正在发送…'
    : !connected && !allowDisconnectedDraft ? '等待重新连接…' : modelSwitchPending ? '正在保存模型…'
      : sendBlocked ? '可先写下草稿…' : `给 ${assistantName} 发消息…`;
  const sendLabel = deliveryMode === 'queue' ? '排队' : deliveryMode === 'steer' ? '引导' : '发送';

  return (
    <div className="composer-shell" data-answer-compact={folded || undefined}>
      {(canFold || (running && !waitForIdle)) && (
        <div className="composer-running-controls">
          {canFold && <button type="button" className="answer-compose-toggle" aria-expanded={!folded}
            aria-label={folded ? undefined : '收起输入框'} onClick={() => setExpandedFor(folded ? answerKey : undefined)}>
            {folded ? (content || hasAttachments ? '展开消息草稿' : '展开输入框') : <ChevronDownIcon aria-hidden="true" />}
          </button>}
          {!folded && running && <div className="delivery-mode-picker" role="group" aria-label="运行中消息发送方式">
            <button
              type="button"
              className={deliveryMode === 'steer' ? 'is-selected' : ''}
              aria-pressed={deliveryMode === 'steer'}
              onClick={() => setSelectedDeliveryMode('steer')}
              disabled={sending || !canSteer}
            >
              <strong>引导当前</strong>
            </button>
            <button
              type="button"
              className={`queue-mode-option${deliveryMode === 'queue' ? ' is-selected' : ''}`}
              aria-pressed={deliveryMode === 'queue'}
              onClick={() => setSelectedDeliveryMode('queue')}
              disabled={sending || steerOnly}
            >
              <strong>排队下一轮</strong>
            </button>
          </div>}
          {running && <button className="interrupt-button" type="button" onClick={onInterrupt} disabled={!connected || !canInterrupt || sending}>
            <StopIcon /> <span>停止</span>
          </button>}
        </div>
      )}
      {upload && hasAttachments && (sending || upload.stage === 'failed') && (
        <div className="attachment-draft-status attachment-transfer">
          <div role="status">
            {upload.stage === 'uploaded' ? '附件已就绪，等待电脑回执…' : <>
              <span>{upload.stage === 'failed' ? '上传失败' : '上传中'} {upload.index}/{upload.count}</span>
              <bdi>{upload.name}</bdi>
              {upload.stage === 'uploading' && upload.percent !== undefined && <span>{upload.percent}%</span>}
            </>}
            {upload.reused > 0 && <span>已复用 {upload.reused} 个</span>}
          </div>
          {activeUpload && <button type="button" onClick={() => cancelUpload(draftKey)}>取消上传</button>}
          {upload.stage === 'uploading' && (
            <progress max={100} value={upload.percent} aria-label={`附件 ${upload.index} 上传进度`} />
          )}
          {upload.stage === 'failed' && (
            <button type="button" disabled={!readyToSend || waitingForTurn} onClick={() => void submit()}>
              重试并{sendLabel}
            </button>
          )}
        </div>
      )}
      {volatile && <div className="draft-alert" role="status">
        <span>{content ? '草稿仅暂存在内存，退出前请复制。' : '旧草稿未能从手机清除。'}{copyHint}</span>
        {content && <button type="button" className="dock-link" onClick={() => void writePhoneClipboard(content)
          .then(() => setCopyHint('已复制')).catch(() => setCopyHint('复制失败，请长按选择文字'))}>复制</button>}
        <button className="dock-link" type="button" onClick={() => changeContent(content)}>重试保存</button>
      </div>}
      {draftError && <p className="attachment-draft-status" role="status">{draftError}</p>}
      {attachmentError && <p className="attachment-draft-status" role="status">{attachmentError}</p>}
      {!sending && assistantName === 'Codex' && suggestions.length > 0 && (
        <div className="command-palette" role="listbox" aria-label="斜杠命令">
          {suggestions.map((option) => (
            <button key={option.value} type="button" onClick={() => chooseCommand(option.value)}>
              <span className="command-kind">{option.group}</span>
              <span className="command-copy"><strong>{option.title}</strong><small>{option.description}</small></span>
            </button>
          ))}
        </div>
      )}
      {!sending && hasAttachments && assistantName === 'Copilot' && (
        <p className="attachment-draft-status">发送至 GitHub Copilot · 最多 6 个，共 10 MB。图片和 PDF 需模型支持。</p>
      )}
      {!sending && hasAttachments && (
        <div className="attachment-strip">
          {inbox.map(inboxFile => <div key={inboxFile.id} className="attachment-chip">
            <button className="attachment-chip-body" type="button" aria-label={`预览 ${inboxFile.fileName}`}
              onClick={() => setPreview({ name: inboxFile.fileName, size: inboxFile.size,
                loadImage: isImageFile(inboxFile.fileName) ? signal => loadInboxPreview(inboxFile.id, signal) : undefined })}>
              <span>收件箱</span><strong>{inboxFile.fileName}</strong>
            </button>
            <button className="attachment-chip-remove" type="button" disabled={sending} onClick={() => updateAttachments({ files, inbox: inbox.filter(item => item.id !== inboxFile.id) })}
              aria-label={`移除 ${inboxFile.fileName}`}><CloseIcon /></button>
          </div>)}
          {files.map((file, index) => (
            <div className="attachment-chip" key={`${file.name}:${file.size}:${index}`}>
              <button className="attachment-chip-body" type="button" aria-label={`预览 ${file.name}`}
                onClick={() => setPreview({ name: file.name, size: file.size, file })}>
                <span>{isImageFile(file.name, file.type) ? '图片' : '文件'}</span><strong>{file.name}</strong>
              </button>
              <button className="attachment-chip-remove" type="button" disabled={sending} aria-label={`移除 ${file.name}`}
                onClick={() => updateAttachments({ files: files.filter((_, itemIndex) => itemIndex !== index), inbox })}><CloseIcon /></button>
            </div>
          ))}
        </div>
      )}
      {prompts && !sending && <PromptSheet value={content} onChange={chooseCommand} onClose={() => setPrompts(false)} />}
      {preview && <AttachmentDraftPreview draft={preview} onClose={() => setPreview(null)} />}
      <form className={`composer${multiline ? ' composer-multiline' : ''}`}
        aria-busy={sending} onSubmit={(event) => void submit(event)}>
        <textarea ref={measureRef} className="composer-measure" aria-hidden="true" tabIndex={-1} rows={1}
          value={displayedContent} readOnly />
        {!allowAttachments || !connected ? <button className="attach-button" type="button" aria-label="常用指令"
          disabled={sending || !draftReady || (!connected && !allowDisconnectedDraft)} onClick={() => setPrompts(true)}><ClipboardIcon /></button>
          : <AttachmentPicker composer onPrompts={() => setPrompts(true)} disabled={sending || !draftReady}
          onFiles={selected => updateAttachments({ files: [...files, ...selected], inbox })} />}
        <textarea
          ref={textareaRef}
          className="composer-input"
          enterKeyHint="enter"
          value={displayedContent}
          onFocus={() => setEditing(true)}
          onBlur={() => setEditing(false)}
          onChange={(event) => changeContent(event.target.value)}
          onKeyDown={(event) => {
            if (shouldSubmitComposerShortcut({
              key: event.key,
              ctrlKey: event.ctrlKey,
              metaKey: event.metaKey,
              isComposing: event.nativeEvent.isComposing,
            })) {
              event.preventDefault();
              void submit();
            }
          }}
          placeholder={placeholder}
          aria-label="消息"
          rows={1}
          readOnly={sending}
          disabled={!connected && !allowDisconnectedDraft}
        />
        {waitingForTurn ? <button
          className="send-button send-mode-stop"
          type="button"
          disabled={!connected || !canInterrupt || sending}
          aria-label="停止"
          title="停止当前回复"
          onClick={onInterrupt}
        >
          <StopIcon fill="currentColor" />
        </button> : <button
          className={`send-button send-mode-${deliveryMode}`}
          data-ready={readyToSend && !waitingForTurn || undefined}
          type="submit"
          onMouseDown={event => { if (document.activeElement === textareaRef.current) event.preventDefault(); }}
          disabled={!readyToSend || waitingForTurn}
          aria-label={sending ? '正在发送' : sendLabel}
          title={deliveryMode === 'queue' ? '排队到下一轮' : deliveryMode === 'steer' ? '引导当前执行' : '发送'}
        >
          {sending ? <span className="composer-send-indicator" aria-hidden="true" /> : <SendIcon />}
        </button>}
      </form>
    </div>
  );
}
