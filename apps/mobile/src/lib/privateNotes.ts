import type { NoteCover, NotePaper } from './noteStationery';
import { Capacitor, registerPlugin } from '@capacitor/core';
import type { TrainingPhotoEvidence } from '@codex-mobile/protocol';
import type { RemoteConfig } from './configStore';
import { deviceRequest } from './deviceTools';
import { completedSets } from './training';
import { loadTraining, loadTrainingPersonalData } from './trainingStore';

export const photoAngles = { front: '正面', side: '侧面', back: '背面' };
export type PhotoAngle = keyof typeof photoAngles;
export type NotePhoto = { id: string; angle: PhotoAngle };
export type NoteText = { id: string; title: string; text: string; editedAt: number };
export type Note = {
  id: string;
  kind: 'note' | 'body';
  title: string;
  text: string;
  date: string;
  editedAt: number;
  pinned: boolean;
  folder?: string;
  tags?: string[];
  paper?: NotePaper;
  cover?: NoteCover;
  photos: NotePhoto[];
};
export type BodyReview = { observations: string; limits: string; next: string };
export type BodyReviewProvider = 'local' | 'antigravity' | 'copilot';
export type BodyReviewAvailability = { available: boolean; maxPhotos?: number; timeline?: boolean; providers?: Record<BodyReviewProvider, boolean> };
export type BodyReviewPart = { angle: PhotoAngle; start: string; end: string; report: BodyReview };

export const privateJournal = registerPlugin<{
  mailDraft(input: { scope: string; operation: 'read' | 'write' | 'discard' | 'clear' | 'clearAll'; id?: string; text?: string }): Promise<{ text?: string }>;
  dictate(): Promise<{ text: string }>;
  trainingObservation(input: { scope: string; clear?: boolean; evidence?: TrainingPhotoEvidence; noteIds?: string[] }): Promise<{ evidence?: TrainingPhotoEvidence }>;
  list(input?: { trash?: boolean; includeTrash?: boolean }): Promise<{ notes: Note[]; draftIds?: string[] }>;
  journalShelf(input: { operation: 'drafts' } | { operation: 'history'; id: string }): Promise<{ items: NoteText[]; skipped?: number }>;
  journalShelf(input: { operation: 'trash' | 'restore' | 'discard'; id: string } | { operation: 'draft'; id: string; draft: NoteText }): Promise<void>;
  photo(input: { noteId: string; photoId: string }): Promise<{ data: string }>;
  exportPhoto(input: { noteId: string; photoId: string }): Promise<void>;
  save(input: { note: Note; images: { id: string; data: string }[]; insertOnly?: boolean }): Promise<{ skipped?: boolean } | void>;
  remove(input: { id: string }): Promise<void>;
  openVault(): Promise<void>;
}>('PrivateJournal');

export const supportsPrivateNotes = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('PrivateJournal');
export const photoUrl = (data: string) => 'data:image/jpeg;base64,' + data;

function readJpeg(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error('无法读取照片。'));
    reader.readAsDataURL(blob);
  });
}

export async function encodeNotePhoto(source: Blob, cropTop = 0) {
  if (!source.size || source.size > 30_000_000) throw new Error('请选择 30 MB 以内的照片。');
  const bitmap = await createImageBitmap(source);
  const canvas = document.createElement('canvas');
  try {
    const y = Math.floor(bitmap.height * cropTop);
    const height = bitmap.height - y;
    const scale = Math.min(1, 1280 / Math.max(bitmap.width, height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('照片无法处理。');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, y, bitmap.width, height, 0, 0, canvas.width, canvas.height);
    for (const quality of [.82, .66, .48]) {
      const jpeg = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (jpeg?.size && jpeg.size <= 750_000) return readJpeg(jpeg);
    }
    throw new Error('这张照片处理后仍然太大，请重新选择。');
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}

export async function loadBodyContext(first: string, second: string) {
  const [training, personal] = await Promise.all([loadTraining(), loadTrainingPersonalData()]);
  const start = first < second ? first : second;
  const end = first < second ? second : first;
  const sessions = training.history.filter(item => item.date >= start && item.date <= end);
  return {
    sessions: sessions.length,
    workSets: sessions.reduce((total, item) => total + completedSets(item.exercises).filter(set => !set.warmup).length, 0),
    measurements: personal.measurements.filter(item => item.date >= start && item.date <= end)
      .sort((a, b) => a.date.localeCompare(b.date)).slice(-30)
      .map(({ date, weightKg, waistCm }) => ({ date, weightKg, waistCm })),
  };
}

export async function requestBodyReview(config: RemoteConfig, input: {
  provider: BodyReviewProvider; cloudConsent: boolean;
  training?: Awaited<ReturnType<typeof loadBodyContext>>;
} & ({
  kind?: 'timeline-batch'; dates: string[]; images: string[]; angle: PhotoAngle;
} | {
  kind: 'timeline-summary'; parts: BodyReviewPart[];
})) {
  const result = await deviceRequest<BodyReview>(config, 'body-review', input);
  if (!result.observations || !result.limits || !result.next) throw new Error('模型没有返回完整分析。');
  return result;
}

export const checkBodyReview = (config: RemoteConfig) => deviceRequest<BodyReviewAvailability>(config, 'body-review');
