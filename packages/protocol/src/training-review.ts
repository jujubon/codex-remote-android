export type TrainingReviewPeriod = "day" | "week" | "month";

export type TrainingReviewTotals = {
  days: number;
  sessions: number;
  workSets: number;
  minutes: number;
  parts: { part: "chest" | "back" | "shoulders" | "legs"; sessions: number; workSets: number }[];
};

export type TrainingReviewSet = { date: string; reps: number; weight: number | null };

export type TrainingReviewMovement = {
  name: string;
  load: "weight" | "bodyweight" | "added" | "assistance";
  latest: TrainingReviewSet;
  previous?: TrainingReviewSet;
};

export type TrainingReviewInput = {
  period: TrainingReviewPeriod;
  start: string;
  end: string;
  current: TrainingReviewTotals;
  previous?: TrainingReviewTotals;
  movements: TrainingReviewMovement[];
};

export type TrainingReviewText = { summary: string; progress: string; next: string };
