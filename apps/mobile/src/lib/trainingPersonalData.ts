import type { TrainingBodySample, TrainingBodyTrend, TrainingGoal, TrainingReviewContext, TrainingReviewInput } from '@codex-mobile/protocol';

export type TrainingProfile = {
  sex?: 'male' | 'female';
  heightCm?: number;
  startedMonth?: string;
  goal?: TrainingGoal;
  shareWithAnalysis: boolean;
};
export type BodyMeasurement = { date: string; weightKg?: number; waistCm?: number };
export type TrainingPersonalData = { profile: TrainingProfile; measurements: BodyMeasurement[] };

export const trainingGoals: Record<TrainingGoal, string> = {
  recomposition: '增肌减脂',
  muscle: '增肌',
  'fat-loss': '减脂',
  strength: '提升力量',
  maintenance: '保持体能',
};

export function trainingExperience(startedMonth: string | undefined, end: string) {
  if (!startedMonth || startedMonth > end.slice(0, 7)) return;
  const [startYear, startMonth] = startedMonth.split('-').map(Number);
  const [endYear, endMonth] = end.split('-').map(Number);
  return (endYear! - startYear!) * 12 + endMonth! - startMonth!;
}

export function bodyTrends(entries: BodyMeasurement[], input: Pick<TrainingReviewInput, 'start' | 'end'>,
  reference: { start: string; end: string }): NonNullable<TrainingReviewContext['body']> {
  function sample(field: 'weightKg' | 'waistCm', range: { start: string; end: string }): TrainingBodySample | undefined {
    const values = entries.flatMap(entry => {
      const value = entry[field];
      return value !== undefined && range.start <= entry.date && entry.date <= range.end ? [value] : [];
    });
    if (!values.length) return;
    return { average: Math.round(10 * values.reduce((sum, value) => sum + value, 0) / values.length) / 10, samples: values.length };
  }
  const metric = (field: 'weightKg' | 'waistCm'): TrainingBodyTrend | undefined => {
    const current = sample(field, input);
    return current && { current, previous: sample(field, reference) };
  };
  return { weightKg: metric('weightKg'), waistCm: metric('waistCm') };
}

export function trainingReviewContext(profile: TrainingProfile, input: TrainingReviewInput,
  body?: TrainingReviewContext['body']): TrainingReviewContext | undefined {
  if (!profile.shareWithAnalysis) return;
  const experienceMonths = trainingExperience(profile.startedMonth, input.end);
  const trends = input.period !== 'day' && (body?.weightKg || body?.waistCm) ? body : undefined;
  if (profile.goal || experienceMonths !== undefined || trends) return { goal: profile.goal, experienceMonths, body: trends };
}
