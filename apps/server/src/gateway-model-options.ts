import { isCodexPro, type AccountUsage, type ModelOption, type SkillOption } from '@codex-mobile/protocol';
import { availableUsageResets } from './usage-resets.js';
import { asRecord, isAbsoluteHostPath } from './gateway-values.js';

export interface SkillsListResult {
  data?: Array<{ cwd?: unknown; skills?: Array<Record<string, unknown>> }>;
}

export function toModelOption(model: Record<string, unknown>): ModelOption {
  const efforts = Array.isArray(model.supportedReasoningEfforts)
    ? model.supportedReasoningEfforts.flatMap((value) => {
        const entry = asRecord(value);
        const reasoningEffort =
          typeof entry?.reasoningEffort === "string"
            ? entry.reasoningEffort
            : typeof entry?.effort === "string"
              ? entry.effort
              : null;
        return reasoningEffort
          ? [
              {
                reasoningEffort,
                ...(typeof entry?.description === "string"
                  ? { description: entry.description }
                  : {}),
              },
            ]
          : [];
      })
    : [];
  return {
    id: String(model.id ?? model.model ?? ""),
    model: String(model.model ?? model.id ?? ""),
    displayName:
      typeof model.displayName === "string"
        ? model.displayName
        : String(model.model ?? model.id ?? ""),
    description: typeof model.description === "string" ? model.description : "",
    hidden: model.hidden === true,
    isDefault: model.isDefault === true,
    defaultReasoningEffort:
      typeof model.defaultReasoningEffort === "string"
        ? model.defaultReasoningEffort
        : null,
    supportedReasoningEfforts: efforts,
  };
}

export function flattenSkills(result: SkillsListResult): SkillOption[] {
  return (result.data ?? []).flatMap((entry) => {
    const cwd = typeof entry.cwd === "string" ? entry.cwd : "";
    return (entry.skills ?? []).map((skill) => ({
      cwd,
      name: String(skill.name ?? ""),
      description:
        typeof skill.description === "string" ? skill.description : "",
      ...(typeof skill.shortDescription === "string"
        ? { shortDescription: skill.shortDescription }
        : {}),
      path: typeof skill.path === "string" ? skill.path : "",
      scope: skill.scope ?? null,
      enabled: skill.enabled !== false,
    }));
  });
}

export function permissionSettings(
  mode:
    "auto" | "granular" | "read-only" | "guardian-approvals" | "full-access",
  cwd?: string,
): Record<string, unknown> {
  if (mode === "full-access")
    return {
      activePermissionProfile: { id: ":danger-full-access", extends: null },
      approvalPolicy: "never",
      approvalsReviewer: "user",
      sandboxPolicy: { type: "dangerFullAccess" },
    };
  if (mode === "read-only")
    return {
      activePermissionProfile: { id: ":read-only", extends: null },
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
      sandboxPolicy: { type: "readOnly", networkAccess: false },
    };
  if (!cwd || !isAbsoluteHostPath(cwd))
    throw new Error(
      "A verified task working directory is required for workspace permissions.",
    );
  return {
    activePermissionProfile: { id: ":workspace", extends: null },
    approvalPolicy:
      mode === "granular"
        ? {
            granular: {
              sandbox_approval: false,
              rules: false,
              skill_approval: false,
              request_permissions: true,
              mcp_elicitations: false,
            },
          }
        : "on-request",
    approvalsReviewer:
      mode === "guardian-approvals" ? "guardian_subagent" : "user",
    sandboxPolicy: {
      type: "workspaceWrite",
      writableRoots: [cwd],
      excludeSlashTmp: false,
      excludeTmpdirEnvVar: false,
      networkAccess: false,
    },
  };
}

export function codexPlan(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const plan = value.trim();
  if (/^[a-z][a-z0-9_. +()$×\-]{0,47}$/i.test(plan) && !/^unknown$/i.test(plan)) return plan;
}

export function accountUsage(raw: unknown, accountPlan?: unknown): AccountUsage {
  const reply = asRecord(raw);
  const primary = asRecord(reply?.rateLimits);
  const byId = Object.entries(asRecord(reply?.rateLimitsByLimitId) ?? {});
  const buckets = primary ? [["codex", primary] as const, ...byId] : byId;
  const codex = byId.find(([id]) => id.toLowerCase() === "codex");
  const plan = codexPlan(primary?.planType) ?? codexPlan(asRecord(codex?.[1])?.planType)
    ?? codexPlan(reply?.planType) ?? codexPlan(accountPlan) ?? null;
  const pro = isCodexPro(plan);
  const windows: AccountUsage["windows"] = [];
  const seen = new Set<string>();
  for (const [fallback, entry] of buckets) {
    const bucket = asRecord(entry);
    const id = (typeof bucket?.limitId === "string" && bucket.limitId.trim() || fallback).toLowerCase();
    const group = typeof bucket?.limitName === "string" && bucket.limitName.trim() || id;
    for (const key of ["primary", "secondary"]) {
      const window = asRecord(bucket?.[key]);
      if (typeof window?.usedPercent !== "number" || !Number.isFinite(window.usedPercent)) continue;
      const mins = window.windowDurationMins;
      const minutes = typeof mins === "number" && Number.isSafeInteger(mins) && mins > 0 ? mins : null;
      const resetsAt = typeof window.resetsAt === "number" && Number.isSafeInteger(window.resetsAt)
        && window.resetsAt > 0 && window.resetsAt < 10_000_000_000 ? window.resetsAt * 1000 : null;
      if (id === "codex" && pro && (minutes === 300 || !minutes)) continue;
      if (!minutes && !resetsAt && window.usedPercent === 0) continue;
      const identity = id + ":" + (minutes ?? key);
      if (seen.has(identity)) continue;
      seen.add(identity);
      windows.push({
        group, ...(id !== "codex" || group.toLowerCase() !== id ? { limitId: id } : {}), minutes,
        remainingPercent: Math.max(0, Math.min(100, 100 - window.usedPercent)),
        resetsAt,
      });
    }
  }
  const resetCredits = availableUsageResets(raw);
  return { plan, checkedAt: Date.now(), windows, ...(resetCredits ? { resetCredits } : {}) };
}
