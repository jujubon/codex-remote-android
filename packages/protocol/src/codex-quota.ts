// Plan IDs can include a sub-tier, e.g. pro_lite or pro_20x. Do not infer
// membership from the number or position of returned quota windows.
export function isCodexPro(plan?: string | null): boolean {
  return typeof plan === "string" && /^(?:chatgpt[\s_-]*)?pro(?:$|[\s_.(+\-]|\d|lite$|standard$|premium$)/i.test(plan.trim());
}

export interface CockpitQuotaWindow {
  kind: "hourly" | "weekly";
  remainingPercent: number;
  minutes: number | null;
  resetsAt: number | null;
}

// Some snapshots carry the weekly window in the old hourly slot and leave
// the other slot empty. Prefer explicit durations over positional labels.
export function cockpitWindows(windows: CockpitQuotaWindow[], plan?: string | null): CockpitQuotaWindow[] {
  const result = new Map<string, CockpitQuotaWindow>();
  const pro = isCodexPro(plan);
  for (const window of windows) {
    const { minutes, remainingPercent, resetsAt } = window;
    if (!Number.isFinite(remainingPercent) || remainingPercent < 0 || remainingPercent > 100) continue;
    const kind = minutes === 10080 ? "weekly" : minutes === 300 ? "hourly" : window.kind;
    if (pro && (minutes === 300 || (!minutes && kind === "hourly"))) continue;
    if (!minutes && !resetsAt && (remainingPercent === 0 || remainingPercent === 100)) continue;
    const key = minutes && minutes !== 10080 && minutes !== 300 ? String(minutes) : kind;
    const existing = result.get(key);
    if (!existing || (!existing.minutes && minutes) || (minutes === existing.minutes && !existing.resetsAt && resetsAt))
      result.set(key, { ...window, kind });
  }
  return [...result.values()].sort((a, b) => Number(a.kind === "weekly") - Number(b.kind === "weekly"));
}
