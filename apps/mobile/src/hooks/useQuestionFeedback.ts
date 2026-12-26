import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { questionKey } from '../lib/asyncQuestions';
import type { AnswerQuestions, QuestionOutcomes } from '../lib/questionReplies';

// An expiry is a lasting result, but its notice belongs only to the submitter's
// current visit. A snapshot, automatic recheck or remount must not replay it.
export function useQuestionFeedback(activeThread: string | undefined, outcomes: QuestionOutcomes, submit: AnswerQuestions) {
  const pending = useRef(new Set<string>());
  const [notice, setNotice] = useState<string>();

  useLayoutEffect(() => {
    pending.current.clear();
    setNotice(undefined);
  }, [activeThread]);

  useEffect(() => {
    for (const key of pending.current) {
      const state = outcomes.get(key)?.state;
      if (state === 'sending' || state === 'checking') continue;
      pending.current.delete(key);
      if (state === 'expired') setNotice(key);
    }
  }, [outcomes]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(undefined), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const answer: AnswerQuestions = (group, answers, custom, checkOnly) => {
    if (!activeThread || group.some(question => question.threadId !== activeThread)) return;
    setNotice(undefined);
    for (const question of group) pending.current.add(questionKey(question));
    submit(group, answers, custom, checkOnly);
  };
  return { answer, showExpiry: !!notice, dismissExpiry: () => setNotice(undefined) };
}
