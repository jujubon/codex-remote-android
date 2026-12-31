import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { RemoteAttachment, RemoteMessage } from '../types/protocol';
import { deliveryLabel as messageDeliveryLabel } from '../lib/threadControl';
import { DiffView } from './DiffView';
import { Markdown, stripDesktopDirectives } from './Markdown';
import { MessageCopyButton } from './MessageCopyButton';
import { heartbeatSummary } from '../lib/heartbeat';
import { ChevronRightIcon, CloseIcon } from './Icons';
import { PreviewImage } from './PreviewImage';
import { afterDialogClose } from '../lib/dialogMotion';
import type { AttachmentLoader } from '../lib/hostImagePreview';
import { MessageMenuButton } from './MessageTools';
import { canDiscardLocalMessage } from '../hooks/remote-message-sync';
import { HostAttachmentUnavailableError } from '../hooks/useRemote';
import { historyReference } from '../lib/historyDetail';
import { HistoryDetails, PagedHistoryText } from './HistoryDetails';

const messageTime = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' });

export function displayTime(timestamp: number, source?: RemoteMessage['timestampSource']): string {
  if (!source || source === 'turn' || !timestamp || timestamp <= 0) return '';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  const formatted = messageTime.format(date);
  return source === 'observed' ? `≈${formatted}` : formatted;
}

function formatDuration(durationMs?: number): string {
  if (!durationMs || durationMs < 0) return '';
  if (durationMs < 1000) return `${Math.round(durationMs)} ms`;
  if (durationMs < 60_000) return `${(durationMs / 1000).toFixed(durationMs < 10_000 ? 1 : 0)} 秒`;
  const minutes = Math.floor(durationMs / 60_000);
  const seconds = Math.round((durationMs % 60_000) / 1000);
  return `${minutes}分${seconds}秒`;
}

function rawDetail(detail: unknown): string {
  if (detail == null) return '';
  try {
    return JSON.stringify(detail, null, 2);
  } catch {
    return String(detail);
  }
}

function RawEventDetails({ detail }: { detail: unknown }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="raw-event" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>原始事件</summary>
      {open && <pre><code>{rawDetail(detail)}</code></pre>}
    </details>
  );
}

function firstLine(content: string): string {
  return content.split('\n').map((line) => line.trim()).find(Boolean) ?? '';
}

function filePreview(line: string): string {
  const path = /^(?:add|delete|update|modify|rename|remove) · (.+)$/.exec(line)?.[1]
    ?? /^diff --git [^\s]+ b\/(.+)$/.exec(line)?.[1];
  return path?.split(/[\\/]/).at(-1) || line;
}


type LoadedAttachment = Awaited<ReturnType<AttachmentLoader>>;

