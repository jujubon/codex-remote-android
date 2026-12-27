import { useEffect, useRef, useState } from 'react';
import { privateJournal, supportsPrivateNotes } from '../lib/privateNotes';

export async function mailDraftId(identity: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

// The reader remounts per mailbox and message. Keep uncommitted text visible on
// local write errors, and never substitute a draft when the owner is unknown.
export function useMailDraft(scope?: string, identity?: string) {
  const enabled = !!scope && !!identity && supportsPrivateNotes();
  const [ready, setReady] = useState(!enabled);
  const [text, setText] = useState<string>();
  const [saved, setSaved] = useState<string>();
  const [state, setState] = useState('');
  const pending = useRef<(() => void) | undefined>(undefined);
  const id = useRef('');
  const serial = useRef(Promise.resolve());
  useEffect(() => {
    if (!enabled || !identity || !scope) return;
    let live = true;
    void mailDraftId(identity).then(async key => {
      const result = await privateJournal.mailDraft({ scope, id: key, operation: 'read' });
      if (!live) return;
      id.current = key;
      if (result.text) {
        setText(result.text);
        setSaved(result.text);
        setState('已恢复本机草稿，尚未发送。');
      }
    }).catch(() => { if (live) setState('无法读取本机草稿，本次请复制保留。'); })
      .finally(() => { if (live) setReady(true); });
    return () => { live = false; };
  }, [scope, enabled, identity]);
  useEffect(() => {
    const flush = () => { if (document.hidden) pending.current?.(); };
    document.addEventListener('visibilitychange', flush);
    return () => {
      document.removeEventListener('visibilitychange', flush);
      pending.current?.();
    };
  }, []);
  function edit(value: string | undefined) {
    setText(value);
    if (!scope || !id.current) return;
    const key = id.current;
    pending.current = undefined;
    setState('正在暂存…');
    const flush = () => {
      if (pending.current !== flush) return;
      pending.current = undefined;
      serial.current = serial.current.then(async () => {
        try {
          await privateJournal.mailDraft({ scope, id: key, operation: value ? 'write' : 'discard', text: value });
          setSaved(value);
          setState(value ? '已加密暂存到本机，尚未发送。' : '已清除本机草稿。');
        } catch {
          setState(value ? '暂存失败，请复制草稿后再离开。' : '未能清除本机草稿，请重试。');
        }
      });
    };
    pending.current = flush;
    if (value === undefined) flush();
    else window.setTimeout(flush, 500);
  }
  return { text, saved, state, edit, ready };
}
