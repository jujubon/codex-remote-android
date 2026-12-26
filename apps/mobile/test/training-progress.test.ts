import { expect, it } from 'vitest';
import { beginWorkout, completeTrainingSet, defaultTrainingTemplates as templates, finishWorkout, makeTrainingSet,
  type TrainingLoad, type TrainingSet } from '../src/lib/training';
import { parseBackup } from '../src/lib/trainingBackup';
import { bestFor, changeRest, improvements, muscleWeeks, personalBests, repeatCandidate, repeatSet,
  replaceRemaining, replacementChoices } from '../src/lib/workoutProgress';

const start = new Date(2026, 11, 27, 10).getTime();
function firstSet() {
  const active = beginWorkout('chest', templates.chest, [], start);
  const item = active.exercises[0]!;
  const set = item.sets[0]!;
  set.weight = 40;
  set.reps = 8;
  return completeTrainingSet(active, item, set, start + 100);
}

it('splits only unfinished sets and keeps the original rest, history, templates and backup format', () => {
  const original = firstSet();
  const snapshot = structuredClone(original);
  const choice = { id: 'one-off', name: '俯卧撑', bodyweight: true };
  const next = replaceRemaining(original, 'bench-press', choice);
  expect(original).toEqual(snapshot);
  expect(next.rest).toBe(original.rest);
  expect(next.exercises[0]!.sets).toEqual(original.exercises[0]!.sets.slice(0, 1));
  const swapped = next.exercises[1]!;
  expect(swapped.sets).toHaveLength(3);
  expect(swapped.sets.every(set => set.completedAt === null && set.load === 'bodyweight' && set.weight === null)).toBe(true);
  expect(swapped.rest).toBe(original.exercises[0]!.rest);
  expect(replaceRemaining(next, 'one-off', templates.chest[1]!)).toBe(next);
  expect(replaceRemaining(next, 'bench-press', { ...choice, id: 'another' })).toBe(next);
  const saved = finishWorkout(next, start + 1000);
  const restored = parseBackup({ version: 1, templates, workouts: [saved], createdAt: start, measurements: [] });
  expect(restored.workouts).toEqual([saved]);
  const again = beginWorkout('chest', restored.templates.chest, restored.workouts, start + 2000);
  expect(again.exercises[0]?.name).toBe('卧推');
  expect(again.exercises[0]?.sets).toHaveLength(4);
  expect(again.exercises[0]?.sets[0]?.weight).toBe(40);
  expect(again.exercises.some(item => item.id === 'one-off')).toBe(false);
  const choices = replacementChoices(templates, new Map([[swapped.id, swapped]]), again);
  expect(choices.some(entry => entry.id === 'one-off')).toBe(true);
  expect(choices.some(entry => entry.id === 'bench-press')).toBe(false);
});

it('replaces an untouched movement in place, reuses a known ID and never copies another exercise’s values', () => {
  const original = beginWorkout('chest', templates.chest, [], start);
  const next = replaceRemaining(original, 'bench-press', templates.back[0]!);
  expect(next.exercises).toHaveLength(original.exercises.length);
  expect(next.exercises[0]?.id).toBe('seated-row');
  expect(next.exercises[0]?.sets[0]?.id).not.toBe(original.exercises[0]?.sets[0]?.id);
});

it('repeats only the matching next set, reschedules rest and ignores double taps and stale timer actions', () => {
  const active = firstSet();
  const item = active.exercises[0]!;
  const next = item.sets[1]!;
  expect(repeatSet(active, item.id, next.id, start + 300)).toBe(active);
  const repeated = repeatSet(active, item.id, next.id, start + 1000);
  expect(repeated.exercises[0]!.sets[1]).toMatchObject({ weight: 40, reps: 8, completedAt: start + 1000 });
  expect(repeated.rest?.setId).toBe(next.id);
  expect(repeatSet(repeated, item.id, next.id, start + 2000)).toBe(repeated);
  expect(changeRest(repeated, item.sets[0]!.id, -30, start + 2000)).toBe(repeated);
  const shorter = changeRest(repeated, next.id, -30, start + 2000);
  expect(shorter.rest!.endsAt).toBe(repeated.rest!.endsAt - 30000);
  expect(changeRest(shorter, next.id, 'repeat', start + 300000).rest!.seconds).toBe(item.rest);
  next.reps = 12;
  expect(repeatCandidate(item)).toBeUndefined();
  next.reps = null;
  next.warmup = true;
  expect(repeatCandidate(item)).toBeUndefined();
});

function finished(load: TrainingLoad, weight: number | null, reps: number, warmup = false): TrainingSet {
  return { ...makeTrainingSet(true), load, weight, reps, warmup, completedAt: start + 1000 };
}

it('tracks personal best by movement and load with reversed assistance, first sessions and warmups excluded from improvements', () => {
  const workout = firstSet();
  const item = workout.exercises[0]!;
  item.sets = [finished('weight', 45, 8), finished('weight', 50, 6), finished('weight', 80, 1, true),
    finished('assistance', 10, 10), finished('assistance', 5, 8), finished('bodyweight', null, 8)];
  const records = personalBests([workout]);
  expect(bestFor(records, item, 'weight')?.set.weight).toBe(50);
  expect(bestFor(records, item, 'assistance')?.set.weight).toBe(5);
  expect(bestFor(records, item, 'bodyweight')?.set.reps).toBe(8);
  expect(bestFor(records, { ...item, name: '不同动作' }, 'weight')).toBeUndefined();
  expect(improvements(workout, new Map())).toEqual([]);
  item.sets = [finished('weight', 50, 7), finished('assistance', 6, 20), finished('bodyweight', null, 12)];
  expect(improvements(workout, records).map(row => row.set.load)).toEqual(['weight', 'bodyweight']);
});

it('counts working sets by muscle and local Monday across years without future data or double counting', () => {
  const workout = firstSet();
  workout.exercises.at(-1)!.sets = [finished('bodyweight', null, 5, true), finished('bodyweight', null, 6)];
  const saved = finishWorkout(workout, start + 2000);
  const { weeks, rows } = muscleWeeks([saved, { ...saved, date: '2027-01-03' }, { ...saved, date: '2027-01-05' }], '2027-01-04');
  expect(weeks).toEqual(['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28', '2027-01-04']);
  expect(rows.find(row => row.label === '胸')?.counts).toEqual([0, 0, 1, 1, 0]);
  expect(rows.find(row => row.label === '核心')?.counts).toEqual([0, 0, 1, 1, 0]);
  expect(personalBests([saved], '2026-12-26').size).toBe(0);
});
