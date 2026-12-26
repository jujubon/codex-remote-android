import type { ApprovalDecision, ApprovalRequest, PermissionMode } from '../types/protocol';
import { AlertIcon } from './Icons';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { answerScrollDelta, canPinAnswer } from '../lib/answerLayout';
import { questionKey, type AsyncQuestion } from '../lib/asyncQuestions';
import type { AnswerQuestions, QuestionOutcomes } from '../lib/questionReplies';
import './async-questions.css';

function stringDecision(decision: ApprovalDecision): string | null {
  return typeof decision === 'string' ? decision : null;
}

function AnswerFooter({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const footer = ref.current;
    const list = footer?.closest<HTMLElement>('.conversation-attention');
    if (!footer || !list) return;
    const viewport = window.visualViewport;
    let frame = 0;
    const measure = () => {
      const active = document.activeElement;
      const editing = active instanceof HTMLInputElement && list.contains(active);
      const bounds = list.getBoundingClientRect();
      const start = Math.max(bounds.top, viewport?.offsetTop ?? 0);
      const end = Math.min(bounds.bottom, (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight));
      footer.toggleAttribute('data-pinned', canPinAnswer(end - start, footer.offsetHeight, editing));
      if (!editing || !footer.parentElement?.contains(active)) return;
      const field = active.getBoundingClientRect();
      list.scrollTop += answerScrollDelta(field.top, field.bottom, start + 8, end - 8);
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    measure();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : undefined;
    observer?.observe(list);
    observer?.observe(footer);
    viewport?.addEventListener('resize', schedule);
    list.addEventListener('focusin', schedule);
    list.addEventListener('focusout', schedule);
    return () => {
      observer?.disconnect();
      cancelAnimationFrame(frame);
      viewport?.removeEventListener('resize', schedule);
      list.removeEventListener('focusin', schedule);
      list.removeEventListener('focusout', schedule);
    };
  }, []);
  return <div ref={ref} className="answer-submit">{children}</div>;
}

export function AsyncQuestionCard({ questions, disabled, outcomes, onAnswer }: {
  questions: AsyncQuestion[];
  disabled: boolean;
  outcomes: QuestionOutcomes;
  onAnswer: AnswerQuestions;
}) {
  const [choices, setChoices] = useState<Record<string, { answer: string; custom: boolean }>>({});
  const fields = questions.map(question => {
    const key = questionKey(question);
    const result = outcomes.get(key);
    const selection = choices[key] ?? result;
    return { question, key, answer: selection?.answer ?? '', custom: !!selection?.custom, state: result?.state };
  });
  const sending = fields.some(item => item.state === 'sending');
  const checking = fields.some(item => item.state === 'checking');
  const checkFirst = fields.some(item => item.state === 'unverified');
  const verified = fields.some(item => item.state === 'retry');
  const busy = disabled || sending || checking;
  const complete = fields.every(item => item.answer.trim());
  const choose = (key: string, answer: string, custom: boolean) => {
    setChoices(current => ({ ...current, [key]: { answer, custom } }));
  };
  return (
    <form className="approval-card new-thread-form async-question" onSubmit={event => {
      event.preventDefault();
      if (busy || !complete) return;
      onAnswer(questions, Object.fromEntries(fields.map(item => [item.question.id, item.answer])),
        Object.fromEntries(fields.map(item => [item.question.id, item.custom])), checkFirst);
    }}>
      {fields.map(({ question, key, answer, custom }, questionIndex) => (
        <div className="async-question-fields" key={key}>
          <h3>{questions.length > 1 && `${questionIndex + 1}. `}{question.title}</h3>
          {question.options.length > 3 && <small className="answer-option-count">共 {question.options.length} 项，可上下滑动查看</small>}
          {question.options.map((option, index) => (
            <button key={index} type="button" className="secondary-button" aria-pressed={!custom && option === answer}
              disabled={busy} onClick={() => choose(key, option, false)}>{option}</button>
          ))}
          <input aria-label={`自行撰写答复 · ${question.title}`} value={custom ? answer : ''}
            onChange={event => choose(key, event.target.value, true)}
            placeholder="自行撰写答复…" disabled={busy} maxLength={4000} />
        </div>
      ))}
      <AnswerFooter>
        {!sending && <small role="status">{checking ? '正在读取原问题，未重新提交。'
          : checkFirst ? '暂未同步到原问题，已保留选择。请重新核对。'
          : verified ? '原问题仍在等待回答，已保留选择。' : ''}</small>}
        <button className="primary-button" type="submit" disabled={!complete || busy}>
          {sending ? '正在提交' : checking ? '正在核对' : checkFirst ? '重新核对' : verified ? '重试提交' : '提交回答'}
        </button>
      </AnswerFooter>
    </form>
  );
}

