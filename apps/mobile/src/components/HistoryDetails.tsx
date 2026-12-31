import { useEffect, useState, type ReactNode } from 'react';
import { loadHistoryItem, onHistoryOpened } from '../lib/historyDetail';
import { itemToMessage } from '../hooks/remote-message-items';
import { record, stringValue } from '../hooks/remote-values';
import type { RemoteMessage } from '../types/protocol';
import { PreviewImage } from './PreviewImage';
import './history-details.css';

// Only decode embedded raster images. Never resolve a path or URL from an item.
function inlineImage(value: unknown, allowBare = false): Blob | undefined {
  if (typeof value !== 'string') return;
  const prefix = /^data:image\/(?:png|jpe?g|webp|gif);base64,/i.exec(value);
  if (!prefix && !allowBare) return;
  const data = value.slice(prefix?.[0].length ?? 0);
  const type = data.startsWith('iVBORw0KGgo') ? 'image/png' : data.startsWith('/9j/') ? 'image/jpeg'
    : data.startsWith('R0lGOD') ? 'image/gif' : /^UklGR.{6}V0VCU/.test(data) ? 'image/webp' : '';
  if (!type) return;
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type });
}

export function projectHistoryItem(message: RemoteMessage, item: Record<string, unknown>) {
  const id = stringValue(item.id, item.itemId);
  if (item.type !== message.itemType || (id && id !== message.id) ||
      (item.threadId && item.threadId !== message.threadId) || (item.turnId && item.turnId !== message.turnId)) {
    throw new Error('记录已变化');
  }
  const images: Blob[] = [];
  if (message.itemType?.toLowerCase() === 'imagegeneration') {
    const image = inlineImage(item.result, true);
    if (!image) throw new Error('无法显示图片');
    return { content: '生成的图片', images: [image] };
  }
  if (message.role === 'user') {
    const parts = item.input ?? item.content;
    if (Array.isArray(parts)) for (const value of parts) {
      const part = record(value);
      if (!part || !/^(image|input_?image|image_url)$/i.test(String(part.type))) continue;
      const image = inlineImage(part.url ?? part.imageUrl ?? part.image_url ?? part.data);
      if (image) images.push(image);
    }
  }
  // Apply the same visibility rules as ordinary messages. Raw envelopes, internal
  // metadata and the full result must never enter the timeline or offline cache.
  const projected = itemToMessage(item, message.threadId, message.turnId ?? '', 0);
  if ((!projected || projected.role !== message.role) && !images.length) throw new Error('没有可显示的内容');
  return { content: projected?.content || `发送了 ${images.length} 张图片`, images, attachments: projected?.attachments };
}

export function HistoryDetails({ message, reference, autoLoad, children }: {
  message: RemoteMessage;
  reference: { key: string; bytes: number };
  autoLoad: boolean;
  children: (display: RemoteMessage, controls?: ReactNode) => ReactNode;
}) {
  const [request, setRequest] = useState(autoLoad ? 1 : 0);
  const [loaded, setLoaded] = useState<{ content: string; urls: string[]; attachments?: RemoteMessage['attachments'] }>();
  const [failed, setFailed] = useState(false);
  const { threadId } = message;
  const { key, bytes } = reference;
  const answer = message.role === 'assistant' && autoLoad;
  useEffect(() => {
    if (!answer || !failed) return;
    return onHistoryOpened(id => {
      if (id !== threadId) return;
      setFailed(false);
      setRequest(n => n + 1);
    });
  }, [threadId, failed, answer]);
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    const urls: string[] = [];
    loadHistoryItem(threadId, key, controller.signal).then(item => {
      if (controller.signal.aborted) return;
      const { content, images, attachments } = projectHistoryItem(message, item);
      for (const image of images) urls.push(URL.createObjectURL(image));
      setLoaded({ content, urls, attachments });
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => {
      controller.abort();
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }, [threadId, key, request]);

  const size = bytes < 1024 * 1024 ? Math.ceil(bytes / 1024) + ' KB' : (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  function toggle() {
    setLoaded(undefined);
    setFailed(false);
    setRequest(n => failed ? n + 1 : n ? 0 : 1);
  }
  return children(loaded && !failed
    ? { ...message, content: loaded.content, attachments: loaded.attachments ?? message.attachments }
    : message,
    <div className="history-details">
      {failed ? <span role="status">未能载入，请重试或重新打开对话。</span>
        : loaded ? loaded.urls.map((url, i) => <figure key={url} className="message-attachment message-image-attachment">
          <PreviewImage src={url} alt={`图片 ${i + 1}`} onError={() => setFailed(true)} />
        </figure>) : request ? <span role="status">正在加载 · {size}</span> : null}
      {(failed || (!answer && (!loaded || !autoLoad))) && <button type="button" className="dock-link" onClick={toggle}>
        {failed ? '重试' : loaded ? '收起全文' : request ? '取消加载' : '加载完整内容 · ' + size}
      </button>}
    </div>);
}

// Bound the number of text nodes and lines laid out by the WebView at once.
export function PagedHistoryText({ text }: { text: string }) {
  const [page, setPage] = useState(0);
  const count = Math.ceil(text.length / 32768);
  const boundary = (n: number) => {
    const offset = n * 32768;
    return /[\uDC00-\uDFFF]/.test(text.charAt(offset)) ? offset + 1 : offset;
  };
  return <div className="history-details">
    <pre key={page}><code>{text.slice(boundary(page), boundary(page + 1))}</code></pre>
    <div className="history-page">
      <button type="button" className="dock-link" disabled={!page} onClick={() => setPage(page - 1)}>上一段</button>
      <small aria-live="polite">{page + 1} / {count}</small>
      <button type="button" className="dock-link" disabled={page + 1 >= count} onClick={() => setPage(page + 1)}>下一段</button>
    </div>
  </div>;
}
