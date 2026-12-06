import { defaultTrainingTemplates, upgradeTrainingTemplateGroups, type SavedWorkout, type TrainingTemplates, type Workout } from './training';
import type { BodyMeasurement, TrainingPersonalData, TrainingProfile } from './trainingPersonalData';
import type { TrainingBackup } from './trainingBackup';

let database: Promise<IDBDatabase> | undefined;
export class TrainingDatabaseBlockedError extends Error {}

function openTrainingDatabase() {
  return database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('codex-mobile-training', 4);
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(new TrainingDatabaseBlockedError('训练记录仍在被其他页面使用。关闭其他页面后，可重新读取。'));
    };
    request.onupgradeneeded = event => {
      if (blocked) { request.transaction?.abort(); return; }
      if (event.oldVersion === 0) {
        request.result.createObjectStore('settings');
        request.result.createObjectStore('history', { keyPath: 'id' });
        return;
      }
      const settings = request.transaction!.objectStore('settings');
      // Version 4 drops only generated reports. Training history and the active workout remain in place.
      settings.delete(IDBKeyRange.bound('review:', 'review;', false, true));
      if (event.oldVersion < 3) {
        const read = settings.get('templates');
        read.onsuccess = () => {
          if (read.result) settings.put(upgradeTrainingTemplateGroups(read.result, event.oldVersion), 'templates');
        };
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) { db.close(); return; }
      db.onversionchange = () => { db.close(); database = undefined; };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch(error => { database = undefined; throw error; });
}

function finish(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('训练记录写入被中断。'));
  });
}

export async function loadTraining(): Promise<{ templates: TrainingTemplates; active: Workout | null; history: SavedWorkout[] }> {
  const db = await openTrainingDatabase();
  const transaction = db.transaction(['settings', 'history']);
  const settings = transaction.objectStore('settings');
  const templates = settings.get('templates');
  const active = settings.get('active');
  const history = transaction.objectStore('history').getAll();
  await finish(transaction);
  return {
    templates: templates.result ?? defaultTrainingTemplates,
    active: active.result ?? null,
    history: (history.result as SavedWorkout[]).sort((left, right) => left.startedAt - right.startedAt),
  };
}

export async function saveTrainingTemplates(templates: TrainingTemplates) {
  const db = await openTrainingDatabase();
  const transaction = db.transaction('settings', 'readwrite');
  transaction.objectStore('settings').put(templates, 'templates');
  await finish(transaction);
}

export async function loadTrainingPersonalData(): Promise<TrainingPersonalData> {
  const db = await openTrainingDatabase();
  const transaction = db.transaction('settings');
  const settings = transaction.objectStore('settings');
  const profile = settings.get('profile');
  const measurements = settings.get('bodyMeasurements');
  await finish(transaction);
  return {
    profile: profile.result ?? { shareWithAnalysis: false },
    measurements: measurements.result ?? [],
  };
}

export async function saveTrainingProfile(profile: TrainingProfile) {
  const db = await openTrainingDatabase();
  const transaction = db.transaction('settings', 'readwrite');
  transaction.objectStore('settings').put(profile, 'profile');
  await finish(transaction);
}

export async function saveBodyMeasurement(entry: BodyMeasurement): Promise<BodyMeasurement[]> {
  const db = await openTrainingDatabase();
  const transaction = db.transaction('settings', 'readwrite');
  const settings = transaction.objectStore('settings');
  const request = settings.get('bodyMeasurements');
  let measurements: BodyMeasurement[] = [];
  request.onsuccess = () => {
    const previous = (request.result as BodyMeasurement[] | undefined) ?? [];
    measurements = [...previous.filter(item => item.date !== entry.date), entry].sort((a, b) => a.date.localeCompare(b.date));
    settings.put(measurements, 'bodyMeasurements');
  };
  await finish(transaction);
  return measurements;
}

export async function saveActiveTraining(workout: Workout, previous: Workout | null) {
  const db = await openTrainingDatabase();
  const transaction = db.transaction('settings', 'readwrite');
  const settings = transaction.objectStore('settings');
  const request = settings.get('active');
  request.onsuccess = () => {
    const stored = request.result as Workout | undefined;
    if (stored?.id !== previous?.id || stored?.revision !== previous?.revision) transaction.abort();
    else settings.put(workout, 'active');
  };
  await finish(transaction);
}

export async function closeActiveTraining(previous: Workout, workout?: SavedWorkout) {
  const db = await openTrainingDatabase();
  const transaction = db.transaction(['settings', 'history'], 'readwrite');
  const settings = transaction.objectStore('settings');
  const active = settings.get('active');
  active.onsuccess = () => {
    const stored = active.result as Workout | undefined;
    if (stored?.id !== previous.id || stored?.revision !== previous.revision) {
      transaction.abort();
      return;
    }
    if (workout) transaction.objectStore('history').put(workout);
    settings.delete('active');
  };
  await finish(transaction);
}

export async function readTrainingBackup(): Promise<TrainingBackup> {
  const db = await openTrainingDatabase();
  const transaction = db.transaction(['settings', 'history']);
  const settings = transaction.objectStore('settings');
  const templates = settings.get('templates');
  const profile = settings.get('profile');
  const measurements = settings.get('bodyMeasurements');
  const history = transaction.objectStore('history').getAll();
  await finish(transaction);
  return { version: 1, createdAt: Date.now(), workouts: history.result, templates: templates.result ?? defaultTrainingTemplates,
    profile: profile.result, measurements: measurements.result ?? [] };
}

export async function restoreTrainingBackup(backup: TrainingBackup, apply: boolean) {
  const db = await openTrainingDatabase();
  const transaction = db.transaction(['settings', 'history'], apply ? 'readwrite' : 'readonly');
  const settings = transaction.objectStore('settings');
  const history = transaction.objectStore('history');
  const workoutIds = history.getAllKeys();
  const savedMeasurements = settings.get('bodyMeasurements');
  const templates = settings.getKey('templates');
  const profile = settings.getKey('profile');
  const result = { workouts: 0, measurements: 0, templates: false, profile: false };
  const requests = [workoutIds, savedMeasurements, templates, profile];
  let ready = requests.length;
  for (const request of requests) request.onsuccess = () => {
    if (--ready !== 0) return;
    const ids = new Set(workoutIds.result);
    for (const record of backup.workouts) {
      if (ids.has(record.id)) continue;
      ids.add(record.id);
      result.workouts++;
      if (apply) history.add(record);
    }
    const stored = (savedMeasurements.result as BodyMeasurement[] | undefined) ?? [];
    const byDay = new Map(stored.map(entry => [entry.date, entry]));
    for (const entry of backup.measurements) {
      if (byDay.has(entry.date)) continue;
      byDay.set(entry.date, entry);
      result.measurements++;
    }
    result.templates = templates.result === undefined;
    result.profile = profile.result === undefined && !!backup.profile;
    if (apply) {
      if (result.measurements) settings.put([...byDay.values()].sort((a, b) => a.date.localeCompare(b.date)), 'bodyMeasurements');
      if (result.templates) settings.put(backup.templates, 'templates');
      if (result.profile) settings.put(backup.profile, 'profile');
    }
  };
  await finish(transaction);
  return result;
}
