import { asRecord, GatewayRequestError } from "./gateway-values.js";

const open = "<send_user_message_question_reply>";
const envelope = /^<send_user_message_question_reply>\s*([\s\S]+?)\s*<\/send_user_message_question_reply>$/;
const delegation = /^<codex_delegation>\s*<source_thread_id>([^<]+)<\/source_thread_id>\s*<input>([\s\S]*?)<\/input>\s*<\/codex_delegation>$/;
const errors = {
  question_already_answered: "这些问题已回答，没有重复发送。",
  question_expired: "问题所属轮次或题目已变化，未发送。请核对最新问题。",
  question_unverified: "暂时无法完整核对问题，未发送。已保留选择，请核对后再试。",
};
export type QuestionError = keyof typeof errors;
export const questionError = (code: QuestionError = "question_unverified") => new GatewayRequestError(code, errors[code]);
export function isQuestionError(code?: string): code is QuestionError {
  return !!code && Object.hasOwn(errors, code);
}

type Answer = { id: string; itemId: string; index: number; title: string };
export type QuestionBatch = { turnId?: string; answers: Answer[] };
export interface QuestionContext {
  turnId: string;
  items: { id: string; text: string; questions: { title?: string }[] }[];
  compactionTurnIds?: string[];
}

function answerKey(raw: unknown) {
  if (typeof raw !== "string" || Buffer.byteLength(raw) > 512) return;
  try {
    const key = JSON.parse(raw);
    if (Array.isArray(key) && key.length === 3 && key[0] === "request_user_input_async" &&
        typeof key[1] === "string" && key[1].trim() && Number.isSafeInteger(key[2]) && key[2] >= 0)
      return { id: JSON.stringify(key), itemId: key[1] as string, index: key[2] as number };
  } catch { /* Invalid wire key. */ }
}

function replies(text: string): unknown[] {
  const match = text.length <= 20000 && envelope.exec(text.trim());
  if (!match) return [];
  try {
    const rows = JSON.parse(match[1]);
    return Array.isArray(rows) ? rows : [];
  } catch { return []; }
}

export function questionBatch(text: string, turnId?: unknown): QuestionBatch | undefined {
  if (turnId === undefined && !text.trimStart().startsWith(open)) return;
  if (turnId !== undefined && (typeof turnId !== "string" || !turnId.trim() || turnId.length > 512)) throw questionError();
  const seen = new Set<string>();
  const answers = replies(text).map(raw => {
    const item = asRecord(raw);
    const key = answerKey(item?.questionItemId);
    if (!item || Object.keys(item).length !== 3 || !key || seen.has(key.id) ||
        typeof item.question !== "string" || !item.question.trim() ||
        typeof item.answer !== "string" || !item.answer.trim() || Array.from(item.answer.trim()).length > 4000) throw questionError();
    seen.add(key.id);
    return { ...key, title: item.question };
  });
  if (!answers.length) throw questionError();
  return { turnId, answers };
}

