import { useEffect, useState } from 'react';
import { writePhoneClipboard } from '../lib/deviceTools';
import { CheckIcon, CopyIcon } from './Icons';

export function MessageCopyButton({ text }: { text: string }) {
  const [feedback, setFeedback] = useState<{ copied: boolean }>();
  useEffect(() => {
    if (!feedback) return;
    const reset = window.setTimeout(() => setFeedback(undefined), 2500);
    return () => window.clearTimeout(reset);
  }, [feedback]);

  if (!text.trim()) return null;

  async function copy() {
    try {
      await writePhoneClipboard(text);
      setFeedback({ copied: true });
    } catch {
      setFeedback({ copied: false });
    }
  }

  return <div className="message-copy-action">
    <button type="button" className="nav-icon-button message-copy-button" aria-label="复制消息" title="复制消息"
      data-copied={feedback?.copied || undefined} onClick={copy}>
      {feedback?.copied ? <CheckIcon /> : <CopyIcon />}
    </button>
    <span role="status">{feedback && (feedback.copied ? '已复制' : '复制失败，请长按正文复制')}</span>
  </div>;
}
