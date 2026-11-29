import { type ApprovalRequest, type WireApprovalRequest } from '../types/protocol';
import { record } from './remote-values';

export function staleApprovalWireIds(
  current: Array<Pick<ApprovalRequest, 'wireId'>>,
  next: Array<Pick<ApprovalRequest, 'wireId'>>,
): Array<number | string> {
  const activeIds = new Set(next.map((approval) => String(approval.wireId)));
  return current
    .filter((approval) => !activeIds.has(String(approval.wireId)))
    .map((approval) => approval.wireId);
}

export function normalizeApproval(approval: WireApprovalRequest): ApprovalRequest {
  const questions = record(approval.raw)?.questions;
  return {
    questions: Array.isArray(questions) ? questions.flatMap(value => {
      const q = record(value);
      if (!q || typeof q.id !== 'string' || typeof q.question !== 'string') return [];
      const options = Array.isArray(q.options) ? q.options.flatMap(o => typeof record(o)?.label === 'string' ? [String(record(o)!.label)] : []) : [];
      return [{ id: q.id, question: q.question, secret: q.isSecret === true, options }];
    }) : undefined,
    id: String(approval.requestId),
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
