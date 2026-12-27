import { useCallback, useEffect, useRef, useState } from 'react';

interface Change { id: string; threadId: string; model?: string; effort?: string }

// Never apply a requested model optimistically. An unanswered request can be checked
// in the thread after reopening it, but is never dispatched a second time here.
export function useModelReceipt() {
  const pending = useRef<Change | null>(null);
  const [current, setCurrent] = useState<Change>();
  const [problem, report] = useState<{ threadId: string; text: string }>();
  const track = useCallback((change: Change) => {
    pending.current = change;
    setCurrent(change);
    report(undefined);
  }, []);
  const settle = useCallback((text?: string) => {
    const change = pending.current;
    pending.current = null;
    setCurrent(undefined);
    if (change && text) report({ threadId: change.threadId, text });
  }, []);
  const clearProblem = useCallback((threadId?: string) =>
    report(old => !threadId || old?.threadId === threadId ? undefined : old), []);
  useEffect(() => {
    if (!current) return;
    const timer = window.setTimeout(() => {
      if (pending.current === current) settle('未收到模型设置回执，重新打开此对话核对后再选择。');
    }, 30_000);
    return () => window.clearTimeout(timer);
  }, [current, settle]);
  return { pending, current, track, settle, problem, report, clearProblem };
}