function MessagePicture({ url, name, onClose, onDownload, onError }: {
  url: string; name: string; onClose: () => void; onDownload?: () => void; onError: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="inbox-preview message-picture" aria-label="图片预览"
    onClose={event => afterDialogClose(event, onClose)}
    onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
    <div className="inbox-preview-controls">
      <button type="button" className="nav-icon-button" aria-label="关闭预览" onClick={() => dialog.current?.close()}><CloseIcon /></button>
      <strong>{name}</strong>
      {onDownload && <button type="button" onClick={onDownload}>下载原图</button>}
    </div>
    <div className="inbox-preview-content"><PreviewImage src={url} alt={name} onError={onError} /></div>
  </dialog>;
}

function AttachmentView({ attachment, onLoad, onDownload, loadOnRequest = false }: {
  attachment: RemoteAttachment;
  onLoad?: AttachmentLoader;
  onDownload?: (path: string) => void;
  loadOnRequest?: boolean;
}) {
  const [loaded, setLoaded] = useState<LoadedAttachment | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [requested, setRequested] = useState(!loadOnRequest);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!requested || attachment.type !== 'image') return;
    setExpanded(false);
    setLoaded(null);
    setError(null);
    if (!onLoad) return;
    const controller = new AbortController();
    let objectUrl = '';
    const request = loadOnRequest ? (attempt ? 'retry' : 'preview') : undefined;
    onLoad(attachment.path, controller.signal, request).then((result) => {
      if (controller.signal.aborted) { URL.revokeObjectURL(result.url); return; }
      objectUrl = result.url;
      const expire = () => { setExpanded(false); setLoaded(null); setAttempt(0); setRequested(false); };
      if (result.session?.aborted) { expire(); return; }
      result.session?.addEventListener('abort', expire, { signal: controller.signal, once: true });
      setLoaded(result);
    }).catch((reason) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason : new Error('图片加载失败'));
    });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [attachment.path, attachment.type, onLoad, attempt, requested, loadOnRequest]);

  if (!requested) return <button type="button" className="secondary-button message-image-trigger" disabled={!onLoad}
    onClick={() => setRequested(true)}>预览图片 · {attachment.name}</button>;

  if (error instanceof HostAttachmentUnavailableError) return <div className="message-image-unavailable" role="status">
    <strong>{attachment.name}</strong>
    <small>{error.message}</small>
    <button type="button" className="secondary-button" onClick={() => setAttempt(value => value + 1)}>重试</button>
  </div>;

  if (attachment.type === 'image') {
    const failed = () => setError(new Error('无法显示这张图片。'));
    const save = onDownload ? () => onDownload(attachment.path) : undefined;
    const image = loaded && onLoad && <img src={loaded.url} alt={attachment.name} onError={failed} />;
    return <>
      <figure className="message-attachment message-image-attachment">
        {error ? <div className="attachment-loading" role="status"><span>{error.message}</span>
          <button type="button" className="secondary-button" onClick={() => setAttempt(value => value + 1)}>重试</button>
        </div> : image ? loadOnRequest ? <button className="message-picture-open" type="button"
          aria-label={`放大查看 · ${attachment.name}`} onClick={() => setExpanded(true)}>{image}</button> : image
          : <div className="attachment-loading" role="status">{onLoad ? '正在加载图片…' : '图片预览不可用。'}</div>}
        <figcaption><span>{attachment.name}</span><button type="button" disabled={!save} onClick={save}>下载</button></figcaption>
      </figure>
      {expanded && loaded && onLoad && !error && <MessagePicture url={loaded.url} name={attachment.name}
        onClose={() => setExpanded(false)} onDownload={save} onError={failed} />}
    </>;
  }
  return (
    <button className="message-attachment message-file-attachment" type="button" onClick={() => onDownload?.(attachment.path)}>
      <span>文件</span><strong>{attachment.name}</strong><small>下载</small>
    </button>
  );
}

function AttachmentGallery({ message, onLoad, onDownload }: {
  message: RemoteMessage;
  onLoad?: AttachmentLoader;
  onDownload?: (path: string) => void;
}) {
  if (!message.attachments?.length) return null;
  return <div className="message-attachments">{message.attachments.map((attachment) => (
    <AttachmentView key={attachment.path} attachment={attachment} onLoad={onLoad} onDownload={onDownload} />
  ))}</div>;
}

interface MessageBubbleProps {
  executing?: boolean;
  bookmarked?: boolean;
  focused?: boolean;
  onMessageActions?: (message: RemoteMessage) => void;
  readingKey?: string;
  assistantName?: string;
  onDiscardLocalMessage?: (threadId: string, messageId: string) => void;
  message: RemoteMessage;
  agentTargets?: Array<{ id: string; label: string; state: string }>;
  onOpenAgent?: (agentId: string) => void;
  onLoadAttachment?: AttachmentLoader;
  onDownloadAttachment?: (path: string) => void;
}

function sameAgentTargets(left: MessageBubbleProps['agentTargets'], right: MessageBubbleProps['agentTargets']): boolean {
  if (left === right) return true;
  if ((left?.length ?? 0) !== (right?.length ?? 0)) return false;
  return (left ?? []).every((agent, index) => {
    const other = right?.[index];
    return agent.id === other?.id && agent.label === other.label && agent.state === other.state;
  });
}

function sameAttachments(left: RemoteMessage['attachments'], right: RemoteMessage['attachments']): boolean {
  if (left === right) return true;
  if ((left?.length ?? 0) !== (right?.length ?? 0)) return false;
  return (left ?? []).every((attachment, index) => {
    const other = right?.[index];
    return attachment.path === other?.path && attachment.name === other.name
      && attachment.type === other.type && attachment.mimeType === other.mimeType;
  });
}

