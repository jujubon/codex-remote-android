export type TrainingReviewPeriod = "day" | "week" | "month";
export type TrainingGoal = "recomposition" | "muscle" | "fat-loss" | "strength" | "maintenance";
export type TrainingBodySample = { average: number; samples: number };
export type TrainingBodyTrend = { current: TrainingBodySample; previous?: TrainingBodySample };
export type TrainingPhotoEvidence = { start: string; end: string; count: number; observations: string; limits: string };
export type TrainingBodyContext = Partial<Record<"weightKg" | "waistCm" | "armCm" | "chestCm", TrainingBodyTrend>>;
export type TrainingReviewContext = {
  goal?: TrainingGoal;
  experienceMonths?: number;
  body?: TrainingBodyContext;
  photos?: TrainingPhotoEvidence;
};

export type TrainingReviewTotals = {
  days: number;
  sessions: number;
  workSets: number;
  minutes: number;
  parts: { part: "chest" | "back" | "shoulders" | "legs"; sessions: number; workSets: number }[];
};

export type TrainingReviewSet = { date: string; reps: number; weight: number | null };
export type TrainingReviewWorkSet = Pick<TrainingReviewSet, "reps" | "weight">;

export type TrainingReviewMovement = {
  name: string;
  load: "weight" | "bodyweight" | "added" | "assistance";
  latest: TrainingReviewSet;
  previous?: TrainingReviewSet;
  latestSets?: TrainingReviewWorkSet[];
  previousSets?: TrainingReviewWorkSet[];
  recentBest?: TrainingReviewSet[];
};

export type TrainingReviewInput = {
  format?: 2;
  period: TrainingReviewPeriod;
  start: string;
  end: string;
  current: TrainingReviewTotals;
  previous?: TrainingReviewTotals;
  context?: TrainingReviewContext;
  movements: TrainingReviewMovement[];
};

export type TrainingProgress = "improved" | "declined" | "steady" | "mixed" | "insufficient";
export type TrainingVerdict = {
  status: TrainingProgress;
  improved: number;
  declined: number;
  steady: number;
  unclear: number;
};
export type TrainingReviewText = {
  summary: string; progress: string; next: string; verdict?: TrainingVerdict;
  body?: string; photos?: string; limitations?: string;
};

export function trainingVerdict(movements: TrainingReviewMovement[]): TrainingVerdict {
  const counts = { improved: 0, declined: 0, steady: 0, unclear: 0 };
  for (const { load, latest, previous } of movements) {
    if (!previous || latest.date <= previous.date) { counts.unclear++; continue; }
    const reps = Math.sign(latest.reps - previous.reps);
    const weight = Math.sign((latest.weight ?? 0) - (previous.weight ?? 0)) * (load === "assistance" ? -1 : 1);
    if (reps && weight && reps !== weight) counts.unclear++;
    else if (reps > 0 || weight > 0) counts.improved++;
    else if (reps < 0 || weight < 0) counts.declined++;
    else counts.steady++;
  }
  const { improved, declined, steady } = counts;
  const status = improved && declined ? "mixed"
    : improved ? "improved" : declined ? "declined" : steady ? "steady" : "insufficient";
  return { status, ...counts };
}

export function trainingAnalysisSnapshot({ end: _end, ...records }: TrainingReviewInput): string {
  // A week or month can advance without changing its recorded workouts or comparison data.
  return JSON.stringify(records, (_key, value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    const fields = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(fields).sort().map(key => [key, fields[key]]));
  });
}

const processText = /\bjson\b|\bsummary\b.{0,60}\b(?:progress|next)\b|^(?:已按要求|(?:请)?输出(?:最终|指定))|未调用任何.{0,20}(?:工具|资源)|已完成.{0,12}统计分析.{0,8}文本生成/iu;

export function readTrainingReviewText(value: unknown): TrainingReviewText | undefined {
  if (!value || typeof value !== "object") return;
  const { summary, progress, next, body, photos, limitations, verdict } = value as Partial<Record<keyof TrainingReviewText, unknown>>;
  const valid = (text: unknown): text is string =>
    typeof text === "string" && text.trim().length > 0 && text.trim().length <= 450 && !processText.test(text.trim());
  if (valid(summary) && valid(progress) && valid(next)) {
    const result: TrainingReviewText = { summary: summary.trim(), progress: progress.trim(), next: next.trim() };
    if (valid(body)) result.body = body.trim();
    if (valid(photos)) result.photos = photos.trim();
    if (valid(limitations)) result.limitations = limitations.trim();
    if (verdict && typeof verdict === "object") {
      const { status, improved, declined, steady, unclear } = verdict as Partial<TrainingVerdict>;
      const bounded = (count: unknown): count is number => typeof count === "number" && Number.isInteger(count) && count >= 0 && count <= 16;
      if ((status === "improved" || status === "declined" || status === "steady" || status === "mixed" || status === "insufficient")
          && bounded(improved) && bounded(declined) && bounded(steady) && bounded(unclear)) {
        result.verdict = { status, improved, declined, steady, unclear };
      }
    }
    return result;
  }
}
