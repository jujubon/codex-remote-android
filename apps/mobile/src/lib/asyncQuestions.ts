import type { RemoteMessage } from '../types/protocol';

const replyOpen = '<send_user_message_question_reply>';
const replyClose = '</send_user_message_question_reply>';

export interface AsyncQuestion {
  id: string;
  title: string;
  options: string[];
}

export function encodeAsyncAnswer(question: AsyncQuestion, answer: string): string {
  return encodeAsyncAnswers([question], { [question.id]: answer });
}

export function encodeAsyncAnswers(questions: AsyncQuestion[], answers: Record<string, string>): string {
  const payload = questions.map(question => ({
    questionItemId: question.id,
    question: Array.from(question.title).slice(0, 128).join('').replace(/[\r\n]/g, ' '),
    answer: answers[question.id]?.trim(),
  }));
  return `${replyOpen}\n${JSON.stringify(payload)}\n${replyClose}`;
}

export function describeAsyncAnswer(text: string): { text: string; ids: string[] } | undefined {
  text = text.trim();
  if (!text.startsWith(replyOpen) || !text.endsWith(replyClose)) return;
  try {
    const value: unknown = JSON.parse(text.slice(replyOpen.length, -replyClose.length));
    const replies = Array.isArray(value) ? value : [value];
    if (replies.length === 0 || !replies.every(item =>
      item && typeof item.questionItemId === 'string' && typeof item.question === 'string' && typeof item.answer === 'string')) return;
    return { text: replies.map(item => item.answer).join('\n\n'), ids: replies.map(item => item.questionItemId) };
  } catch { return; }
}

// Desktop embeds a same-thread answer in the result of its delegation tool.
export function delegatedAsyncAnswer(item: Record<string, unknown>, threadId: string) {
  if (item.type !== 'functionCallOutput' || item.namespace !== 'codex_app'
    || item.name !== 'send_message_to_thread' || typeof item.output !== 'string') return;
  const envelope = /^<codex_delegation>\s*<source_thread_id>([^<]+)<\/source_thread_id>\s*<input>([\s\S]*?)<\/input>\s*<\/codex_delegation>$/.exec(item.output.trim());
  if (!threadId || envelope?.[1] !== threadId || !envelope[2]) return;
  const input = envelope[2].replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'").replaceAll('&amp;', '&');
  return describeAsyncAnswer(input);
}

export function asyncQuestionDetail(message: RemoteMessage | undefined) {
  if (message?.role !== 'assistant') return;
  const item = message.detail as { id?: unknown; questions?: unknown } | undefined;
  if (typeof item?.id === 'string' && Array.isArray(item.questions) && item.questions.length) {
    return { id: item.id, questions: item.questions };
  }
}

export function isAsyncQuestionTranscript(message: RemoteMessage): boolean {
  if (message.status !== 'complete' || message.attachments?.length) return false;
  const item = asyncQuestionDetail(message);
  if (!item) return false;
  // The question item carries a text rendering for clients that have no question UI.
  // Only suppress that exact rendering, keeping prose that accompanies a question.
  const blocks = item.questions.map(question => {
    if (!question || typeof question.title !== 'string' || !question.title.trim()) return null;
    const options = optionLabels(question.options);
    return [question.title, ...options.map(option => `- ${option}`)].join('\n');
  });
  const normalize = (text: string) => text.replace(/\r\n/g, '\n').split('\n').map(line => line.trim()).filter(Boolean).join('\n');
  return blocks.every(block => block !== null) && normalize(message.content) === normalize(blocks.join('\n'));
}

export function optionLabels(options: unknown): string[] {
  if (!Array.isArray(options)) return [];
  return options.map(option => typeof option === 'string' ? option : option?.label)
    .filter((label): label is string => typeof label === 'string' && !!label.trim());
}

export function questionGroups(messages: RemoteMessage[]): AsyncQuestion[][] {
  const answered = new Set(messages.flatMap(message => message.role === 'user' && message.status === 'complete'
    && (!message.id.startsWith('local_') || message.deliveryAcknowledged === true) ? message.asyncAnswerIds ?? [] : []));
  const groups = new Map<string, Map<string, AsyncQuestion>>();
  for (const message of messages) {
    if (message.status !== 'complete') continue;
    const item = asyncQuestionDetail(message);
    if (!item) continue;
    item.questions.forEach((question, index) => {
      const id = JSON.stringify(['request_user_input_async', item.id, index]);
      if (!question || typeof question.title !== 'string' || !question.title.trim() || answered.has(id)
          || new TextEncoder().encode(id).length > 512) return;
      const options = optionLabels(question.options);
      const group = groups.get(item.id) ?? new Map<string, AsyncQuestion>();
      group.set(id, { id, title: question.title, options });
      groups.set(item.id, group);
    });
  }
  return Array.from(groups.values(), group => [...group.values()]);
}

export function pendingAsyncQuestions(messages: RemoteMessage[]): AsyncQuestion[] {
  return questionGroups(messages).flat();
}

export function pendingTranscript(message: RemoteMessage, pending: ReadonlySet<string>): boolean {
  const item = asyncQuestionDetail(message);
  return !!item && item.questions.some((_, index) =>
    pending.has(JSON.stringify(['request_user_input_async', item.id, index]))) && isAsyncQuestionTranscript(message);
}
