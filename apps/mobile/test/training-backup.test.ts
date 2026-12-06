import { expect, it } from 'vitest';
import { beginWorkout, defaultTrainingTemplates, finishWorkout } from '../src/lib/training';
import { decryptTrainingBackup, encryptTrainingBackup, type TrainingBackup } from '../src/lib/trainingBackup';

it('round-trips training data and removes restored consent to share it with analysis', async () => {
  const time = new Date(2026, 11, 6, 10).getTime();
  const saved = finishWorkout(beginWorkout('chest', defaultTrainingTemplates.chest, [], time), time + 1000);
  const data: TrainingBackup = { version: 1, createdAt: time, templates: defaultTrainingTemplates, workouts: [saved],
    profile: { heightCm: 173, shareWithAnalysis: true }, measurements: [{ date: '2026-12-06', waistCm: 75 }] };
  const encrypted = await encryptTrainingBackup(data, 'example-only');
  expect(encrypted).not.toContain('waistCm');
  await expect(decryptTrainingBackup(encrypted, 'incorrect')).rejects.toThrow('核对口令');
  await expect(decryptTrainingBackup(encrypted, 'example-only')).resolves.toEqual({
    ...data, profile: { heightCm: 173, shareWithAnalysis: false },
  });
});
