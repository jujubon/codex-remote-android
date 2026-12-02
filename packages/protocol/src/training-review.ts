export type TrainingReviewPeriod = "day" | "week" | "month";
export type TrainingGoal = "recomposition" | "muscle" | "fat-loss" | "strength" | "maintenance";
export type TrainingBodySample = { average: number; samples: number };
export type TrainingBodyTrend = { current: TrainingBodySample; previous?: TrainingBodySample };
export type TrainingReviewContext = {
  goal?: TrainingGoal;
  experienceMonths?: number;
  body?: { weightKg?: TrainingBodyTrend; waistCm?: TrainingBodyTrend };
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
  period: TrainingReviewPeriod;
  start: string;
  end: string;
  current: TrainingReviewTotals;
  previous?: TrainingReviewTotals;
  context?: TrainingReviewContext;
  movements: TrainingReviewMovement[];
};

export type TrainingReviewText = { summary: string; progress: string; next: string };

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
  const { summary, progress, next } = value as Partial<Record<keyof TrainingReviewText, unknown>>;
  const valid = (text: unknown): text is string =>
    typeof text === "string" && text.trim().length > 0 && text.trim().length <= 450 && !processText.test(text.trim());
  if (valid(summary) && valid(progress) && valid(next)) {
    return { summary: summary.trim(), progress: progress.trim(), next: next.trim() };
  }
}
