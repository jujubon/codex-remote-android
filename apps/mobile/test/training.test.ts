import { describe, expect, it } from 'vitest';
import { beginWorkout, bestTrainingSet, completedSets, completeTrainingSet, defaultTrainingTemplates,
  finishWorkout, nextTrainingPart, trainingParts, updateWorkoutSet, upgradeTrainingTemplateGroups, validTrainingSet, workStats,
  type SavedWorkout, type TrainingPart, type TrainingSet } from '../src/lib/training';

const at = (day: number) => new Date(2026, 10, day, 12).getTime();

function train(part: TrainingPart, day: number, history: SavedWorkout[]) {
  return finishWorkout(beginWorkout(part, defaultTrainingTemplates[part], history, at(day)), at(day) + 20 * 60_000);
}

describe('offline training', () => {
  it('seeds all six movements with four sets in each routine', () => {
    for (const part of trainingParts) {
      const routine = defaultTrainingTemplates[part];
      expect(routine).toHaveLength(6);
      expect(routine.every(item => item.sets === 4)).toBe(true);
      expect(routine.at(-1)).toMatchObject({ name: '悬垂举腿', sets: 4, bodyweight: true });
    }
    expect(defaultTrainingTemplates.back.map(item => item.name)).toContain('直杆直臂下压');
    expect(defaultTrainingTemplates.legs.map(item => item.name)).toContain('器械腿弯举');
  });

  it('recommends the part after the most recently logged workout, including older off-cycle records', () => {
    expect(nextTrainingPart([], '2026-11-22')).toBe('chest');
    const manuallyLoggedBack = { ...train('back', 22, []), followsCycle: false };
    const history = [manuallyLoggedBack];
    expect(nextTrainingPart(history, '2026-11-22')).toBe('shoulders');
    expect(nextTrainingPart(history, '2026-11-25')).toBe('shoulders');
    history.push(train('shoulders', 26, history));
    expect(nextTrainingPart(history, '2026-11-26')).toBe('legs');
    history.push(train('legs', 27, history));
    expect(nextTrainingPart(history, '2026-11-27')).toBe('rest');
    expect(nextTrainingPart(history, '2026-11-28')).toBe('rest');
    expect(nextTrainingPart(history, '2026-11-29')).toBe('chest');
  });

  it('upgrades old stock groups while preserving edited exercises', () => {
    const [bench, press, fly, incline, dip, abs] = defaultTrainingTemplates.chest;
    const previous = { ...defaultTrainingTemplates, chest: [
      { ...bench!, sets: 3 }, { ...press!, sets: 2 }, { ...fly!, sets: 3, rest: 55 },
      { ...incline!, id: 'my-incline', sets: 3 }, { ...dip!, sets: 3 }, { ...abs!, sets: 1 },
    ] };
    const upgraded = upgradeTrainingTemplateGroups(previous, 1);
    expect(upgraded.chest.map(item => item.sets)).toEqual([4, 2, 3, 3, 4, 4]);
    expect(upgraded.chest[2]?.rest).toBe(55);
    expect(previous.chest[0]?.sets).toBe(3);
  });

  it('upgrades the stock leg raises from version two without reapplying the earlier group migration', () => {
    const [bench] = defaultTrainingTemplates.chest;
    const legRaise = defaultTrainingTemplates.chest.at(-1)!;
    const previous = { ...defaultTrainingTemplates, chest: [{ ...bench!, sets: 3 }, { ...legRaise, sets: 1 }],
      legs: [{ ...legRaise, sets: 1, reps: 12 }] };
    const upgraded = upgradeTrainingTemplateGroups(previous, 2);
    expect(upgraded.chest.map(item => item.sets)).toEqual([3, 4]);
    expect(upgraded.legs).toEqual(previous.legs);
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
    expect(saved.exercises[0]?.sets).toHaveLength(4);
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
