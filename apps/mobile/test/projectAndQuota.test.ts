import { describe, expect, it } from 'vitest';
import { copilotQuotaSummary } from '../src/components/CopilotScreen';
import { mergeThreadSummaries } from '../src/hooks/remote-thread-state';
import { projectPathKey } from '../src/lib/hiddenProjects';
import { projectCatalog } from '../src/lib/hostPath';
import type { ThreadSummary } from '../src/types/protocol';

describe('desktop project labels', () => {
  it('keeps the real folder and clears a cached name on removal', () => {
    const summary = { id: '1', cwd: 'D:/code/example', name: '对话', preview: '', updatedAt: 1 } as ThreadSummary;
    const first = mergeThreadSummaries([], [{ ...summary, projectLabel: '随行台', projectId: 'p', projectRoot: 'D:/primary' }], true);
    expect(first[0]).toMatchObject({ cwd: summary.cwd, projectLabel: '随行台', projectId: 'p', projectRoot: 'D:/primary' });
    const cleared = mergeThreadSummaries(first, [summary], false)[0];
    expect(cleared?.projectLabel).toBeUndefined();
    expect(cleared?.projectId).toBeUndefined();
    expect(cleared?.projectRoot).toBeUndefined();
  });

  it('matches Windows paths on older hosts without guessing shared roots', () => {
    const catalog = projectCatalog([{ path: 'D:\\Code\\example', name: '随行台' },
      { path: 'D:/shared', name: 'A' }, { path: 'D:/Shared/', name: 'B' }]);
    expect(catalog.get(projectPathKey('d:/code/example/'))).toBe('随行台');
    expect(catalog.get(projectPathKey('D:/shared'))).toBeFalsy();
    expect(catalog.get(projectPathKey('D:/code/example-two'))).toBeUndefined();
  });
});

describe('Copilot quota summary', () => {
  it('prioritizes credits, including zero, then falls back to a metered plan', () => {
    const premium = { id: 'premium_interactions', remaining: 72.6, unlimited: false };
    const credits = { id: 'ai_credits', remaining: 0, unlimited: false };
    expect(copilotQuotaSummary([premium, credits])).toMatchObject({ label: 'AI 积分', percent: 0 });
    expect(copilotQuotaSummary([{ ...credits, unlimited: true }, premium])).toMatchObject({ label: '高级请求', percent: 73 });
  });
  it('distinguishes unlimited access from missing and invalid values', () => {
    expect(copilotQuotaSummary([{ id: 'chat', unlimited: true }])).toMatchObject({ unlimited: true, percent: undefined });
    expect(copilotQuotaSummary([{ id: 'chat', unlimited: false, remaining: NaN }]).percent).toBeUndefined();
    expect(copilotQuotaSummary([]).percent).toBeUndefined();
  });
});
