import { createRequestId, type RemoteMessage } from '../types/protocol';
import { asyncQuestionDetail, confirmedAnswer, questionGroups, questionKey, type AsyncQuestion } from './asyncQuestions';

export type QuestionState = 'sending' | 'checking' | 'retry' | 'unverified' | 'expired' | 'answered';
export interface QuestionOutcome { state: QuestionState; answer?: string; custom?: boolean }
export type QuestionOutcomes = ReadonlyMap<string, QuestionOutcome>;
export type QuestionChoices = Record<string, string>;
export type AnswerQuestions = (group: AsyncQuestion[], answers: QuestionChoices, custom: Record<string, boolean>, checkOnly?: boolean) => void;
export const closedQuestion = (state?: QuestionState) => state === 'answered' || state === 'expired';
type Attempt = {
  threadId: string; group: AsyncQuestion[]; answers: QuestionChoices; custom: Record<string, boolean>;
  code?: string; timer?: ReturnType<typeof setTimeout>;
};

// Missing history, including an empty snapshot during reconnect, does not prove expiry.
// A later answer turn is valid evidence only when it contains this exact question ID.
export function inspectQuestions(group: AsyncQuestion[], messages: RemoteMessage[], currentTurnId?: string): QuestionState[] {
  const threadId = group[0]?.threadId;
  const items = messages.filter(item => item.threadId === threadId);
  const open = questionGroups(items).flat();
  const confirmed = new Set(items.filter(confirmedAnswer).flatMap(item => item.asyncAnswerIds!));
  return group.map(question => {
    if (question.threadId !== threadId) return 'unverified';
    const match = open.find(item => questionKey(item) === questionKey(question));
    if (!match && confirmed.has(question.id)) return 'answered';
    if (!match) {
      const replacement = open.find(item => item.id === question.id);
      return replacement && replacement.turnId && question.turnId ? 'expired' : 'unverified';
    }
    if (question.turnId && currentTurnId && currentTurnId !== question.turnId) return 'expired';
    return 'retry';
  });
}

// A separate compaction-only turn may be appended while a question is pending.
// Never infer expiry from a truncated page that is missing the original question.
export function latestQuestionTurn(threadId: string, turns: unknown[]): string | undefined {
  for (let index = turns.length - 1; index >= 0; index--) {
    const turn = turns[index] as { id?: unknown; threadId?: unknown; items?: unknown } | null;
    if (!turn || typeof turn.id !== 'string' || turn.threadId && turn.threadId !== threadId) return;
    if (Array.isArray(turn.items) && turn.items.length && turn.items.every(item =>
      ['contextcompaction', 'compaction', 'compactiontrigger'].includes(String(item?.type).toLowerCase().replace(/[^a-z]/g, '')))) continue;
    return turn.id;
  }
}

export function openQuestionGroups(messages: RemoteMessage[], outcomes: QuestionOutcomes) {
  return questionGroups(messages).map(group => group.filter(item => !closedQuestion(outcomes.get(questionKey(item))?.state)))
    .filter(group => group.length);
}

// All choices stay in memory. Only the explicit submit handler may send turn.start.
export class QuestionReplies {
  private outcomes = new Map<string, QuestionOutcome>();
  private submissions = new Map<string, Attempt>();
  private checks = new Map<string, Attempt>();
  private deferred = new Set<Attempt>();
  constructor(private readonly publish: (next: QuestionOutcomes) => void,
    private readonly refresh: (threadId: string, requestId: string) => boolean) {}

  private update(attempt: Attempt, states: QuestionState | QuestionState[]) {
    const next = new Map(this.outcomes);
    attempt.group.forEach((question, index) => {
      const key = questionKey(question);
      const state = Array.isArray(states) ? states[index]! : states;
      next.set(key, closedQuestion(state) ? { state }
        : { state, answer: attempt.answers[question.id], custom: attempt.custom[question.id] });
    });
    this.outcomes = next;
    this.publish(next);
  }

