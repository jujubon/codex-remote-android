import { trainingDateKey, validTrainingSet, type SavedWorkout, type TrainingSet } from './training';
import { personalBests, beats } from './workoutProgress';

function before(end: string, days: number) {
  const date = new Date(end + 'T12:00:00');
  date.setDate(date.getDate() - days);
  return trainingDateKey(date);
}

export type Attempt = {
  date: string; workout: string; best: TrainingSet; record: TrainingSet; improved: boolean;
};
export function trainingCycle(history: SavedWorkout[], end: string, weeks: number) {
  const start = before(end, weeks * 7 - 1);
  const previous = before(start, weeks * 7);
  const summarize = () => ({ sessions: 0, sets: 0, records: 0, volume: 0 });
  const current = summarize(), prior = summarize();
  const movements = new Map<string, { name: string; attempts: Attempt[] }>();
  const byTime = history.filter(w => w.date <= end).sort((a,b) => a.date.localeCompare(b.date) || a.endedAt - b.endedAt);
  for (const workout of byTime) {
    const stats = workout.date >= start ? current : workout.date >= previous ? prior : undefined;
    const best = personalBests([workout]);
    if (stats && best.size) {
      stats.sessions++;
      for (const exercise of workout.exercises) for (const set of exercise.sets) {
        if (set.completedAt == null || set.warmup || !validTrainingSet(set)) continue;
        stats.sets++;
        if (set.load === 'weight' || set.load === 'added') stats.volume += set.weight! * set.reps!;
      }
    }
    for (const [key, entry] of best) {
      const item = movements.get(key) ?? { name: entry.name, attempts: [] as Attempt[] };
      const old = item.attempts.at(-1)?.record;
      const improved = !!old && beats(entry.set, old);
      if (stats && improved) stats.records++;
      item.attempts.push({ date: workout.date, workout: workout.id, best: entry.set,
        record: !old || improved ? entry.set : old, improved });
      movements.set(key, item);
    }
  }
  return { start, end, previous, current, prior, movements: [...movements].sort((a,b) =>
    b[1].attempts.at(-1)!.date.localeCompare(a[1].attempts.at(-1)!.date)) };
}