export function ApprovalCard({ approval, permissionMode, onResolve }: { approval: ApprovalRequest; permissionMode: PermissionMode; onResolve: (approvalId: string, decision: ApprovalDecision) => void }) {
  const antigravity = approval.method === 'antigravity/permission';
  const [answers, setAnswers] = useState<Record<string, string>>({});
  if (approval.method === 'item/tool/requestUserInput') {
    const questions = approval.questions ?? [];
    return <form className="approval-card new-thread-form async-question" onSubmit={event => { event.preventDefault(); onResolve(approval.id, { kind: 'answerQuestions', answers }); }}>
      <h3>{approval.title}</h3>
      {questions.map(q => <div key={q.id} className="async-question-fields">
        {q.options.length > 3 && <small className="answer-option-count">共 {q.options.length} 项，可上下滑动查看</small>}
        <label><span>{q.question}</span><input required type={q.secret ? 'password' : 'text'} value={answers[q.id] ?? ''} onChange={event => setAnswers({ ...answers, [q.id]: event.target.value })} /></label>
        {q.options.map(option => <button className="secondary-button" type="button" key={option} aria-pressed={answers[q.id] === option} onClick={() => setAnswers({ ...answers, [q.id]: option })}>{option}</button>)}
      </div>)}
      {questions.length ? <AnswerFooter><button className="primary-button" type="submit">提交回答</button></AnswerFooter> : <p>请在电脑端查看此问题。</p>}
    </form>;
  }
  const findString = (value: string) => approval.availableDecisions.find((decision) => stringDecision(decision) === value);
  const execpolicy = approval.availableDecisions.find((decision) => typeof decision === 'object' && decision.kind === 'acceptWithExecpolicyAmendment');
  const networkPolicy = approval.availableDecisions.find((decision) => typeof decision === 'object' && decision.kind === 'applyNetworkPolicyAmendment');
  const decline = findString('decline');
  const cancel = findString('cancel');
  const accept = findString('accept');
  const acceptForSession = findString('acceptForSession');

  return (
    <article className="approval-card">
      <div className="approval-heading">
        <span className="approval-icon"><AlertIcon /></span>
        <div><p>需要批准</p><h3>{approval.title}</h3></div>
      </div>
      <p className="approval-source">{antigravity ? 'Antigravity' : <>来源：<code>{approval.method}</code></>}</p>
      {!antigravity && permissionMode === 'full-access' && <p className="approval-mode-note">当前任务已选择完全访问。切换前已经产生的审批不会自动撤销；若这是切换后新产生的请求，请保留下方来源用于排查。</p>}
      {approval.description && <p className="approval-description">{approval.description}</p>}
      {approval.command && <pre className="approval-command"><code>{approval.command}</code></pre>}
      {approval.cwd && <p className="approval-cwd">目录：{approval.cwd}</p>}
      <div className="approval-actions">
        {decline && <button className="deny-button" type="button" onClick={() => onResolve(approval.id, decline)}>拒绝</button>}
        {!decline && cancel && <button className="deny-button" type="button" onClick={() => onResolve(approval.id, cancel)}>取消</button>}
        {accept && <button className="once-button" type="button" onClick={() => onResolve(approval.id, accept)}>本次允许</button>}
        {execpolicy && <button className="once-button" type="button" onClick={() => onResolve(approval.id, execpolicy)}>允许同类命令</button>}
        {networkPolicy && <button className="once-button" type="button" onClick={() => onResolve(approval.id, networkPolicy)}>应用网络规则</button>}
        {acceptForSession && <button className="approve-button" type="button" onClick={() => onResolve(approval.id, acceptForSession)}>会话内允许</button>}
      </div>
    </article>
  );
}
