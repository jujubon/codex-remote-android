import { type ApprovalDecision, type ApprovalRequest } from '@codex-mobile/protocol';
import { asRecord } from './gateway-values.js';

export interface RpcEnvelope {
  id: number | string;
  method: string;
  params?: Record<string, unknown>;
}

export function sameApprovalScope(current: ApprovalRequest | undefined,
  expected: Pick<ApprovalRequest, 'threadId' | 'turnId' | 'itemId' | 'method'>): boolean {
  return Boolean(current && expected && current.method === expected.method && current.threadId === expected.threadId
    && current.turnId === expected.turnId && current.itemId === expected.itemId);
}

// Keep the wire format for numeric desktop IDs; escape strings that could collide.
export function desktopApprovalKey(id: string | number): string {
  return typeof id === 'string' && /^[~+0-9-]/.test(id) ? '~' + id : String(id);
}

export function isApprovalMethod(method: string): boolean {
  return [
    "item/tool/requestUserInput",
    "item/commandExecution/requestApproval",
    "item/fileChange/requestApproval",
    "item/permissions/requestApproval",
    "execCommandApproval",
    "applyPatchApproval",
    "mcpServer/elicitation/request",
  ].includes(method);
}

function normalizeApprovalDecision(value: unknown): ApprovalDecision | null {
  if (
    ["accept", "acceptForSession", "decline", "cancel"].includes(String(value))
  ) {
    return value as ApprovalDecision;
  }
  const decision = asRecord(value);
  const execpolicy = asRecord(decision?.acceptWithExecpolicyAmendment);
  if (execpolicy && "execpolicy_amendment" in execpolicy) {
    return {
      kind: "acceptWithExecpolicyAmendment",
      execpolicyAmendment: execpolicy.execpolicy_amendment,
    };
  }
  const network = asRecord(decision?.applyNetworkPolicyAmendment);
  if (network && "network_policy_amendment" in network) {
    return {
      kind: "applyNetworkPolicyAmendment",
      networkPolicyAmendment: network.network_policy_amendment,
    };
  }
  return null;
}

export function normalizeApproval(
  message: RpcEnvelope,
  diff?: string,
): ApprovalRequest {
  const params = message.params ?? {};
  const command =
    typeof params.command === "string"
      ? params.command
      : Array.isArray(params.command)
        ? params.command.map(String).join(" ")
        : undefined;
  const cwd = typeof params.cwd === "string" ? params.cwd : undefined;
  const reason = typeof params.reason === "string" ? params.reason : undefined;
  const isFileChange =
    message.method.includes("fileChange") ||
    message.method === "applyPatchApproval";
  const isPermissions = message.method === "item/permissions/requestApproval";
  const isMcpElicitation = message.method === "mcpServer/elicitation/request";
  const meta = asRecord(params._meta);
  const connectorName = typeof meta?.connector_name === "string"
    ? meta.connector_name
    : typeof params.serverName === "string"
      ? params.serverName
      : "MCP 工具";
  const persistentChoices = Array.isArray(meta?.persist)
    ? meta.persist.map(String)
    : [];
  const rawDecisions = Array.isArray(params.availableDecisions)
    ? params.availableDecisions.flatMap((value) => {
        const normalized = normalizeApprovalDecision(value);
        return normalized ? [normalized] : [];
      })
    : undefined;

  return {
    requestId: message.id,
    method: message.method,
    threadId:
      typeof params.threadId === "string"
        ? params.threadId
        : typeof params.conversationId === "string"
          ? params.conversationId
          : undefined,
    turnId: typeof params.turnId === "string" ? params.turnId : undefined,
    itemId:
      typeof params.itemId === "string"
        ? params.itemId
        : typeof params.callId === "string"
          ? params.callId
          : undefined,
    title: message.method === "item/tool/requestUserInput" ? "Codex 等你回答" : isMcpElicitation
      ? `允许 ${connectorName} 操作？`
      : isPermissions
      ? "允许额外权限？"
      : isFileChange
        ? "允许修改文件？"
        : "允许执行命令？",
    detail:
      (isMcpElicitation && typeof params.message === "string" ? params.message : undefined) ??
      diff ??
      command ??
      reason ??
      (isPermissions
        ? JSON.stringify(params.permissions ?? {}, null, 2)
        : undefined),
    command,
    cwd,
    reason,
    availableDecisions: message.method === "item/tool/requestUserInput" ? [] : isMcpElicitation
      ? ["decline", "accept", ...(persistentChoices.includes("session") ? ["acceptForSession" as const] : [])]
      : rawDecisions?.length
      ? rawDecisions
      : ["accept", "acceptForSession", "decline"],
    raw: params,
  };
}

export function approvalResult(
  method: string,
  decision: ApprovalDecision,
  params?: Record<string, unknown>,
): unknown {
  if (method === "item/tool/requestUserInput") {
    if (!decision || typeof decision !== "object" || decision.kind !== "answerQuestions" || !Array.isArray(params?.questions) || !params.questions.length) throw new Error("请回答当前问题。");
    const answers = Object.fromEntries(params.questions.map(question => {
      const id = asRecord(question)?.id;
      const value = typeof id === "string" ? decision.answers?.[id] : undefined;
      if (typeof value !== "string" || !value.trim()) throw new Error("请补全所有问题的答案。");
      return [id, { answers: [value.trim()] }];
    }));
    return { answers };
  }
  if (typeof decision === "object" && decision.kind === "answerQuestions") throw new Error("该请求需要审批决定。");
  if (method === "mcpServer/elicitation/request") {
    if (decision === "accept" || decision === "acceptForSession") {
      const persistForSession = decision === "acceptForSession";
      return {
        action: "accept",
        content: {},
        _meta: persistForSession ? { persist: "session" } : null,
      };
    }
    return {
      action: decision === "decline" ? "decline" : "cancel",
      content: null,
      _meta: null,
    };
  }
  if (method === "item/permissions/requestApproval") {
    const requested = asRecord(params?.permissions) ?? {};
    const accepted = decision === "accept" || decision === "acceptForSession";
    const permissions = accepted
      ? Object.fromEntries(
          Object.entries(requested).filter(([, value]) => value != null),
        )
      : {};
    return {
      permissions,
      scope: decision === "acceptForSession" ? "session" : "turn",
    };
  }
  if (
    method === "item/commandExecution/requestApproval" ||
    method === "item/fileChange/requestApproval"
  ) {
    if (typeof decision === "object") {
      return {
        decision:
          decision.kind === "acceptWithExecpolicyAmendment"
            ? {
                acceptWithExecpolicyAmendment: {
                  execpolicy_amendment: decision.execpolicyAmendment,
                },
              }
            : {
                applyNetworkPolicyAmendment: {
                  network_policy_amendment: decision.networkPolicyAmendment,
                },
              },
      };
    }
    return { decision };
  }
  const legacyDecision: string =
    decision === "accept"
      ? "approved"
      : decision === "acceptForSession"
        ? "approved_for_session"
        : decision === "decline"
          ? "denied"
          : "abort";
  return { decision: legacyDecision };
}