  // Use only one ordered page from the computer. A newer user turn on that
  // same page proves that an old unanswered card is historical. Neither a
  // cache merge, compaction nor the absence of a question proves that.
  observeHistory(threadId: string, messages: RemoteMessage[]) {
    const realTurn = (message: RemoteMessage) => message.threadId === threadId && !!message.turnId
      && !/^turn_\d+$/.test(message.turnId) && !message.id.startsWith('local_');
    let later = messages.length - 1;
    for (; later > 0; later--) {
      const message = messages[later]!;
      if (realTurn(message) && message.role === 'user' && message.status === 'complete'
          && message.itemType?.toLowerCase() === 'usermessage' && !message.asyncAnswerIds?.length) break;
    }
    if (later < 1 || !messages.some(message => asyncQuestionDetail(message))) return;
    const previousTurns = new Set(messages.slice(0, later).filter(realTurn).map(message => message.turnId));
    previousTurns.delete(messages[later]!.turnId);
    if (!previousTurns.size) return;
    let next: Map<string, QuestionOutcome> | undefined;
    for (const group of questionGroups(messages)) {
      for (const item of group) {
        if (item.threadId !== threadId || !previousTurns.has(item.turnId)) continue;
        const key = questionKey(item);
        if (this.outcomes.has(key)) continue;
        next ??= new Map(this.outcomes);
        next.set(key, { state: 'expired' });
      }
    }
    if (next) {
      this.outcomes = next;
      this.publish(next);
    }
  }

  begin(threadId: string, group: AsyncQuestion[], answers: QuestionChoices, custom: Record<string, boolean>,
    messages: RemoteMessage[], currentTurnId?: string, checkOnly = false) {
    if (!group.length || !group[0]?.itemId || group.some(question =>
      question.threadId !== threadId || question.turnId !== group[0]!.turnId || question.itemId !== group[0]!.itemId
      || !answers[question.id]?.trim() || ['sending', 'checking', 'expired', 'answered'].includes(this.outcomes.get(questionKey(question))?.state ?? ''))) return;
    const attempt: Attempt = { threadId, group, answers, custom };
    for (const old of this.deferred) {
      if (old.threadId === threadId && old.group.some(previous => group.some(question => questionKey(question) === questionKey(previous))))
        this.deferred.delete(old);
    }
    const states = inspectQuestions(group, messages, currentTurnId);
    if (states.some(state => state !== 'retry') || checkOnly) {
      if (states.every(closedQuestion)) this.update(attempt, states);
      else this.check(attempt);
      return;
    }
    const requestId = createRequestId('answer');
    this.submissions.set(requestId, attempt);
    this.update(attempt, 'sending');
    return requestId;
  }

  matches(requestId: string, threadId: string) {
    return this.submissions.get(requestId)?.threadId === threadId;
  }

  reject(requestId: string, threadId: string | undefined, code: string) {
    const attempt = this.submissions.get(requestId);
    if (attempt && (!threadId || attempt.threadId === threadId)) attempt.code = code;
  }

  finish(requestId: string, accepted: boolean) {
    const attempt = this.submissions.get(requestId);
    if (!attempt) return;
    this.submissions.delete(requestId);
    if (accepted) this.update(attempt, 'answered');
    else if (attempt.code === 'question_already_answered' || attempt.code === 'question_expired') {
      this.update(attempt, attempt.code === 'question_already_answered' ? 'answered' : 'expired');
      this.check(attempt, true);
    } else this.check(attempt);
  }

  private check(attempt: Attempt, settled = false) {
    const id = createRequestId('question-check');
    this.checks.set(id, attempt);
    if (!settled) this.update(attempt, 'checking');
    attempt.timer = setTimeout(() => this.checked(id), 12_000);
    if (!this.refresh(attempt.threadId, id)) this.checked(id);
  }

  checked(id: string, threadId?: string, messages?: RemoteMessage[], currentTurnId?: string): boolean {
    const attempt = this.checks.get(id);
    if (!attempt || (threadId && threadId !== attempt.threadId)) return false;
    this.checks.delete(id);
    clearTimeout(attempt.timer);
    if (attempt.code !== 'question_already_answered' && attempt.code !== 'question_expired') {
      const states = inspectQuestions(attempt.group, messages ?? [], currentTurnId);
      if (states.includes('unverified')) this.deferred.add(attempt);
      this.update(attempt, states);
    }
    return true;
  }

  disconnect() {
    for (const id of this.checks.keys()) this.checked(id);
  }

  resume(threadId: string) {
    for (const attempt of [...this.deferred]) {
      if (threadId !== attempt.threadId) continue;
      this.deferred.delete(attempt);
      const group = attempt.group.filter(item => this.outcomes.get(questionKey(item))?.state === 'unverified');
      if (group.length) this.check({ ...attempt, group });
    }
  }

  reset() {
    for (const item of this.checks.values()) clearTimeout(item.timer);
    this.submissions.clear();
    this.checks.clear();
    this.deferred.clear();
    this.outcomes = new Map();
    this.publish(this.outcomes);
  }
}
