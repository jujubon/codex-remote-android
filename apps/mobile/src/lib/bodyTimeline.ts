import type { RemoteConfig } from './configStore';
import {
  loadBodyContext, privateJournal, requestBodyReview,
  type BodyReview, type BodyReviewPart, type BodyReviewProvider, type PhotoAngle,
} from './privateNotes';

export type TimelinePhoto = { noteId: string; photoId: string; date: string };
export type PhotoAngleGroup = { angle: PhotoAngle; photos: TimelinePhoto[] };
export type TimelineProgress = { completed: number; total: number; phase: 'photos' | 'summary'; angle?: PhotoAngle };
export type TimelineReport = { summary: BodyReview; angles?: BodyReviewPart[] };

// Repeat the last image of each batch to connect adjacent periods.
function splitPhotos(photos: TimelinePhoto[], size: number) {
  const batches: { photos: TimelinePhoto[]; newPhotos: number }[] = [];
  for (let start = 0; start < photos.length;) {
    const batch = photos.slice(start, start + size);
    batches.push({ photos: batch, newPhotos: batch.length - Number(start > 0) });
    if (start + size >= photos.length) break;
    start += size - 1;
  }
  return batches;
}

export function createPhotoTimeline(config: RemoteConfig, groups: PhotoAngleGroup[], options: {
  batchSize: number; timeline: boolean; provider: BodyReviewProvider; includeTraining: boolean;
}) {
  const batchSize = Math.max(2, options.batchSize);
  const total = groups.reduce((sum, group) => sum + group.photos.length, 0);
  const dates = groups.flatMap(group => group.photos.map(photo => photo.date)).sort();
  const plan = groups.map(group => ({ ...group, batches: splitPhotos(group.photos, batchSize) }));
  const auth = { provider: options.provider, cloudConsent: options.provider !== 'local' };
  const saved = new Map<string, BodyReview>();
  let completed = 0;
  let context: Awaited<ReturnType<typeof loadBodyContext>> | undefined;
  const singleBatch = plan.length === 1 && plan[0]!.batches.length === 1;

  return async (signal: AbortSignal, onProgress: (progress: TimelineProgress) => void): Promise<TimelineReport> => {
    if (options.includeTraining && !context) context = await loadBodyContext(dates[0]!, dates.at(-1)!);

    async function summarize(key: string, parts: BodyReviewPart[], final: boolean) {
      signal.throwIfAborted();
      const previous = saved.get(key);
      if (previous) return previous;
      onProgress({ completed, total, phase: 'summary' });
      const report = await requestBodyReview(config, { ...auth, kind: 'timeline-summary', parts, training: final ? context : undefined });
      saved.set(key, report);
      signal.throwIfAborted();
      return report;
    }

    const angleParts = new Map<PhotoAngle, BodyReviewPart[]>();
    for (const { angle, batches } of plan) {
      const parts: BodyReviewPart[] = [];
      for (const [index, batch] of batches.entries()) {
        signal.throwIfAborted();
        const key = angle + ':batch:' + index;
        const batchDates = batch.photos.map(photo => photo.date);
        let report = saved.get(key);
        if (!report) {
          onProgress({ completed, total, phase: 'photos', angle });
          const images = await Promise.all(batch.photos.map(async ({ noteId, photoId }) =>
            (await privateJournal.photo({ noteId, photoId })).data));
          signal.throwIfAborted();
          report = await requestBodyReview(config, {
            ...auth, kind: options.timeline && !singleBatch ? 'timeline-batch' : undefined,
            angle, dates: batchDates, images, training: singleBatch ? context : undefined,
          });
          saved.set(key, report);
          completed += batch.newPhotos;
          signal.throwIfAborted();
        }
        parts.push({ angle, start: batchDates[0]!, end: batchDates.at(-1)!, report });
      }
      angleParts.set(angle, parts);
    }
    const angleReports: BodyReviewPart[] = [];
    for (const [angle, batchParts] of angleParts) {
      let parts = batchParts;
      // Bound the amount of text in each synthesis request regardless of library size.
      for (let level = 0; parts.length > 1; level++) {
        const reduced: BodyReviewPart[] = [];
        for (let start = 0; start < parts.length; start += 8) {
          const children = parts.slice(start, start + 8);
          const first = children[0]!;
          const final = plan.length === 1 && parts.length <= 8;
          const report = children.length === 1 ? first.report : await summarize(angle + ':summary:' + level + ':' + start, children, final);
          reduced.push({ angle, start: first.start, end: children.at(-1)!.end, report });
        }
        parts = reduced;
      }
      angleReports.push(parts[0]!);
    }
    signal.throwIfAborted();
    if (angleReports.length === 1) return { summary: angleReports[0]!.report };
    return { summary: await summarize('all-angles', angleReports, true), angles: angleReports };
  };
}
