import { expect, test } from 'vitest';
import type { SavedWorkout, TrainingSet } from '../src/lib/training';
import { compareTrainingSets, summarizeTraining, trainingAnalysisSnapshot, trainingReviewRange } from '../src/lib/trainingReview';
import { bodyTrends, trainingReviewContext, type TrainingProfile } from '../src/lib/trainingPersonalData';

function session(date: string, reps: number, extra: Partial<TrainingSet> = {}): SavedWorkout {
  const startedAt = new Date(date + 'T18:00:00').getTime();
  return { date, id: date, revision: 0, part: 'chest', startedAt, endedAt: startedAt + 35 * 60_000,
    exercises: [{ id: 'bench-press', name: '卧推', bodyweight: false, reps: null, rest: 120,
      sets: [{ id: 'work', weight: 60, reps, load: 'weight', warmup: false, completedAt: startedAt, ...extra },
        { id: 'warmup', weight: 85, reps: 10, load: 'weight', warmup: true, completedAt: startedAt },
        { id: 'pending', weight: 90, reps: 15, load: 'weight', warmup: false, completedAt: null }] },
    ],
  };
}

test('partial periods compare only past days with a cap for shorter months', () => {
  expect(trainingReviewRange('2026-12-02', 'week', 0)).toEqual({
    start: '2026-11-30', end: '2026-12-02', previousStart: '2026-11-23', previousEnd: '2026-11-25',
  });
  expect(trainingReviewRange('2026-03-31', 'month', 0).previousEnd).toBe('2026-02-28');
  expect(trainingReviewRange('2027-01-01', 'month', -1).end).toBe('2026-12-31');
});

test('compares completed working sets with the last matching load and excludes other days from totals', () => {
  const history = [session('2026-11-24', 8), session('2026-11-27', 9),
    session('2026-11-30', 8, { weight: 16, load: 'assistance' }), session('2026-12-02', 10), session('2026-12-03', 12)];
  const { input } = summarizeTraining(history, '2026-12-02', 'week', 0);
  expect(input.current).toMatchObject({ days: 2, sessions: 2, workSets: 2, minutes: 70 });
  expect(input.previous?.sessions).toBe(1);
  expect(input.movements[0]).toMatchObject({ name: '卧推', load: 'weight',
    latest: { date: '2026-12-02', reps: 10, weight: 60 }, previous: { date: '2026-11-27', reps: 9, weight: 60 } });
  expect(input.movements[0]?.recentBest?.map(set => set.date)).toEqual(['2026-11-24', '2026-11-27', '2026-12-02']);
  expect(input.movements[1]?.previous).toBeUndefined();
  const day = summarizeTraining(history, '2026-12-02', 'day', 0).input;
  expect(day.previous).toBeUndefined();
  expect(day.current.sessions).toBe(1);
});

test('uses same-load observations and describes assistance and bodyweight correctly', () => {
  const earlier = { date: '2026-12-01', reps: 8, weight: 20 };
  expect(compareTrainingSets('assistance', { date: '2026-12-02', reps: 8, weight: 15 }, earlier)).toBe('同次数，辅助重量减少 5 kg');
  expect(compareTrainingSets('weight', { date: '2026-12-02', reps: 6, weight: 30 }, earlier)).toBe('重量和次数都变了');
  expect(compareTrainingSets('bodyweight', { date: '2026-12-02', reps: 9, weight: null },
    { ...earlier, weight: null })).toBe('比上次多做 1 次');
});

test('reuses in-session reports when dates advance without new data', () => {
  const history = [session('2026-11-30', 8)];
  const first = summarizeTraining(history, '2026-12-01', 'week', 0).input;
  const next = summarizeTraining(history, '2026-12-02', 'week', 0).input;
  const changed = summarizeTraining([...history, session('2026-12-02', 10)], '2026-12-02', 'week', 0).input;
  expect(trainingAnalysisSnapshot(first)).toBe(trainingAnalysisSnapshot(next));
  expect(trainingAnalysisSnapshot(first)).not.toBe(trainingAnalysisSnapshot(changed));
});

test('daily review compares with the last matching workout before the day, even after a second session', () => {
  const earlier = session('2026-11-28', 7);
  const morning = session('2026-12-02', 8);
  const evening = { ...session('2026-12-02', 10), id: 'evening', startedAt: morning.startedAt + 3_600_000 };
  const future = session('2026-12-03', 12);
  const { input } = summarizeTraining([earlier, morning, evening, future], '2026-12-02', 'day', 0);
  expect(input.current).toMatchObject({ days: 1, sessions: 2, workSets: 2 });
  expect(input.movements[0]).toMatchObject({
    latest: { date: '2026-12-02', reps: 10 }, previous: { date: '2026-11-28', reps: 7 },
    latestSets: [{ reps: 10, weight: 60 }], previousSets: [{ reps: 7, weight: 60 }],
  });
});

test('body measurements are optional, comparable by period, and shared only after opt-in', () => {
  const history = [session('2026-12-02', 10)];
  const { input, referenceRange } = summarizeTraining(history, '2026-12-02', 'week', 0);
  const body = bodyTrends([
    { date: '2026-11-24', weightKg: 74, waistCm: 83, armCm: 31 }, { date: '2026-11-26', waistCm: 60 },
    { date: '2026-12-01', weightKg: 73.6, armCm: 32 }, { date: '2026-12-02', weightKg: 73.8, armCm: 32.5, chestCm: 96.2 },
    { date: '2026-12-03', weightKg: 60 },
  ], input, referenceRange);
  expect(body).toEqual({
    weightKg: { current: { average: 73.7, samples: 2 }, previous: { average: 74, samples: 1 } },
    waistCm: undefined,
    armCm: { current: { average: 32.3, samples: 2 }, previous: { average: 31, samples: 1 } },
    chestCm: { current: { average: 96.2, samples: 1 } },
  });
  const profile: TrainingProfile = { heightCm: 176, sex: 'male', startedMonth: '2026-10', goal: 'recomposition', shareWithAnalysis: false };
  expect(trainingReviewContext(profile, input, body)).toBeUndefined();
  profile.shareWithAnalysis = true;
  expect(trainingReviewContext(profile, input, body)).toEqual({
    goal: 'recomposition', experienceMonths: 2, body: { weightKg: body.weightKg },
  });
  expect(trainingReviewContext(profile, { ...input, period: 'day' }, body)).toEqual({ goal: 'recomposition', experienceMonths: 2 });
  const photos = { start: '2026-11-10', end: '2026-12-02', count: 3, observations: '光线不同。', limits: '细节不清。' };
  const comprehensive = { ...input, format: 2 as const };
  expect(trainingReviewContext(profile, comprehensive, body)?.body?.armCm).toBeUndefined();
  expect(trainingReviewContext({ ...profile, shareWithAnalysis: false }, comprehensive, body, photos)).toEqual({ photos });
  expect(trainingReviewContext({ ...profile, shareAllMeasurements: true }, comprehensive, body)?.body).toEqual(body);
});