export function messageBubblePropsEqual(previous: MessageBubbleProps, next: MessageBubbleProps): boolean {
  const left = previous.message;
  const right = next.message;
  const messageEqual = left === right || (
    left.id === right.id && left.threadId === right.threadId && left.turnId === right.turnId
    && left.role === right.role && left.content === right.content
    && left.status === right.status && left.createdAt === right.createdAt
    && left.timestampSource === right.timestampSource
    && left.completedAt === right.completedAt && left.durationMs === right.durationMs
    && left.assistantPhase === right.assistantPhase && left.itemType === right.itemType && left.toolName === right.toolName
    && left.collapsible === right.collapsible && left.detail === right.detail
    && sameAttachments(left.attachments, right.attachments)
  );
  return messageEqual && sameAgentTargets(previous.agentTargets, next.agentTargets)
    && previous.readingKey === next.readingKey && previous.bookmarked === next.bookmarked
    && previous.focused === next.focused && previous.onMessageActions === next.onMessageActions
    && previous.assistantName === next.assistantName
    && previous.executing === next.executing
    && left.deliveryAcknowledged === right.deliveryAcknowledged
    && left.deliveryState === right.deliveryState
    && previous.onDiscardLocalMessage === next.onDiscardLocalMessage
    && previous.onOpenAgent === next.onOpenAgent
    && previous.onLoadAttachment === next.onLoadAttachment
    && previous.onDownloadAttachment === next.onDownloadAttachment;
}

