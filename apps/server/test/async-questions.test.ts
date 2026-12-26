import { describe, expect, it, vi } from "vitest";
import { inspectQuestions, questionBatch, QuestionReceipts } from "../src/async-questions.js";
import { GatewayRequestError } from "../src/gateway-values.js";

const card = { type: "agentMessage", id: "ask", questions: [{ title: "Yes?" }, { title: "Other" }] };
const original = { id: "turn", threadId: "chat", items: [card] };
const answer = (index = 0) => ({ questionItemId: JSON.stringify(["request_user_input_async", "ask", index]),
  question: index ? "Other" : "Yes?", answer: "ok" });
const encode = (...rows: unknown[]) => "<send_user_message_question_reply>\n" + JSON.stringify(rows) + "\n</send_user_message_question_reply>";
const single = questionBatch(encode(answer()), "turn")!;
const batch = questionBatch(encode(answer(), answer(1)), "turn")!;

describe("async reply evidence", () => {
  it("validates the reserved envelope and refuses duplicate or forged IDs", () => {
    expect(questionBatch("normal")).toBeUndefined();
    for (const text of ["normal", encode(answer(), answer()), encode({ ...answer(), answer: "" }),
      encode({ ...answer(), questionItemId: "[1,2,3]" }), encode(answer()) + " trailing"])
      expect(() => questionBatch(text, "turn")).toThrow(expect.objectContaining({ code: "question_unverified" }));
  });
  it("only skips pure compaction turns, never a later conversation, even idle", () => {
    const compact = { id: "compact", items: [{ type: "context_compaction" }] };
    expect(inspectQuestions("chat", single, [original, compact])).toMatchObject({ turnId: "turn", compactionTurnIds: ["compact"] });
    for (const items of [[...compact.items, { type: "userMessage" }], [{ type: "agentMessage" }], []]) {
      expect(() => inspectQuestions("chat", single, [original, { id: "new", status: "completed", items }], true))
        .toThrow(expect.objectContaining({ code: "question_expired" }));
    }
    expect(() => inspectQuestions("other", single, [original])).toThrow();
  });
  it("recognizes only same-thread delegated answers even in a subsequent turn", () => {
    const output = (source: string) => ({ type: "functionCallOutput", name: "send_message_to_thread", namespace: "codex_app",
      output: "<codex_delegation><source_thread_id>" + source + "</source_thread_id><input>" +
        encode(answer()).replaceAll("<", "&lt;").replaceAll(">", "&gt;") + "</input></codex_delegation>" });
    const context = [{ ...original, items: [card, output("other")] }];
    expect(inspectQuestions("chat", single, context)?.turnId).toBe("turn");
    const turns = [...context, { id: "ack", items: [output("chat")] }];
    expect(() => inspectQuestions("chat", single, turns)).toThrow(expect.objectContaining({ code: "question_already_answered" }));
    expect(() => inspectQuestions("chat", batch, turns)).toThrow(expect.objectContaining({ code: "question_unverified" }));
  });
  it("suppresses simultaneous and overlapping submissions before Desktop history has caught up", async () => {
    const receipts = new QuestionReceipts();
    const dispatch = vi.fn(async () => "ok");
    const first = receipts.submit("chat", single, dispatch);
    await expect(receipts.submit("chat", batch, dispatch)).rejects.toMatchObject({ code: "question_unverified" });
    expect(await first).toBe("ok");
    await expect(receipts.submit("chat", single, dispatch)).rejects.toMatchObject({ code: "question_already_answered" });
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
  it("does not retry unknown writes, but permits an explicit retry after a verified rejection", async () => {
    const receipts = new QuestionReceipts();
    const dispatch = vi.fn().mockRejectedValueOnce(new GatewayRequestError("question_unverified", "missing"))
      .mockRejectedValueOnce(new GatewayRequestError("submission_state_unknown", "unknown"));
    await expect(receipts.submit("chat", batch, dispatch)).rejects.toThrow("missing");
    await expect(receipts.submit("chat", batch, dispatch)).rejects.toThrow("unknown");
    await expect(receipts.submit("chat", batch, dispatch)).rejects.toMatchObject({ code: "question_unverified" });
    expect(dispatch).toHaveBeenCalledTimes(2);
  });
});
