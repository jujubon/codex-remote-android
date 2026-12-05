import type { TrainingBodySample, TrainingBodyTrend, TrainingGoal, TrainingPhotoEvidence, TrainingReviewContext, TrainingReviewInput } from '@codex-mobile/protocol';

export type TrainingProfile = {
  sex?: 'male' | 'female';
  heightCm?: number;
  startedMonth?: string;
  goal?: TrainingGoal;
  shareWithAnalysis: boolean;
  shareAllMeasurements?: boolean;
};
export const bodyMetrics = [
  { key: 'weightKg', label: '体重', unit: 'kg', min: 10, max: 500 },
  { key: 'waistCm', label: '腰围', unit: 'cm', min: 20, max: 350 },
  { key: 'armCm', label: '臂围', unit: 'cm', min: 10, max: 100 },
  { key: 'chestCm', label: '胸围', unit: 'cm', min: 30, max: 300 },
] as const;
type BodyMetric = typeof bodyMetrics[number]['key'];
export type BodyMeasurement = { date: string } & Partial<Record<BodyMetric, number>>;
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
  reference: { start: string; end: string }): Partial<Record<BodyMetric, TrainingBodyTrend>> {
  function sample(field: BodyMetric, range: { start: string; end: string }): TrainingBodySample | undefined {
    const values = entries.flatMap(entry => {
      const value = entry[field];
      return value !== undefined && range.start <= entry.date && entry.date <= range.end ? [value] : [];
    });
    if (!values.length) return;
    return { average: Math.round(10 * values.reduce((sum, value) => sum + value, 0) / values.length) / 10, samples: values.length };
  }
  const metric = (field: BodyMetric): TrainingBodyTrend | undefined => {
    const current = sample(field, input);
    return current && { current, previous: sample(field, reference) };
  };
  return { weightKg: metric('weightKg'), waistCm: metric('waistCm'), armCm: metric('armCm'), chestCm: metric('chestCm') };
}

export function trainingReviewContext(profile: TrainingProfile, input: TrainingReviewInput,
  body?: TrainingReviewContext['body'], photos?: TrainingPhotoEvidence): TrainingReviewContext | undefined {
  if (!profile.shareWithAnalysis) return photos ? { photos } : undefined;
  const experienceMonths = trainingExperience(profile.startedMonth, input.end);
  const trends = input.format === 2 && profile.shareAllMeasurements
    ? (body && Object.values(body).some(Boolean) ? body : undefined)
    : input.period !== 'day' && (body?.weightKg || body?.waistCm)
      ? { weightKg: body.weightKg, waistCm: body.waistCm } : undefined;
  if (profile.goal || experienceMonths !== undefined || trends || photos) {
    return { goal: profile.goal, experienceMonths, body: trends, photos };
  }
}
