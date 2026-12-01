import type { TrainingReviewText } from '@codex-mobile/protocol';
import { defaultTrainingTemplates, upgradeTrainingTemplateGroups, type SavedWorkout, type TrainingTemplates, type Workout } from './training';

let database: Promise<IDBDatabase> | undefined;
export class TrainingDatabaseBlockedError extends Error {}

function openTrainingDatabase() {
  return database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('codex-mobile-training', 3);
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
      const read = settings.get('templates');
      read.onsuccess = () => {
        if (read.result) settings.put(upgradeTrainingTemplateGroups(read.result, event.oldVersion), 'templates');
      };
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

export type SavedTrainingReview = { snapshot: string; text: TrainingReviewText };

export async function loadTrainingReview(key: string): Promise<SavedTrainingReview | undefined> {
  const db = await openTrainingDatabase();
  const transaction = db.transaction('settings');
  const result = transaction.objectStore('settings').get('review:' + key);
  await finish(transaction);
  return result.result;
}

export async function saveTrainingReview(key: string, review: SavedTrainingReview) {
  const db = await openTrainingDatabase();
  const transaction = db.transaction('settings', 'readwrite');
  transaction.objectStore('settings').put(review, 'review:' + key);
  await finish(transaction);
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
