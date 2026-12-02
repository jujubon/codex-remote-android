import type {
  TrainingReviewInput, TrainingReviewMovement, TrainingReviewPeriod, TrainingReviewSet, TrainingReviewTotals, TrainingReviewWorkSet,
} from '@codex-mobile/protocol';
import {
  bestTrainingSet, trainingDateKey, trainingParts, validTrainingSet, workStats,
  type SavedWorkout, type TrainingLoad, type TrainingPart, type TrainingSet,
} from './training';

const loads: TrainingLoad[] = ['weight', 'bodyweight', 'added', 'assistance'];
const dayLength = 86_400_000;

export function trainingAnalysisSnapshot({ end: _end, ...records }: TrainingReviewInput): string {
  // Advancing the calendar without new comparison data does not require another analysis.
  return JSON.stringify(records);
}

function date(value: string) {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year!, month! - 1, day!, 12);
}

function addDays(value: Date, days: number) {
  return new Date(value.getFullYear(), value.getMonth(), value.getDate() + days, 12);
}

function addMonths(value: Date, months: number) {
  return new Date(value.getFullYear(), value.getMonth() + months, 1, 12);
}

function localDayDifference(left: Date, right: Date) {
  return (Date.UTC(left.getFullYear(), left.getMonth(), left.getDate())
    - Date.UTC(right.getFullYear(), right.getMonth(), right.getDate())) / dayLength;
}

export function trainingReviewRange(today: string, period: TrainingReviewPeriod, offset: number) {
  const now = date(today);
  const monday = (now.getDay() + 6) % 7;
  const start = period === 'day' ? addDays(now, offset)
    : period === 'week' ? addDays(now, offset * 7 - monday) : addMonths(now, offset);
  const next = period === 'day' ? addDays(start, 1) : period === 'week' ? addDays(start, 7) : addMonths(start, 1);
  const end = offset === 0 ? now : addDays(next, -1);
  const previousStart = period === 'day' ? addDays(start, -1)
    : period === 'week' ? addDays(start, -7) : addMonths(start, -1);
  const previousEnd = offset === 0
    ? addDays(previousStart, Math.min(localDayDifference(end, start), localDayDifference(start, previousStart) - 1))
    : addDays(start, -1);
  return { start: trainingDateKey(start), end: trainingDateKey(end), previousStart: trainingDateKey(previousStart), previousEnd: trainingDateKey(previousEnd) };
}

function totals(items: SavedWorkout[]): TrainingReviewTotals {
  const parts = trainingParts.map(part => ({ part, sessions: 0, workSets: 0 }));
  let minutes = 0;
  let workSets = 0;
  for (const item of items) {
    const sets = workStats(item.exercises).sets;
    const part = parts.find(row => row.part === item.part)!;
    part.sessions++;
    part.workSets += sets;
    workSets += sets;
    minutes += Math.max(0, item.endedAt - item.startedAt) / 60_000;
  }
  return { days: new Set(items.map(item => item.date)).size, sessions: items.length, workSets, minutes: Math.floor(minutes), parts };
}

export function compareTrainingSets(load: TrainingLoad, latest: TrainingReviewSet, previous?: TrainingReviewSet) {
  if (!previous) return '首次记录此负重方式';
  const reps = latest.reps - previous.reps;
  const weight = Math.round(((latest.weight ?? 0) - (previous.weight ?? 0)) * 1000) / 1000;
  if (reps === 0 && weight === 0) return load === 'bodyweight' ? '次数持平' : '重量和次数持平';
  if (weight === 0) return `${load === 'bodyweight' ? '比上次' : '同重量'}${reps > 0 ? '多' : '少'}做 ${Math.abs(reps)} 次`;
  if (reps === 0) return `同次数，${load === 'assistance' ? '辅助重量' : '负重'}${weight > 0 ? '增加' : '减少'} ${Math.abs(weight)} kg`;
  return '重量和次数都变了';
}