export const MessageBubble = memo(function MessageBubble({ message, executing, readingKey, bookmarked, focused, onMessageActions, agentTargets = [], onOpenAgent, onLoadAttachment, onDownloadAttachment, onDiscardLocalMessage, assistantName = 'Codex' }: MessageBubbleProps) {
  const [detailsOpen, setDetailsOpen] = useState(Boolean(focused));
  useEffect(() => { if (focused) setDetailsOpen(true); }, [focused]);
  const renderLocalImage = useCallback((path: string, label: string) => <AttachmentView key={path}
    attachment={{ type: 'image', path, name: label }} onLoad={onLoadAttachment} onDownload={onDownloadAttachment} loadOnRequest />,
  [onLoadAttachment, onDownloadAttachment]);

  const isUser = message.role === 'user';
  const sending = isUser && (message.deliveryState === 'uploading' || message.deliveryState === 'sending');
  const deliveryLabel = messageDeliveryLabel(message, executing);
  const isTool = message.role === 'tool';
  const normalizedType = message.itemType?.toLowerCase() ?? '';
  const normalizedName = message.toolName?.toLowerCase() ?? '';
  const isSubagent = normalizedType.includes('subagent')
    || normalizedType.includes('collabagent')
    || normalizedName.includes('subagent');
  const isProgress = message.role === 'assistant' && message.assistantPhase === 'commentary';
  const author = isProgress ? '进度说明' : isUser ? '你' : isTool ? message.toolName || '工具' : message.role === 'system' ? message.toolName || '系统' : assistantName;
  const duration = formatDuration(message.durationMs);
  const answer = message.role === 'assistant';
  const isDiff = !answer && (message.toolName === '本轮 Diff' || /^diff --git /m.test(message.content));
  const isFileChange = isTool && (message.toolName === '文件修改' || normalizedType.includes('file'));
  const eventKind = isSubagent ? 'Agent' : isFileChange ? '文件' : isDiff ? '变更'
    : !isTool || author === '计划' || author === '命令' ? author : '工具';
  const inspectable = !answer && (message.collapsible || isTool || isSubagent);
  const reference = historyReference(message.detail);
  const rawPreview = inspectable && !isSubagent ? firstLine(message.content) : '';
  const eventPreview = isSubagent
    ? (agentTargets.length > 0 ? '' : '查看 Subagent 活动')
    : ((isFileChange ? filePreview(rawPreview) : rawPreview) || '查看详情');
  const renderContent = (display: RemoteMessage, controls?: ReactNode) => {
    const menu = onMessageActions && !display.deliveryState && !display.id.startsWith('local_') && display.status !== 'streaming'
      ? <MessageMenuButton bookmarked={bookmarked} onClick={() => onMessageActions(display)} /> : null;
    const heartbeat = display.role === 'assistant' ? heartbeatSummary(display.content, display.status === 'streaming') : undefined;
    const text = display.role === 'assistant' ? stripDesktopDirectives(heartbeat?.text ?? display.content) : display.content;
    // For extreme output, keep the complete text in normal scroll flow
    // without building tens of thousands of Markdown elements in WebView.
    const body = answer && (text.length > 262144 || (text.length > 32768 && text.split('\n').some(line => line.length > 32768)))
      ? <div className="answer-plain">{text}</div>
      : !answer && reference && text.length > 32768 ? <PagedHistoryText text={text} /> : heartbeat ? <section className="heartbeat-summary" data-notify={heartbeat.notify}>
      <header>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" />
        </svg>
        <strong>定时任务</strong>
        <span>{message.status === 'streaming' ? '正在检查' : heartbeat.notify ? '有新进展' : '静默更新'}</span>
      </header>
      {heartbeat.text && <Markdown content={heartbeat.text} hideDesktopDirectives />}
    </section> : isDiff
      ? <DiffView diff={display.content} />
      : isTool
        ? <pre><code>{display.content}</code></pre>
        : <Markdown content={display.content} hideDesktopDirectives={message.role === 'assistant'}
          renderLocalImage={message.role === 'assistant' ? renderLocalImage : undefined} />;
    return <>
      <div className={inspectable ? 'message-detail-content' : `message-bubble ${message.status === 'streaming' ? 'is-streaming' : ''}`}>
        {body}
        <AttachmentGallery message={display} onLoad={onLoadAttachment} onDownload={onDownloadAttachment} />
        {controls}
        {!inspectable && message.status === 'streaming' && <span className="typing-caret" />}
      </div>
      {(menu || (!inspectable && (isUser || message.role === 'assistant'))) &&
        <MessageCopyButton text={text}>{menu}</MessageCopyButton>}
    </>;
  };
  const content = () => reference
    ? <HistoryDetails key={JSON.stringify([message.threadId, message.turnId, message.id, reference.key])}
        message={message} reference={reference} autoLoad={answer || (inspectable && !focused)}>{renderContent}</HistoryDetails>
    : renderContent(message);

  return (
    <article data-reading-key={readingKey} className={`message-row role-${message.role} ${isProgress ? 'is-progress' : ''} ${isSubagent ? 'is-subagent' : ''} ${message.status === 'failed' ? 'is-failed' : ''}`}
      data-message-id={message.id} data-located={focused || undefined} data-sending={sending || undefined}>
      <div className="message-column">
        {inspectable ? (
          <details
            className={`message-detail-card ${message.status === 'streaming' ? 'is-streaming' : ''}`}
            open={detailsOpen}
            onToggle={(event) => setDetailsOpen(event.currentTarget.open)}
          >
            <summary>
              <ChevronRightIcon className="event-disclosure" />
              <span className="event-kind">{eventKind}</span>
              <span className="event-summary">
                {!isFileChange && author !== eventKind && <strong>{author}</strong>}
                {eventPreview && <small title={rawPreview !== eventPreview ? rawPreview || undefined : undefined}>{eventPreview}</small>}
                {agentTargets.length > 0 && (
                  <span className="message-agent-actions" aria-label="此工具调用关联的 Subagent">
                    {agentTargets.map((agent) => (
                      <button
                        className="message-agent-button"
                        key={agent.id}
                        type="button"
                        title={`打开 ${agent.label}`}
                        onClick={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          onOpenAgent?.(agent.id);
                        }}
                      >
                        <span className="message-agent-dot" aria-hidden="true" />
                        <strong>{agent.label}</strong>
                      </button>
                    ))}
                  </span>
                )}
              </span>
              <span className="message-meta">
                {duration && <span>{duration}</span>}
                {message.status === 'failed' && <span className="failed-label">失败</span>}
                <time>{displayTime(message.createdAt, message.timestampSource)}</time>
              </span>
            </summary>
            {detailsOpen && content()}
            {detailsOpen && !reference && message.detail != null && <RawEventDetails detail={message.detail} />}
            {message.status === 'streaming' && <span className="typing-caret" />}
          </details>
        ) : (
          <>
            <header className="message-label">
              <strong>{author}</strong>
              <span className="message-meta">
                <time>{displayTime(message.createdAt, message.timestampSource)}</time>
                {duration && <span>{duration}</span>}
                {message.status === 'failed' && <span className="failed-label">失败</span>}
                {deliveryLabel && <span className="message-delivery" role="status">{deliveryLabel}</span>}
              </span>
            </header>
            {content()}
            {!sending && onDiscardLocalMessage && canDiscardLocalMessage(message) &&
              <button type="button" className="secondary-button message-delete-local"
                onClick={() => onDiscardLocalMessage(message.threadId, message.id)}>删除本地消息</button>}
          </>
        )}
      </div>
    </article>
  );
}, messageBubblePropsEqual);
