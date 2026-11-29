export const trainingParts = ['chest', 'back', 'shoulders', 'legs'] as const;
export type TrainingPart = typeof trainingParts[number];
export const trainingPartLabel: Record<TrainingPart, string> = { chest: '胸', back: '背', shoulders: '肩', legs: '腿' };

export type TrainingLoad = 'weight' | 'bodyweight' | 'added' | 'assistance';
export type ExerciseTemplate = {
  id: string;
  name: string;
  sets: number;
  reps: number | null;
  rest: number;
  bodyweight: boolean;
};
export type TrainingTemplates = Record<TrainingPart, ExerciseTemplate[]>;
export type TrainingSet = {
  id: string;
  weight: number | null;
  reps: number | null;
  load: TrainingLoad;
  warmup: boolean;
  completedAt: number | null;
};
export type TrainingExercise = Omit<ExerciseTemplate, 'sets'> & { sets: TrainingSet[] };
export type TrainingRest = { setId: string; endsAt: number; seconds: number };
export type Workout = {
  id: string;
  revision: number;
  part: TrainingPart;
  date: string;
  startedAt: number;
  exercises: TrainingExercise[];
  rest: TrainingRest | null;
};
export type SavedWorkout = Omit<Workout, 'rest'> & { endedAt: number };

export const defaultTrainingSets = 4;

function exercise(id: string, name: string, rest: number, bodyweight = false): ExerciseTemplate {
  return { id, name, rest, bodyweight, sets: defaultTrainingSets, reps: null };
}

const abs = exercise('hanging-leg-raise', '悬垂举腿', 60, true);
export const defaultTrainingTemplates: TrainingTemplates = {
  chest: [
    exercise('bench-press', '卧推', 120), exercise('horizontal-press', '水平器械推胸', 120),
    exercise('chest-fly', '夹胸', 75), exercise('incline-machine-press', '上斜器械推胸', 120),
    exercise('chest-dip', '双杠臂屈伸', 120, true), abs,
  ],
  back: [
    exercise('seated-row', '坐姿划船', 120), exercise('bent-over-row', '俯身划船', 120),
    exercise('lat-pulldown', '高位下拉', 120), exercise('pull-up', '引体向上', 120, true),
    exercise('straight-bar-pulldown', '直杆直臂下压', 75), abs,
  ],
  shoulders: [
    exercise('dumbbell-press', '哑铃肩上推举', 120), exercise('lateral-raise', '哑铃侧平举', 60),
    exercise('reverse-fly', '反向飞鸟', 75), exercise('front-raise', '哑铃前平举', 60),
    exercise('machine-shoulder-press', '器械肩上推举', 120), abs,
  ],
  legs: [
    exercise('barbell-squat', '杠铃深蹲', 180), exercise('leg-extension', '坐姿腿屈伸', 90),
    exercise('hip-adduction', '器械髋内收', 75), exercise('leg-curl', '器械腿弯举', 90),
    exercise('split-squat', '保加利亚分腿蹲', 120), abs,
  ],
};

export function upgradeTrainingTemplateGroups(templates: TrainingTemplates, previousVersion: number): TrainingTemplates {
  const updated = { ...templates };
  for (const part of trainingParts) {
    updated[part] = templates[part].map(item => {
      const seeded = defaultTrainingTemplates[part].find(candidate => candidate.id === item.id);
      const previousSets = item.id === abs.id ? 1 : previousVersion === 1 ? 3 : undefined;
      if (!seeded || item.sets !== previousSets || item.name !== seeded.name
        || item.rest !== seeded.rest || item.reps !== seeded.reps || item.bodyweight !== seeded.bodyweight) return item;
      return { ...item, sets: seeded.sets };
    });
  }
  return updated;
}

export function trainingDateKey(date: Date): string {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((value, index) => index ? String(value).padStart(2, '0') : String(value)).join('-');
}

function dayAfter(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  return trainingDateKey(new Date(year!, month! - 1, day! + 1));
}

export function nextTrainingPart(history: SavedWorkout[], day: string): TrainingPart | 'rest' {
  const last = history.at(-1);
  if (!last) return 'chest';
  if (last.part === 'legs') return day <= dayAfter(last.date) ? 'rest' : 'chest';
  return trainingParts[trainingParts.indexOf(last.part) + 1]!;
}

