import { describe, expect, it } from 'vitest';
import { beginWorkout, bestTrainingSet, completedSets, completeTrainingSet, defaultTrainingTemplates,
  finishWorkout, nextTrainingPart, trainingParts, updateWorkoutSet, validTrainingSet, workStats,
  type SavedWorkout, type TrainingPart, type TrainingSet } from '../src/lib/training';

const at = (day: number) => new Date(2026, 10, day, 12).getTime();

function train(part: TrainingPart, day: number, history: SavedWorkout[]) {
  return finishWorkout(beginWorkout(part, defaultTrainingTemplates[part], history, at(day)), at(day) + 20 * 60_000);
}

describe('offline training', () => {
  it('seeds the four routines with the specified movements and one set of hanging leg raises', () => {
    for (const part of trainingParts) {
      const routine = defaultTrainingTemplates[part];
      expect(routine).toHaveLength(6);
      expect(routine.at(-1)).toMatchObject({ name: '悬垂举腿', sets: 1, bodyweight: true });
    }
    expect(defaultTrainingTemplates.back.map(item => item.name)).toContain('直杆直臂下压');
    expect(defaultTrainingTemplates.legs.map(item => item.name)).toContain('器械腿弯举');
  });

  it('keeps the recommendation after a missed or manual off-cycle session and then includes a rest day', () => {
    const history = [train('chest', 22, [])];
    history.push(train('shoulders', 24, history));
    expect(history.at(-1)?.followsCycle).toBe(false);
    expect(nextTrainingPart(history, '2026-11-25')).toBe('back');
    history.push(train('back', 25, history));
    history.push(train('shoulders', 26, history));
    history.push(train('legs', 27, history));
    expect(nextTrainingPart(history, '2026-11-27')).toBe('rest');
    expect(nextTrainingPart(history, '2026-11-28')).toBe('rest');
    expect(nextTrainingPart(history, '2026-11-29')).toBe('chest');
  });

  it('starts a rest deadline on completion and copies only matching completed sets to the next session', () => {
    const workout = beginWorkout('chest', defaultTrainingTemplates.chest, [], at(25));
    const bench = workout.exercises[0]!;
    expect(validTrainingSet(bench.sets[0]!)).toBe(false);
    const changed = updateWorkoutSet(workout, bench.id, bench.sets[0]!.id, { weight: 42.5, reps: 8 });
    const exercise = changed.exercises[0]!;
    const set = exercise.sets[0]!;
    const completed = completeTrainingSet(changed, exercise, set, at(25) + 5000);
    expect(completed.rest).toEqual({ setId: set.id, seconds: 120, endsAt: at(25) + 125_000 });
    const saved = finishWorkout(completed, at(25) + 60_000);
    expect(saved.exercises[0]?.sets).toHaveLength(3);
    expect(completedSets(saved.exercises)).toHaveLength(1);
    const next = beginWorkout('chest', defaultTrainingTemplates.chest, [saved], at(29));
    expect(next.exercises[0]?.sets[0]).toMatchObject({ weight: 42.5, reps: 8, completedAt: null });
    expect(next.exercises[0]?.sets[1]).toMatchObject({ weight: null, reps: null });
  });

  it('excludes warmups from work metrics and only adds positive recorded loads to volume', () => {
    const exercise = beginWorkout('chest', defaultTrainingTemplates.chest, [], at(25)).exercises[0]!;
    const row = (id: string, weight: number | null, reps: number, load: TrainingSet['load'], warmup = false): TrainingSet =>
      ({ id, weight, reps, load, warmup, completedAt: at(25) });
    const sets = [row('warm', 75, 3, 'weight', true), row('work', 60, 6, 'weight'),
      row('self', null, 8, 'bodyweight'), row('add', 10, 5, 'added'), row('help', 20, 6, 'assistance')];
    expect(workStats([{ ...exercise, sets }])).toEqual({ sets: 4, volume: 410 });
    expect(bestTrainingSet({ ...exercise, sets: [...sets.slice(-1), row('less help', 10, 6, 'assistance')] })?.id).toBe('less help');
  });
});