function answerTexts(item: Record<string, unknown>, threadId: string): string[] {
  if (["userMessage", "steeringUserMessage", "UserMessage"].includes(String(item.type))) {
    return [item.text, item.content, item.input].flatMap(field => Array.isArray(field)
      ? field.map(part => asRecord(part)?.text) : field).filter((value): value is string => typeof value === "string");
  }
  if (item.type !== "functionCallOutput" || item.namespace !== "codex_app" ||
      item.name !== "send_message_to_thread" || typeof item.output !== "string") return [];
  const match = delegation.exec(item.output.trim());
  if (!match || match[1] !== threadId) return [];
  return [match[2].replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'").replaceAll("&amp;", "&")];
}

function maintenance(turn: Record<string, unknown>) {
  return Array.isArray(turn.items) && turn.items.length > 0 && turn.items.every(raw => {
    const type = String(asRecord(raw)?.type ?? "").toLowerCase().replace(/[^a-z]/g, "");
    return ["contextcompaction", "compaction", "compactiontrigger"].includes(type);
  });
}

// turns are in chronological order. Never search backwards through a later
// conversation turn merely because its status is idle or the older question matches.
export function inspectQuestions(threadId: string, batch: QuestionBatch, turns: Record<string, unknown>[],
  native = false): QuestionContext | undefined {
  const answered = new Set<string>();
  for (const turn of turns) {
    if (turn.threadId && turn.threadId !== threadId) throw questionError();
    for (const raw of Array.isArray(turn.items) ? turn.items : []) {
      const item = asRecord(raw);
      if (!item) continue;
      for (const text of answerTexts(item, threadId)) for (const reply of replies(text)) {
        const key = answerKey(asRecord(reply)?.questionItemId);
        if (key) answered.add(key.id);
      }
    }
  }
  const count = batch.answers.filter(answer => answered.has(answer.id)).length;
  if (count) throw questionError(count === batch.answers.length ? "question_already_answered" : "question_unverified");
  let index = turns.length - 1;
  while (index >= 0 && maintenance(turns[index])) index--;
  const current = turns[index];
  const requested = new Set(batch.answers.map(a => a.itemId));
  const earlier = turns.slice(0, Math.max(0, index)).some(turn =>
    turn.id === batch.turnId && batch.turnId !== undefined ||
    Array.isArray(turn.items) && turn.items.some(raw => requested.has(String(asRecord(raw)?.id ?? ""))));
  if (earlier) throw questionError("question_expired");
  if (!current || typeof current.id !== "string" || !Array.isArray(current.items)) {
    if (native) return;
    throw questionError();
  }
  if (batch.turnId && current.id !== batch.turnId) {
    // History may trail a new live Desktop turn. Native still checks the
    // explicit expected id against a fresh read before issuing a single write.
    if (native) return;
    throw questionError("question_expired");
  }
  const items: QuestionContext["items"] = [];
  for (const raw of current.items) {
    const item = asRecord(raw);
    if (!item || (item.type !== "agentMessage" && item.type !== "AgentMessage") ||
        typeof item.id !== "string" || !requested.has(item.id) || !Array.isArray(item.questions) || !item.questions.length) continue;
    if (items.some(previous => previous.id === item.id)) throw questionError();
    const questions = item.questions.map(q => {
      const title = asRecord(q)?.title;
      return typeof title === "string" ? { title } : {};
    });
    items.push({ id: item.id, text: typeof item.text === "string" ? item.text : "", questions });
  }
  for (const answer of batch.answers) {
    const item = items.find(row => row.id === answer.itemId);
    if (!item && native) continue;
    const title = item?.questions[answer.index]?.title;
    if (!title) throw questionError();
    if (Array.from(title).slice(0, 128).join("").replace(/[\r\n]/g, " ") !== answer.title)
      throw questionError("question_expired");
  }
  if (!items.length) return;
  const compacted = turns.slice(index + 1).flatMap(turn => typeof turn.id === "string" ? [turn.id] : []);
  return { turnId: current.id, items, ...(compacted.length ? { compactionTurnIds: compacted } : {}) };
}

// An accepted Desktop delegation may take time to appear in history. Concurrent
// phones use different client message IDs, so reserve by question as well.
export class QuestionReceipts {
  private entries = new Map<string, { until: number; confirmed: boolean }>();

  async submit<T>(threadId: string, batch: QuestionBatch | undefined, dispatch: () => Promise<T>): Promise<T> {
    if (!batch) return dispatch();
    const now = Date.now();
    for (const [key, entry] of this.entries) if (entry.until <= now) this.entries.delete(key);
    const keys = batch.answers.map(a => JSON.stringify([threadId, a.id]));
    if (keys.some(key => this.entries.has(key))) {
      throw questionError(keys.every(key => this.entries.get(key)?.confirmed) ? "question_already_answered" : "question_unverified");
    }
    if (this.entries.size + keys.length > 2048) throw questionError();
    const entry = { until: now + 10 * 60_000, confirmed: false };
    for (const key of keys) this.entries.set(key, entry);
    try {
      const result = await dispatch();
      entry.confirmed = true;
      return result;
    } catch (error) {
      if (!(error instanceof GatewayRequestError && error.code === "submission_state_unknown") && !asRecord(error)?.outcomeUnknown) {
        for (const key of keys) if (this.entries.get(key) === entry) this.entries.delete(key);
      }
      throw error;
    }
  }
}
