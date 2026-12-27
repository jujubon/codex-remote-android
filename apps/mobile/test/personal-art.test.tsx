import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { NoteStationery } from '../src/components/NoteStationery';
import { PersonalArt } from '../src/components/PersonalArt';
import { TrainingLandscape } from '../src/components/TrainingArt';
import { SessionTrends } from '../src/components/TrainingProgress';
import { noteCoverImage, noteCovers } from '../src/lib/noteStationery';
import { parsePersonalPart, personalParts, previewPersonal } from '../src/lib/personalBackup';
import { personalMotionAllowed } from '../src/lib/personalMotion';
import { privateJournal } from '../src/lib/privateNotes';
import { beginWorkout, completeTrainingSet, defaultTrainingTemplates, finishWorkout } from '../src/lib/training';

vi.mock('../src/lib/privateNotes', () => ({ privateJournal: { list: vi.fn(), photo: vi.fn() } }));
const note = { kind: 'note' as const, id: '64fd19bc-8200-4d8b-8daa-3704cd5201a1', title: 'test-title',
  date: '2026-11-10', editedAt: 1, pinned: false, text: 'test-body', photos: [] };
afterEach(() => vi.unstubAllGlobals());

it('round-trips stationery inside a personal archive without adding or exporting photos', async () => {
  const decorated = { ...note, paper: 'sage' as const, cover: 'night' as const };
  vi.mocked(privateJournal.list).mockResolvedValueOnce({ notes: [decorated] }).mockResolvedValueOnce({ notes: [] });
  const result = await personalParts({ note: true, body: false, training: false, todos: false }, 'fixture-key').next();
  const preview = await previewPersonal(new File([result.value!], 'fixture.json'), 'fixture-key');
  expect(preview.entries).toEqual([{ note: decorated, images: [] }]);
  expect(privateJournal.photo).not.toHaveBeenCalled();
});

it('preserves legacy notes and ignores unknown styles, imported URLs and paths', () => {
  for (const value of [undefined, '../x', 'https://invalid.example', 'data:image/jpeg;base64,fake', '__proto__', 1]) {
    const part = parsePersonalPart({ createdAt: 1, entries: [{note:{...note, cover: value, paper: value}, images: []}] });
    expect(part.entries[0]?.note).toEqual(note);
    expect(noteCoverImage(value)).toBeUndefined();
  }
  for (const name of noteCovers) expect(noteCoverImage(name)).toBe('url("/themes/' + name + '.webp")');
});

it('keeps paper and cover choices independently labelled and reversible', () => {
  const html = renderToStaticMarkup(<NoteStationery disabled={false} paper="rose" cover="forest" onChange={vi.fn()} />);
  expect(html.match(/aria-pressed="true"/g)).toHaveLength(2);
  expect(html).toContain('浅桃');
  expect(html).toContain('无封面');
  expect(html).toContain('素纸');
  expect(html).not.toMatch(/https?:\/\//);
});

it('keeps all decorative assets local, out of focus order and screen readers', () => {
  for (const kind of ['run', 'training', 'camera', 'journal', 'checklist', 'mail'] as const) {
    const html = renderToStaticMarkup(<PersonalArt kind={kind} />);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('focusable="false"');
    expect(html).not.toMatch(/<animate|https?:\/\//);
  }
});

it('illustrates the selected training scene locally and keeps the original custom and classic artwork', () => {
  for (const scene of ['forest', 'lake', 'night'] as const) {
    const html = renderToStaticMarkup(<TrainingLandscape scene={scene} />);
    expect(html).toContain(`data-landscape="${scene}"`);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('focusable="false"');
    expect(html).toContain('var(--art-ink)');
    expect(html).not.toMatch(/<animate|<image|https?:\/\//);
  }
  for (const scene of ['classic', 'custom'] as const) {
    const html = renderToStaticMarkup(<TrainingLandscape scene={scene} />);
    expect(html).toContain('data-art="run"');
    expect(html).not.toContain('data-landscape');
  }
});

it('plots actual sets for recent sessions and leaves their numeric labels intact', () => {
  function record(sets: number) {
    const start = Date.UTC(2026, 10, sets);
    let workout = beginWorkout('chest', defaultTrainingTemplates.chest, [], start);
    for (let i = 0; i < sets; i++) {
      const exercise = workout.exercises[0];
      const set = exercise.sets[i];
      set.weight = 40;
      set.reps = 8;
      workout = completeTrainingSet(workout, exercise, set, start + 100 + i);
    }
    return finishWorkout(workout, start + 10000)!;
  }
  const view = renderToStaticMarkup(<SessionTrends history={[record(1), record(2)]} onReview={vi.fn()} />);
  expect(view).toMatch(/height:50%.*1 组/);
  expect(view).toMatch(/height:100%.*2 组/);
});

it('respects both in-app motion choice and the system setting', () => {
  const dataset = { motion: 'off' };
  const media = { matches: false };
  vi.stubGlobal('document', { documentElement: { dataset } });
  vi.stubGlobal('window', { matchMedia: () => media });
  expect(personalMotionAllowed()).toBe(false);
  dataset.motion = 'on';
  expect(personalMotionAllowed()).toBe(true);
  media.matches = true;
  expect(personalMotionAllowed()).toBe(false);
});
