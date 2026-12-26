import { it, expect } from 'vitest';
import { noteMatches, noteTags, organizeNote, appendDictation } from '../src/lib/noteActions';
import type { Note } from '../src/lib/privateNotes';
const sample: Note = { id: 'x', kind: 'note', title: '论文', text: 'coding', date: '2026-10-21',
  editedAt: 1, photos: [], pinned: false };
it('keeps old notes searchable and excludes private body records', () => {
  expect(noteMatches(sample,'code')).toBe(false);
  expect(noteMatches(sample,'CODING')).toBe(true);
  expect(noteMatches({ ...sample, kind: 'body' }, '')).toBe(false);
  const tags = noteTags('#实验  实验、复核,草稿');
  expect(tags).toEqual(['实验','复核','草稿']);
  expect(noteMatches({ ...sample, folder: '项目', tags }, '复核', '项目', '实验')).toBe(true);
  expect(noteMatches({ ...sample, folder: '项目', tags }, '', '其他')).toBe(false);
});
it('dictation never replaces or silently truncates existing content', () => {
  expect(appendDictation('one','two')).toBe('one\ntwo');
  expect(appendDictation('保留', '')).toBe('保留');
  expect(appendDictation('x'.repeat(7999), 'new')).toBeUndefined();
});
it('requires an explicit nonempty selection within the new conversation limit', () => {
  expect(organizeNote('')).toBeUndefined();
  expect(organizeNote('x'.repeat(4000))).toBeUndefined();
  expect(organizeNote('某段文字')).toMatch(/某段文字$/);
});
