import { completeTrainingSet, defaultTrainingTemplates, makeTrainingSet, trainingDateKey, trainingPartLabel, trainingParts,
  validTrainingSet, workStats, type ExerciseTemplate, type SavedWorkout, type TrainingExercise, type TrainingLoad,
  type TrainingSet, type TrainingTemplates, type Workout } from './training';

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
type Movement = Pick<ExerciseTemplate, 'name' | 'bodyweight' | 'id'>;

export function replacementChoices(templates: TrainingTemplates, previous: ReadonlyMap<string, TrainingExercise>, workout: Workout) {
  const seen = new Set(workout.exercises.map(item => item.id));
  const result: Movement[] = [];
  for (const item of [...templates[workout.part], ...trainingParts.flatMap(part => templates[part]), ...Array.from(previous.values()).reverse()]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    result.push(item);
  }
  return result;
}

export function replaceRemaining(workout: Workout, exerciseId: string, choice: Movement): Workout {
  const item = workout.exercises.find(entry => entry.id === exerciseId);
  const name = choice.name.trim();
  if (!item || !name || name.length > 60 || !choice.id || workout.exercises.some(other =>
    choice.id === other.id || (sameName(name, other.name) && choice.bodyweight === other.bodyweight))) return workout;
  const done = item.sets.filter(set => set.completedAt !== null);
  if (done.length === item.sets.length || (done.length && workout.exercises.length >= 200)) return workout;
  const next: TrainingExercise = {
    id: choice.id, name, bodyweight: choice.bodyweight, reps: null, rest: item.rest,
    sets: Array.from({ length: item.sets.length - done.length }, () => makeTrainingSet(choice.bodyweight)),
  };
  return { ...workout, exercises: workout.exercises.flatMap(entry => entry !== item ? [entry] :
    done.length ? [{ ...item, sets: done }, next] : [next]) };
}

export function repeatCandidate(item: TrainingExercise) {
  const index = item.sets.findIndex(set => set.completedAt === null);
  const previous = item.sets[index - 1];
  const next = item.sets[index];
  if (!previous || !next || previous.warmup || next.warmup || !validTrainingSet(previous)
    || next.load !== previous.load || (next.weight !== null && next.weight !== previous.weight)
    || (next.reps !== null && next.reps !== previous.reps)) return;
  return { previous, next, index };
}

export function repeatSet(workout: Workout, exerciseId: string, setId: string, now: number) {
  const item = workout.exercises.find(entry => entry.id === exerciseId);
  if (!item) return workout;
  const copy = repeatCandidate(item);
  if (!copy || copy.next.id !== setId || now - copy.previous.completedAt! < 450) return workout;
  const { weight, reps } = copy.previous;
  const current = { ...item, sets: item.sets.map(set => set === copy.next ? { ...set, weight, reps } : set) };
  const updated = { ...workout, exercises: workout.exercises.map(entry => entry === item ? current : entry) };
  return completeTrainingSet(updated, current, current.sets[copy.index]!, now);
}

export function changeRest(workout: Workout, setId: string, delta: number | 'repeat', now: number): Workout {
  const rest = workout.rest;
  if (!rest || rest.setId !== setId) return workout;
  const original = workout.exercises.find(item => item.sets.some(set => set.id === setId))?.rest;
  const end = delta === 'repeat' ? now + (original ?? rest.seconds) * 1000 : Math.max(now, rest.endsAt) + delta * 1000;
  const endsAt = Math.min(now + 3600_000, end);
  return { ...workout, rest: { ...rest, endsAt, seconds: Math.max(1, Math.ceil((endsAt - now) / 1000)) } };
}

type PersonalBest = { name: string; set: TrainingSet; date: string };
export type TrainingBests = Map<string, PersonalBest>;
const recordKey = (item: Movement, mode: TrainingLoad) => JSON.stringify([item.id, item.name.trim().toLowerCase(), mode]);

export function beats(set: TrainingSet, old: TrainingSet) {
  if (set.load === 'bodyweight' || set.weight === old.weight) return set.reps! > old.reps!;
  return set.load === 'assistance' ? set.weight! < old.weight! : set.weight! > old.weight!;
}

export function personalBests(history: Pick<SavedWorkout, 'exercises' | 'date'>[], until?: string) {
  const records: TrainingBests = new Map();
  for (const session of history) {
    if (until && session.date > until) continue;
    for (const item of session.exercises) for (const set of item.sets) {
      if (set.completedAt === null || set.warmup || !validTrainingSet(set)) continue;
      const key = recordKey(item, set.load);
      const old = records.get(key);
      if (!old || beats(set, old.set)) records.set(key, { name: item.name, date: session.date, set });
    }
  }
  return records;
}

export function bestFor(records: TrainingBests, item: Movement, mode: TrainingLoad) {
  return records.get(recordKey(item, mode));
}

export function improvements(workout: Pick<Workout, 'exercises' | 'date'>, records: TrainingBests) {
  return [...personalBests([workout])].flatMap(([key, entry]) => {
    const old = records.get(key);
    return old && beats(entry.set, old.set) ? [{ ...entry, old }] : [];
  });
}

const muscles = ['胸', '背', '肩', '腿', '核心', '手臂'] as const;
const defaultGroups = new Map(trainingParts.flatMap(part => defaultTrainingTemplates[part].map(item =>
  [item.id, { name: item.name, group: trainingPartLabel[part] }] as const)));
function muscle(item: TrainingExercise, session: SavedWorkout) {
  if (/举腿|卷腹|平板支撑|腹肌|核心/.test(item.name)) return '核心';
  const seeded = defaultGroups.get(item.id);
  if (seeded?.name === item.name) return seeded.group;
  if (/二头|三头|弯举(?!腿)|臂屈伸/.test(item.name) && !item.name.includes('腿')) return '手臂';
  if (/肩|平举|反向飞鸟/.test(item.name)) return '肩';
  if (/胸|卧推|俯卧撑/.test(item.name)) return '胸';
  if (/背|划船|引体|下拉/.test(item.name)) return '背';
  if (/腿|臀|蹲|髋|提踵/.test(item.name)) return '腿';
  return trainingPartLabel[session.part];
}

export function muscleWeeks(history: SavedWorkout[], end: string) {
  const date = new Date(end + 'T12:00:00');
  date.setDate(date.getDate() - (date.getDay() + 6) % 7 - 28);
  const weeks = Array.from({ length: 5 }, () => {
    const key = trainingDateKey(date);
    date.setDate(date.getDate() + 7);
    return key;
  });
  const rows = muscles.map(label => ({ label, counts: weeks.map(() => 0) }));
  for (const session of history) {
    if (session.date < weeks[0]! || session.date > end) continue;
    const index = weeks.filter(start => start <= session.date).length - 1;
    for (const item of session.exercises) {
      const row = rows.find(entry => entry.label === muscle(item, session))!;
      row.counts[index] = row.counts[index]! + workStats([item]).sets;
    }
  }
  return { weeks, rows: rows.filter((row, index) => index < 4 || row.counts.some(Boolean)) };
}
