import { describe, it, expect } from 'vitest';
import { appendPrompt, customPrompts, reviewSelection, savePrompt } from '../src/lib/promptTemplates';
import { reviewDraft } from '../src/components/messageSearch';

describe('on-device commands', () => {
  const command = { id: 'local:sample', title: '代码', text: '请检查 ' };
  it('keeps a bounded library independent of chat drafts and filters out extraneous fields', () => {
    let state = '[]';
    const store = { getItem: () => state, setItem: (_: string, s: string) => { state = s; } };
    const fromEditor = { ...command, attachment: 'secret' };
    savePrompt(fromEditor, false, store);
    expect(state).not.toContain('secret');
    savePrompt({ ...command, title: '复核' }, false, store);
    expect(customPrompts(store)).toEqual([{ ...command, title: '复核', text: '请检查' }]);
    expect(savePrompt(command, true, store)).toEqual([]);
    expect(() => savePrompt({ ...command, id: 'review' }, true, store)).toThrow();
    state = 'bad';
    expect(() => savePrompt(command, false, store)).toThrow();
    expect(state).toBe('bad');
  });
  it('does not overwrite or truncate existing drafts', () => {
    expect(appendPrompt('已写草稿', '新指令')).toBe('已写草稿\n新指令');
    expect(appendPrompt('x'.repeat(4000), 'y')).toBeUndefined();
    expect(reviewDraft('选段', '检查假设')).toBe('检查假设\n\n选段');
    expect(reviewDraft('选段', '  ')).toBe('');
    expect(reviewDraft('x'.repeat(3900), 'z'.repeat(100))).toBe('');
  });
  it('masks paths in the preview but keeps https references', () => {
    expect(reviewSelection('文件 D:\\Data\\my folder\\private.txt，另见 /home/demo/private.csv。https://example.com/home/file'))
      .toBe('文件 〔本地路径已隐藏〕，另见 〔本地路径已隐藏〕。https://example.com/home/file');
  });
});
