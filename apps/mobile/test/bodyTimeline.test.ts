import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPhotoTimeline, type PhotoAngleGroup, type TimelineProgress } from '../src/lib/bodyTimeline';
import { loadBodyContext, privateJournal, requestBodyReview } from '../src/lib/privateNotes';

vi.mock('../src/lib/privateNotes', () => ({
  loadBodyContext: vi.fn(),
  privateJournal: { photo: vi.fn() },
  requestBodyReview: vi.fn(),
}));

const config = { serverUrl: 'https://example.test', pairingToken: 'unused-in-fixture' };
const report = { observations: '趋势', limits: '光线', next: '下次记录' };
const options = { provider: 'copilot', batchSize: 6, timeline: true, includeTraining: false } as const;
function photos(count: number, angle: PhotoAngleGroup['angle'] = 'front') {
  return { angle, photos: Array.from({ length: count }, (_, index) => ({
    date: new Date(Date.UTC(2026, 9, index + 1)).toISOString().slice(0, 10),
    photoId: angle + index, noteId: String(index),
  })) };
}

describe('full progress photo review', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(privateJournal.photo).mockImplementation(async ({ photoId }) => ({ data: photoId }));
    vi.mocked(requestBodyReview).mockResolvedValue(report);
  });

  it('includes the entire timeline, keeps batches bounded and summarizes across angles', async () => {
    const front = photos(47);
    const side = photos(1, 'side');
    const back = photos(3, 'back');
    const progress: TimelineProgress[] = [];
    const run = createPhotoTimeline(config, [front, side, back], options);
    const result = await run(new AbortController().signal, value => progress.push(value));
    expect(result.angles?.map(part => part.angle)).toEqual(['front', 'side', 'back']);
    expect(result.summary).toEqual(report);
    const calls = vi.mocked(requestBodyReview).mock.calls.map(([, input]) => input);
    const batches = calls.flatMap(input => 'images' in input ? [input.images] : []);
    expect(batches.every(batch => batch.length <= 6)).toBe(true);
    expect(batches[0]?.at(-1)).toEqual(batches[1]?.[0]);
    expect([...new Set(batches.flat())]).toEqual([...front.photos, ...side.photos, ...back.photos].map(photo => photo.photoId));
    const summaries = calls.flatMap(input => 'parts' in input ? [input.parts] : []);
    expect(summaries.length).toBeGreaterThan(1);
    expect(summaries.every(parts => parts.length <= 8)).toBe(true);
    expect(summaries.at(-1)?.map(part => part.angle)).toEqual(['front', 'side', 'back']);
    expect(progress.at(-1)).toEqual({ completed: 51, total: 51, phase: 'summary' });
    expect(calls.every(input => input.provider === 'copilot' && input.cloudConsent)).toBe(true);
    expect(loadBodyContext).not.toHaveBeenCalled();
  });

  it('checks for cancellation between batches and resumes only unfinished steps', async () => {
    const abort = new AbortController();
    const run = createPhotoTimeline(config, [photos(12)], options);
    vi.mocked(requestBodyReview).mockImplementationOnce(async () => {
      abort.abort();
      return report;
    });
    await expect(run(abort.signal, () => undefined)).rejects.toMatchObject({ name: 'AbortError' });
    expect(requestBodyReview).toHaveBeenCalledTimes(1);
    expect(privateJournal.photo).toHaveBeenCalledTimes(6);

    vi.mocked(requestBodyReview).mockRejectedValueOnce(new Error('Connection interrupted'));
    await expect(run(new AbortController().signal, () => undefined)).rejects.toThrow('Connection interrupted');
    await expect(run(new AbortController().signal, () => undefined)).resolves.toEqual({ summary: report });
    const calls = vi.mocked(requestBodyReview).mock.calls.map(([, input]) => input);
    expect(calls.filter(input => 'images' in input && input.images.includes('front0'))).toHaveLength(1);
    expect(calls[1]).toEqual(calls[2]);
  });
});