export function formatReviewSet(load: TrainingLoad, set: TrainingReviewWorkSet) {
  if (load === 'bodyweight') return `自重 × ${set.reps}`;
  const prefix = load === 'assistance' ? '辅助 ' : load === 'added' ? '+' : '';
  return `${prefix}${set.weight} kg × ${set.reps}`;
}

function movementSet(set: TrainingSet, date: string): TrainingReviewSet {
  return { date, reps: set.reps!, weight: set.load === 'bodyweight' ? null : set.weight };
}

export function summarizeTraining(history: SavedWorkout[], today: string, period: TrainingReviewPeriod, offset: number) {
  const range = trainingReviewRange(today, period, offset);
  const sessions = history.filter(item => range.start <= item.date && item.date <= range.end);
  const reference = history.filter(item => range.previousStart <= item.date && item.date <= range.previousEnd);
  const latest = new Map<string, { best: TrainingReviewSet; sets: NonNullable<TrainingReviewMovement['latestSets']> }>();
  const movements = new Map<string, TrainingReviewMovement>();
  const byPart = new Map<TrainingPart, Map<string, TrainingReviewMovement>>();

  for (const session of history) {
    if (session.date > range.end) continue;
    for (const exercise of session.exercises) {
      const completed = exercise.sets.filter(set => set.completedAt !== null && !set.warmup && validTrainingSet(set));
      for (const load of loads) {
        const sets = completed.filter(set => set.load === load);
        if (!sets.length) continue;
        const set = movementSet(bestTrainingSet({ ...exercise, sets })!, session.date);
        const key = exercise.id + ':' + load;
        const previous = latest.get(key);
        const workSets = period === 'day' ? sets.slice(0, 4).map(item => ({ reps: item.reps!, weight: item.load === 'bodyweight' ? null : item.weight })) : [];
        // Daily reviews compare against a workout before the selected date, even after two sessions that day.
        if (period !== 'day' || session.date < range.start) latest.set(key, { best: set, sets: workSets });
        const name = [...exercise.name].slice(0, 80).join('');
        if (period !== 'day') {
          const entries = byPart.get(session.part) ?? new Map<string, TrainingReviewMovement>();
          const series = entries.get(key)?.recentBest ?? [];
          const recentBest = [...series.filter(item => item.date !== session.date), set].slice(-5);
          entries.set(key, { name, load, latest: set, previous: recentBest.at(-2), recentBest });
          byPart.set(session.part, entries);
        }
        if (session.date < range.start) continue;
        movements.delete(key);
        movements.set(key, { name, load, latest: set, previous: previous?.best,
          latestSets: workSets.length ? workSets : undefined,
          previousSets: previous?.sets.length ? previous.sets : undefined });
      }
    }
  }

  const recent = [...movements.entries()].reverse().map(([id, movement]) => ({ id, movement }));
  const changed = ({ movement: { latest, previous } }: typeof recent[number]) =>
    Boolean(previous && (latest.reps !== previous.reps || latest.weight !== previous.weight));
  const tracked = new Map<string, TrainingReviewMovement>();
  for (const part of trainingParts) {
    const candidates = [...(byPart.get(part) ?? [])].filter(([id, item]) => item.latest.date >= range.start && !tracked.has(id))
      .sort(([, a], [, b]) => b.recentBest!.length - a.recentBest!.length);
    const selected = candidates[0];
    if (selected) tracked.set(...selected);
  }
  const others = recent.filter(item => !tracked.has(item.id));
  const featured = [...[...tracked].map(([id, movement]) => ({ id, movement })),
    ...others.filter(changed), ...others.filter(item => !changed(item))];
  const input: TrainingReviewInput = {
    period, start: range.start, end: range.end, current: totals(sessions),
    previous: period === 'day' || !reference.length ? undefined : totals(reference),
    movements: featured.slice(0, 16).map(item => item.movement),
  };
  return { input, featured, referenceRange: { start: range.previousStart, end: range.previousEnd } };
}
