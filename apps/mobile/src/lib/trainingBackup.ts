import type { ExerciseTemplate, SavedWorkout, TrainingExercise, TrainingSet, TrainingTemplates } from './training';
import { trainingParts } from './training';
import { bodyMetrics, trainingGoals, type BodyMeasurement, type TrainingProfile } from './trainingPersonalData';

export type TrainingBackup = {
  version: 1; createdAt: number; workouts: SavedWorkout[]; templates: TrainingTemplates;
  profile?: TrainingProfile; measurements: BodyMeasurement[];
};

const format = 'rovedock-training';
export const maxTrainingBackupBytes = 8_000_000;
const iterations = 600_000;
const encoder = new TextEncoder();
const associatedData = encoder.encode(format + ':1');
const invalid = () => new Error('备份格式不受支持，或者文件已损坏。');

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}

const number = (value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && value.length <= 1000;
const date = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  new Date(value + 'T00:00:00Z').toJSON()?.slice(0, 10) === value;

function each<T>(input: unknown, limit: number, read: (value: unknown) => T): T[] {
  if (!Array.isArray(input) || input.length > limit) throw invalid();
  return input.map(read);
}

function exercise(input: unknown) {
  const { id, name, reps, rest, bodyweight, sets } = object(input);
  if (!text(id) || !text(name) || !(reps === null || number(reps, 1)) || !number(rest, 0, 3600) ||
      typeof bodyweight !== 'boolean') throw invalid();
  return { id, name, reps, rest, bodyweight, sets };
}

function template(input: unknown): ExerciseTemplate {
  const item = exercise(input);
  if (!number(item.sets, 1, 99) || !Number.isInteger(item.sets)) throw invalid();
  return { ...item, sets: item.sets };
}

function workoutSet(input: unknown): TrainingSet {
  const { id, load, weight, reps, warmup, completedAt } = object(input);
  if (!text(id) || (load !== 'weight' && load !== 'bodyweight' && load !== 'added' && load !== 'assistance') ||
      !(weight === null || number(weight)) || !(reps === null || number(reps)) ||
      typeof warmup !== 'boolean' || !(completedAt === null || number(completedAt))) throw invalid();
  return { id, load, weight, reps, warmup, completedAt };
}

function workout(input: unknown): SavedWorkout {
  const { id, revision, part, date: day, startedAt, endedAt, exercises } = object(input);
  if (!text(id) || !number(revision) || (part !== 'chest' && part !== 'back' && part !== 'shoulders' && part !== 'legs') ||
      !date(day) || !number(startedAt) || !number(endedAt, startedAt)) throw invalid();
  const rows = each(exercises, 200, (raw): TrainingExercise => {
    const item = exercise(raw);
    return { ...item, sets: each(item.sets, 500, workoutSet) };
  });
  return { id, revision, part, date: day, startedAt, endedAt, exercises: rows };
}

function measurement(input: unknown): BodyMeasurement {
  const value = object(input);
  if (!date(value.date)) throw invalid();
  const result: BodyMeasurement = { date: value.date };
  for (const { key, min, max } of bodyMetrics) {
    const metric = value[key];
    if (metric !== undefined) {
      if (!number(metric, min, max)) throw invalid();
      result[key] = metric;
    }
  }
  return result;
}

function parseBackup(input: unknown): TrainingBackup {
  const { version, createdAt, workouts, templates, measurements, profile } = object(input);
  if (version !== 1 || !number(createdAt)) throw invalid();
  const savedTemplates = object(templates);
  const parsedTemplates = Object.fromEntries(trainingParts.map(part => [part, each(savedTemplates[part], 200, template)])) as TrainingTemplates;
  let parsedProfile: TrainingProfile | undefined;
  if (profile !== undefined) {
    const { sex, heightCm, startedMonth, goal } = object(profile);
    parsedProfile = {
      sex: sex === 'male' || sex === 'female' ? sex : undefined,
      heightCm: number(heightCm, 50, 280) ? heightCm : undefined,
      startedMonth: typeof startedMonth === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(startedMonth) ? startedMonth : undefined,
      goal: typeof goal === 'string' && Object.hasOwn(trainingGoals, goal) ? goal as TrainingProfile['goal'] : undefined,
      shareWithAnalysis: false,
    };
  }
  return { version, createdAt, workouts: each(workouts, 20_000, workout), templates: parsedTemplates,
    profile: parsedProfile, measurements: each(measurements, 20_000, measurement) };
}

function fromBase64(value: unknown, length?: number) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw invalid();
  const bytes = Uint8Array.from(atob(value), char => char.charCodeAt(0));
  if (length !== undefined && bytes.length !== length) throw invalid();
  return bytes;
}

function toBase64(bytes: Uint8Array) {
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 8192) chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  return btoa(chunks.join(''));
}

async function keyFor(password: string, salt: Uint8Array<ArrayBuffer>) {
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, material,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function encryptTrainingBackup(backup: TrainingBackup, password: string): Promise<string> {
  if (password.length < 8 || password.length > 200) throw new Error('请输入 8–200 个字符的备份口令。');
  const clear = encoder.encode(JSON.stringify(backup));
  if (clear.length > maxTrainingBackupBytes * .74) throw new Error('训练记录过大，无法保存到一个备份文件。');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await keyFor(password, salt);
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: associatedData }, key, clear);
  return JSON.stringify({ format, version: 1, salt: toBase64(salt), iv: toBase64(iv), data: toBase64(new Uint8Array(ciphertext)) });
}

export async function decryptTrainingBackup(file: string, password: string): Promise<TrainingBackup> {
  if (file.length > maxTrainingBackupBytes || !password || password.length > 200) throw invalid();
  try {
    const backup = object(JSON.parse(file));
    if (backup.format !== format || backup.version !== 1) throw invalid();
    const salt = fromBase64(backup.salt, 16);
    const iv = fromBase64(backup.iv, 12);
    const encrypted = fromBase64(backup.data);
    const key = await keyFor(password, salt);
    const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: associatedData }, key, encrypted);
    return parseBackup(JSON.parse(new TextDecoder().decode(clear)));
  } catch { throw new Error('无法打开备份，请核对口令和文件。'); }
}
