import { type ApprovalRequest, type WireApprovalRequest, type ApprovalDecision, type ClientMessage } from '../types/protocol';
import { record } from './remote-values';
import { optionLabels } from '../lib/asyncQuestions';

export function staleApprovalWireIds(
  current: Array<Pick<ApprovalRequest, 'wireId'>>,
  next: Array<Pick<ApprovalRequest, 'wireId'>>,
): Array<number | string> {
  const activeIds = new Set(next.map((approval) => approval.wireId));
  return current
    .filter((approval) => !activeIds.has(approval.wireId))
    .map((approval) => approval.wireId);
}

// A button from the previous turn must not resolve a reused request ID.
export function approvalResponse(pending: readonly ApprovalRequest[], id: string, decision: ApprovalDecision,
  requestId: string): Extract<ClientMessage, { type: 'approval.resolve' }> | undefined {
  const approval = pending.find(candidate => candidate.id === id);
  if (!approval) return;
  const { threadId, turnId, itemId, method } = approval;
  return { type: 'approval.resolve', requestId, approvalRequestId: approval.wireId,
    scope: { threadId, turnId, itemId, method }, decision };
}

export function normalizeApproval(approval: WireApprovalRequest): ApprovalRequest {
  const questions = record(approval.raw)?.questions;
  return {
    questions: Array.isArray(questions) ? questions.flatMap(value => {
      const q = record(value);
      const title = q?.question ?? q?.title;
      if (!q || typeof q.id !== 'string' || typeof title !== 'string') return [];
      return [{ id: q.id, question: title, secret: q.isSecret === true, options: optionLabels(q.options) }];
    }) : undefined,
    id: JSON.stringify([approval.requestId, approval.threadId, approval.turnId, approval.itemId, approval.method]),
    itemId: approval.itemId,
    wireId: approval.requestId,
    threadId: approval.threadId,
    turnId: approval.turnId,
    title: approval.title,
    method: approval.method,
    description: approval.detail ?? approval.reason,
    command: approval.command,
    cwd: approval.cwd,
    availableDecisions: approval.availableDecisions,
    createdAt: Date.now(),
  };
}