export function completedSets(exercises: TrainingExercise[]): TrainingSet[] {
  return exercises.flatMap(item => item.sets.filter(set => set.completedAt !== null));
}

export function lastExercise(history: SavedWorkout[], exerciseId: string): TrainingExercise | undefined {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const found = history[index]!.exercises.find(item => item.id === exerciseId && item.sets.some(set => set.completedAt !== null));
    if (found) return found;
  }
}

export function makeTrainingSet(bodyweight: boolean, defaults?: Pick<TrainingSet, 'weight' | 'reps' | 'load' | 'warmup'>): TrainingSet {
  const load = defaults?.load ?? (bodyweight ? 'bodyweight' : 'weight');
  return { id: crypto.randomUUID(), load, weight: defaults?.weight ?? null,
    reps: defaults?.reps ?? null, warmup: defaults?.warmup ?? false, completedAt: null };
}

export function beginWorkout(part: TrainingPart, template: ExerciseTemplate[], history: SavedWorkout[], now: number): Workout {
  const date = trainingDateKey(new Date(now));
  return {
    id: crypto.randomUUID(), revision: 0, part, date, startedAt: now, rest: null,
    exercises: template.map(item => {
      const last = lastExercise(history, item.id);
      return { ...item, sets: Array.from({ length: item.sets }, (_, index) => {
        const recorded = last?.sets[index];
        const initial = makeTrainingSet(item.bodyweight, recorded?.completedAt != null ? recorded : undefined);
        return { ...initial, reps: initial.reps ?? item.reps };
      }) };
    }),
  };
}

export function updateWorkoutSet(workout: Workout, exerciseId: string, setId: string, change: Partial<Omit<TrainingSet, 'id'>>): Workout {
  return { ...workout, exercises: workout.exercises.map(item => item.id !== exerciseId ? item :
    { ...item, sets: item.sets.map(set => set.id === setId ? { ...set, ...change } : set) }) };
}

export function validTrainingSet(set: TrainingSet): boolean {
  return Number.isInteger(set.reps) && set.reps! > 0 &&
    (set.load === 'bodyweight' || (set.weight !== null && Number.isFinite(set.weight) && set.weight >= 0));
}

export function completeTrainingSet(workout: Workout, item: TrainingExercise, set: TrainingSet, now: number): Workout {
  if (set.completedAt !== null || !validTrainingSet(set)) return workout;
  return {
    ...updateWorkoutSet(workout, item.id, set.id, { completedAt: now }),
    rest: item.rest > 0 ? { setId: set.id, seconds: item.rest, endsAt: now + item.rest * 1000 } : null,
  };
}

export function finishWorkout(workout: Workout, now: number): SavedWorkout {
  const { rest: _rest, ...record } = workout;
  return { ...record, endedAt: Math.max(now, workout.startedAt) };
}

export function trainingDuration(ms: number): string {
  const minutes = Math.floor(Math.max(ms, 0) / 60_000);
  return minutes < 60 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
}

export function trainingSetLabel(set: TrainingSet): string {
  const prefix = set.load === 'assistance' ? '辅助 ' : set.load === 'added' ? '+' : '';
  return set.load === 'bodyweight' ? `${set.reps} 次` : `${prefix}${set.weight} kg × ${set.reps}`;
}

export function workStats(exercises: TrainingExercise[]) {
  const sets = completedSets(exercises).filter(set => !set.warmup);
  return { sets: sets.length, volume: sets.reduce((total, set) => total +
    (set.load === 'weight' || set.load === 'added' ? (set.weight ?? 0) * (set.reps ?? 0) : 0), 0) };
}

export function bestTrainingSet(item: TrainingExercise): TrainingSet | undefined {
  return item.sets.filter(set => set.completedAt !== null && !set.warmup).reduce<TrainingSet | undefined>((best, set) => {
    if (!best) return set;
    if (set.load !== best.load) {
      const priority: Record<TrainingLoad, number> = { assistance: 0, bodyweight: 1, added: 2, weight: 2 };
      return priority[set.load] > priority[best.load] ? set : best;
    }
    const difference = (set.weight ?? 0) - (best.weight ?? 0);
    if (difference) return (set.load === 'assistance' ? difference < 0 : difference > 0) ? set : best;
    return (set.reps ?? 0) > (best.reps ?? 0) ? set : best;
  }, undefined);
}
